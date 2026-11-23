/**
 * stripe-webhook — Recebe eventos do Stripe para manter public.profiles sincronizado
 * em renovações, pagamentos pendentes e cancelamentos de assinatura.
 *
 * Deploy sem JWT: npx supabase functions deploy stripe-webhook --no-verify-jwt
 * Secrets necessários:
 * - STRIPE_WEBHOOK_SECRET (whsec_... configurado no Dashboard do Stripe)
 * - STRIPE_SECRET_KEY (opcional — usado para buscar current_period_end quando necessário)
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

async function updateProfileBilling(
  admin: SupabaseClient,
  lookup: { userId?: string | null; customerId?: string | null; subscriptionId?: string | null },
  patch: Record<string, unknown>,
) {
  if (lookup.userId) {
    await admin.from('profiles').update(patch).eq('id', lookup.userId)
    return
  }
  if (lookup.subscriptionId) {
    await admin.from('profiles').update(patch).eq('stripe_subscription_id', lookup.subscriptionId)
    return
  }
  if (lookup.customerId) {
    await admin.from('profiles').update(patch).eq('stripe_customer_id', lookup.customerId)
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
      await updateProfileBilling(
        admin,
        { userId, customerId, subscriptionId },
        {
          subscription_status: 'active',
          ...(plan ? { subscription_plan: plan } : {}),
          ...(customerId ? { stripe_customer_id: customerId } : {}),
          ...(subscriptionId ? { stripe_subscription_id: subscriptionId } : {}),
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
    const periodEnd = unixToIso(obj.current_period_end)

    await updateProfileBilling(
      admin,
      { userId, customerId, subscriptionId },
      {
        subscription_status: status,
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

    await updateProfileBilling(
      admin,
      { userId, customerId, subscriptionId },
      { subscription_status: 'canceled' },
    )
  } else if (eventType === 'invoice.payment_failed') {
    const customerId = typeof obj.customer === 'string' ? obj.customer : null
    const subscriptionId = typeof obj.subscription === 'string' ? obj.subscription : null

    await updateProfileBilling(
      admin,
      { customerId, subscriptionId },
      { subscription_status: 'past_due' },
    )
  } else if (eventType === 'invoice.paid') {
    const customerId = typeof obj.customer === 'string' ? obj.customer : null
    const subscriptionId = typeof obj.subscription === 'string' ? obj.subscription : null
    const lines = obj.lines && typeof obj.lines === 'object' ? (obj.lines as Record<string, unknown>) : null
    const firstLine =
      lines && Array.isArray(lines.data) && lines.data[0] && typeof lines.data[0] === 'object'
        ? (lines.data[0] as Record<string, unknown>)
        : null
    const period =
      firstLine?.period && typeof firstLine.period === 'object'
        ? (firstLine.period as Record<string, unknown>)
        : null
    const periodEnd = unixToIso(period?.end)

    await updateProfileBilling(
      admin,
      { customerId, subscriptionId },
      {
        subscription_status: 'active',
        ...(periodEnd ? { subscription_current_period_end: periodEnd } : {}),
      },
    )
  }

  return jsonResponse({ received: true })
})
