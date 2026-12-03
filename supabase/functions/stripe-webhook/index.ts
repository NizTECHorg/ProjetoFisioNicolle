/**
 * stripe-webhook — Recebe eventos da Stripe para manter public.profiles sincronizado
 * durante o teste grátis de 7 dias, na primeira cobrança, renovações, falhas e cancelamentos.
 *
 * Deploy sem JWT: npx supabase functions deploy stripe-webhook --no-verify-jwt
 * Secrets necessários:
 * - STRIPE_WEBHOOK_SECRET (whsec_... configurado no Dashboard do Stripe)
 * - STRIPE_SECRET_KEY (usado para consultar o status exato da assinatura em checkout/invoice)
 */
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'

const SIGNATURE_TOLERANCE_SECONDS = 300

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function createAdminClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  return createClient(url, serviceRole, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

async function verifyStripeSignature(
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret: string,
): Promise<boolean> {
  if (!signatureHeader) return false

  let timestamp = ''
  const signatures: string[] = []
  for (const part of signatureHeader.split(',')) {
    const [key, value] = part.split('=')
    if (key === 't' && value) timestamp = value.trim()
    if (key === 'v1' && value) signatures.push(value.trim())
  }

  if (!timestamp || signatures.length === 0) return false

  const tsNum = Number(timestamp)
  const nowSec = Math.floor(Date.now() / 1000)
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > SIGNATURE_TOLERANCE_SECONDS) {
    return false
  }

  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(webhookSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`${timestamp}.${rawBody}`))
  const expected = Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')

  return signatures.some((sig) => timingSafeEqual(sig, expected))
}

function mapStripeStatus(status: unknown): string {
  switch (status) {
    case 'active':
      return 'active'
    case 'trialing':
      return 'trialing'
    case 'past_due':
      return 'past_due'
    case 'canceled':
    case 'incomplete_expired':
    case 'paused':
      return 'canceled'
    case 'unpaid':
      return 'unpaid'
    default:
      return 'pending_payment'
  }
}

function unixToIso(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return new Date(value * 1000).toISOString()
}

async function fetchStripeSubscription(
  subscriptionId: string | null,
): Promise<Record<string, unknown> | null> {
  const secret = Deno.env.get('STRIPE_SECRET_KEY')?.trim()
  if (!secret || !subscriptionId) return null
  try {
    const res = await fetch(
      `https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
      { headers: { Authorization: `Bearer ${secret}` } },
    )
    if (!res.ok) return null
    return (await res.json()) as Record<string, unknown>
  } catch {
    return null
  }
}

async function safeUpdate(
  admin: SupabaseClient,
  column: 'id' | 'stripe_subscription_id' | 'stripe_customer_id',
  value: string,
  patch: Record<string, unknown>,
  onlyIfSubscriptionMatches?: string | null,
) {
  let query = admin.from('profiles').update(patch).eq(column, value)
  if (onlyIfSubscriptionMatches && column !== 'stripe_subscription_id') {
    query = query.or(
      `stripe_subscription_id.is.null,stripe_subscription_id.eq.${onlyIfSubscriptionMatches}`,
    )
  }
  const { error } = await query
  if (error?.code === '42703' && 'has_used_trial' in patch) {
    const fallbackPatch = { ...patch }
    delete fallbackPatch.has_used_trial
    let retry = admin.from('profiles').update(fallbackPatch).eq(column, value)
    if (onlyIfSubscriptionMatches && column !== 'stripe_subscription_id') {
      retry = retry.or(
        `stripe_subscription_id.is.null,stripe_subscription_id.eq.${onlyIfSubscriptionMatches}`,
      )
    }
    await retry
  }
}

async function updateProfileBilling(
  admin: SupabaseClient,
  lookup: { userId?: string | null; customerId?: string | null; subscriptionId?: string | null },
  patch: Record<string, unknown>,
  options?: { matchOnlyCurrentSubscription?: boolean },
) {
  const guardSub = options?.matchOnlyCurrentSubscription ? lookup.subscriptionId : null
  if (options?.matchOnlyCurrentSubscription && lookup.subscriptionId) {
    await safeUpdate(admin, 'stripe_subscription_id', lookup.subscriptionId, patch)
    return
  }
  if (lookup.userId) {
    await safeUpdate(admin, 'id', lookup.userId, patch, guardSub)
    return
  }
  if (lookup.subscriptionId) {
    await safeUpdate(admin, 'stripe_subscription_id', lookup.subscriptionId, patch)
    return
  }
  if (lookup.customerId) {
    await safeUpdate(admin, 'stripe_customer_id', lookup.customerId, patch, guardSub)
  }
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'method_not_allowed' }, 405)
  }

  const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET')?.trim()
  if (!webhookSecret) {
    return jsonResponse({ error: 'webhook_secret_missing' }, 500)
  }

  const rawBody = await req.text()
  const sigHeader = req.headers.get('Stripe-Signature')
  const valid = await verifyStripeSignature(rawBody, sigHeader, webhookSecret)
  if (!valid) {
    return jsonResponse({ error: 'invalid_signature' }, 400)
  }

  let event: { type?: string; data?: { object?: Record<string, unknown> } }
  try {
    event = JSON.parse(rawBody) as typeof event
  } catch {
    return jsonResponse({ error: 'invalid_json' }, 400)
  }

  const eventType = event.type ?? ''
  const obj = event.data?.object ?? {}
  const metadata =
    obj.metadata && typeof obj.metadata === 'object'
      ? (obj.metadata as Record<string, unknown>)
      : {}
  const admin = createAdminClient()

  if (eventType === 'checkout.session.completed') {
    const userId =
      (typeof obj.client_reference_id === 'string' && obj.client_reference_id) ||
      (typeof metadata.supabase_user_id === 'string' && metadata.supabase_user_id) ||
      null
    const customerId = typeof obj.customer === 'string' ? obj.customer : null
    const subscriptionId = typeof obj.subscription === 'string' ? obj.subscription : null
    const plan = typeof metadata.account_type === 'string' ? metadata.account_type : undefined
    const paymentStatus = typeof obj.payment_status === 'string' ? obj.payment_status : ''

    if (paymentStatus === 'paid' || paymentStatus === 'no_payment_required') {
      const sub = await fetchStripeSubscription(subscriptionId)
      const resolvedStatus = sub
        ? mapStripeStatus(sub.status)
        : paymentStatus === 'no_payment_required' || metadata.trial_applied === 'true'
          ? 'trialing'
          : 'active'
      const periodEnd = sub
        ? (unixToIso(sub.current_period_end) ?? unixToIso(sub.trial_end))
        : null

      await updateProfileBilling(
        admin,
        { userId, customerId, subscriptionId },
        {
          subscription_status: resolvedStatus,
          has_used_trial: true,
          ...(plan ? { subscription_plan: plan } : {}),
          ...(customerId ? { stripe_customer_id: customerId } : {}),
          ...(subscriptionId ? { stripe_subscription_id: subscriptionId } : {}),
          ...(periodEnd ? { subscription_current_period_end: periodEnd } : {}),
        },
      )
    }
  } else if (
    eventType === 'customer.subscription.created' ||
    eventType === 'customer.subscription.updated'
  ) {
    const userId = typeof metadata.supabase_user_id === 'string' ? metadata.supabase_user_id : null
    const customerId = typeof obj.customer === 'string' ? obj.customer : null
    const subscriptionId = typeof obj.id === 'string' ? obj.id : null
    const plan = typeof metadata.account_type === 'string' ? metadata.account_type : undefined
    const status = mapStripeStatus(obj.status)
    const periodEnd = unixToIso(obj.current_period_end) ?? unixToIso(obj.trial_end)
    const markTrialUsed =
      status === 'trialing' ||
      status === 'active' ||
      status === 'past_due' ||
      status === 'canceled' ||
      status === 'unpaid'

    await updateProfileBilling(
      admin,
      { userId, customerId, subscriptionId },
      {
        subscription_status: status,
        ...(markTrialUsed ? { has_used_trial: true } : {}),
        ...(plan ? { subscription_plan: plan } : {}),
        ...(customerId ? { stripe_customer_id: customerId } : {}),
        ...(subscriptionId ? { stripe_subscription_id: subscriptionId } : {}),
        ...(periodEnd ? { subscription_current_period_end: periodEnd } : {}),
      },
    )
  } else if (eventType === 'customer.subscription.deleted') {
    const userId = typeof metadata.supabase_user_id === 'string' ? metadata.supabase_user_id : null
    const customerId = typeof obj.customer === 'string' ? obj.customer : null
    const subscriptionId = typeof obj.id === 'string' ? obj.id : null

    // Só cancela se ainda corresponder à assinatura ativa no perfil (não sobrescreve reassinatura nova).
    await updateProfileBilling(
      admin,
      { userId, customerId, subscriptionId },
      { subscription_status: 'canceled', has_used_trial: true },
      { matchOnlyCurrentSubscription: true },
    )
  } else if (eventType === 'invoice.payment_failed') {
    const customerId = typeof obj.customer === 'string' ? obj.customer : null
    const subscriptionId = typeof obj.subscription === 'string' ? obj.subscription : null

    await updateProfileBilling(
      admin,
      { customerId, subscriptionId },
      { subscription_status: 'past_due' },
      { matchOnlyCurrentSubscription: Boolean(subscriptionId) },
    )
  } else if (eventType === 'invoice.paid') {
    const customerId = typeof obj.customer === 'string' ? obj.customer : null
    const subscriptionId = typeof obj.subscription === 'string' ? obj.subscription : null
    const amountPaid = typeof obj.amount_paid === 'number' ? obj.amount_paid : 0
    const billingReason = typeof obj.billing_reason === 'string' ? obj.billing_reason : ''

    const lines = obj.lines && typeof obj.lines === 'object' ? (obj.lines as Record<string, unknown>) : null
    const firstLine =
      lines && Array.isArray(lines.data) && lines.data[0] && typeof lines.data[0] === 'object'
        ? (lines.data[0] as Record<string, unknown>)
        : null
    const period =
      firstLine?.period && typeof firstLine.period === 'object'
        ? (firstLine.period as Record<string, unknown>)
        : null
    let periodEnd = unixToIso(period?.end)

    // Fatura R$ 0 na criação de um teste grátis mantém 'trialing' em vez de sobrescrever para 'active'.
    let nextStatus = 'active'
    if (amountPaid === 0 && billingReason === 'subscription_create') {
      const sub = await fetchStripeSubscription(subscriptionId)
      if (sub) {
        nextStatus = mapStripeStatus(sub.status)
        periodEnd = unixToIso(sub.current_period_end) ?? unixToIso(sub.trial_end) ?? periodEnd
      } else {
        nextStatus = 'trialing'
      }
    }

    await updateProfileBilling(
      admin,
      { customerId, subscriptionId },
      {
        subscription_status: nextStatus,
        has_used_trial: true,
        ...(periodEnd ? { subscription_current_period_end: periodEnd } : {}),
      },
      { matchOnlyCurrentSubscription: Boolean(subscriptionId) },
    )
  }

  return jsonResponse({ received: true })
})
