/**
 * stripe-checkout — Cria sessões de Stripe Checkout com 7 dias grátis na primeira assinatura
 * elegível (Autônomo R$ 59,90/mês | Empresa R$ 169,90/mês), verifica conclusão do pagamento/teste
 * no retorno e gera links do Portal de Cobrança Stripe.
 *
 * Regras:
 * - Primeira assinatura elegível: envia subscription_data[trial_period_days]=7 + payment_method_collection=always
 *   (cartão cadastrado no início, R$ 0 hoje, cobrança automática após 7 dias se não cancelar).
 * - Reassinatura na mesma conta (has_used_trial = true ou assinatura anterior na Stripe):
 *   NÃO envia trial_period_days — cobra imediatamente e recupera acesso a todos os registros salvos.
 *
 * Secrets necessários no Supabase:
 * - STRIPE_SECRET_KEY (obrigatório)
 * - STRIPE_PRICE_AUTONOMO (opcional — se ausente, usa price_data R$ 59,90/mês BRL)
 * - STRIPE_PRICE_EMPRESA (opcional — se ausente, usa price_data R$ 169,90/mês BRL)
 */
import { createClient, type SupabaseClient, type User } from 'npm:@supabase/supabase-js@2'

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const DEFAULT_APP_URL = 'https://fluxofisio.vercel.app'
const TRIAL_PERIOD_DAYS = 7

const PLAN_CONFIG = {
  autonomo: {
    unitAmount: 5990,
    name: 'Fluxo Fisioterapia — Plano Autônomo',
    description: 'Assinatura mensal para fisioterapeuta autônomo (prontuário, agenda, IA e financeiro).',
    priceEnvKey: 'STRIPE_PRICE_AUTONOMO',
  },
  empresa: {
    unitAmount: 16990,
    name: 'Fluxo Fisioterapia — Plano Empresa',
    description: 'Assinatura mensal para clínicas com gestão de equipe de fisioterapeutas.',
    priceEnvKey: 'STRIPE_PRICE_EMPRESA',
  },
} as const

type PaidPlan = keyof typeof PLAN_CONFIG

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function createUserClient(authHeader: string): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const anon = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
  return createClient(url, anon, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

function createAdminClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  return createClient(url, serviceRole, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

async function requireUser(req: Request): Promise<{ user: User } | Response> {
  const authHeader = req.headers.get('Authorization')
  if (!authHeader?.startsWith('Bearer ')) {
    return jsonResponse({ error: 'unauthorized', message: 'Sessão inválida. Entre novamente.' }, 401)
  }
  const token = authHeader.slice('Bearer '.length).trim()
  if (!token) {
    return jsonResponse({ error: 'unauthorized', message: 'Sessão inválida. Entre novamente.' }, 401)
  }
  const userClient = createUserClient(authHeader)
  const { data, error } = await userClient.auth.getUser(token)
  if (error || !data.user) {
    return jsonResponse({ error: 'unauthorized', message: 'Sessão expirada. Entre novamente.' }, 401)
  }
  return { user: data.user }
}

function resolveReturnOrigin(rawOrigin: unknown): string {
  const configured = Deno.env.get('APP_URL')?.trim() || DEFAULT_APP_URL
  if (typeof rawOrigin !== 'string' || !rawOrigin.trim()) return configured
  try {
    const parsed = new URL(rawOrigin.trim())
    const host = parsed.hostname.toLowerCase()
    const isLocal =
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (host === 'localhost' || host === '127.0.0.1')
    const isVercel = parsed.protocol === 'https:' && host.endsWith('.vercel.app')
    const isConfigured = parsed.origin === new URL(configured).origin
    if (isLocal || isVercel || isConfigured) {
      return parsed.origin
    }
  } catch {
    // fallback below
  }
  return configured
}

async function stripeRequest(
  secretKey: string,
  method: 'GET' | 'POST',
  path: string,
  params?: URLSearchParams,
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const url = `https://api.stripe.com/v1${path}`
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${secretKey}`,
      ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: method === 'POST' && params ? params.toString() : undefined,
  })
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  return { ok: res.ok, status: res.status, data }
}

function unixToIso(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return new Date(value * 1000).toISOString()
}

async function customerHasPriorSubscription(
  secretKey: string,
  customerId: string,
): Promise<boolean> {
  if (!customerId) return false
  const res = await stripeRequest(
    secretKey,
    'GET',
    `/subscriptions?customer=${encodeURIComponent(customerId)}&status=all&limit=1`,
  )
  if (!res.ok) return false
  return Array.isArray(res.data.data) && res.data.data.length > 0
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'method_not_allowed' }, 405)
  }

  const auth = await requireUser(req)
  if (auth instanceof Response) return auth
  const { user } = auth

  const stripeSecret = Deno.env.get('STRIPE_SECRET_KEY')?.trim()
  if (!stripeSecret) {
    return jsonResponse(
      {
        error: 'stripe_not_configured',
        message: 'Pagamento indisponível: configure STRIPE_SECRET_KEY no servidor.',
      },
      500,
    )
  }

  let body: {
    action?: unknown
    sessionId?: unknown
    returnOrigin?: unknown
  } = {}
  try {
    body = (await req.json()) as typeof body
  } catch {
    body = {}
  }

  const action =
    body.action === 'verify-session' || body.action === 'portal' ? body.action : 'create-checkout'
  const returnOrigin = resolveReturnOrigin(body.returnOrigin)
  const admin = createAdminClient()

  let { data: profile, error: profileError } = await admin
    .from('profiles')
    .select(
      'id, full_name, email, account_type, subscription_status, subscription_plan, stripe_customer_id, stripe_subscription_id, has_used_trial',
    )
    .eq('id', user.id)
    .maybeSingle()

  if (profileError?.code === '42703') {
    ;({ data: profile, error: profileError } = await admin
      .from('profiles')
      .select(
        'id, full_name, email, account_type, subscription_status, subscription_plan, stripe_customer_id, stripe_subscription_id',
      )
      .eq('id', user.id)
      .maybeSingle())
  }

  if (profileError || !profile) {
    return jsonResponse(
      { error: 'profile_not_found', message: 'Perfil não encontrado para esta conta.' },
      404,
    )
  }

  // 1) Portal do cliente Stripe (gerenciar assinatura / cancelar / faturas)
  if (action === 'portal') {
    const customerId = typeof profile.stripe_customer_id === 'string' ? profile.stripe_customer_id : ''
    if (!customerId) {
      return jsonResponse(
        { error: 'no_customer', message: 'Nenhuma assinatura Stripe vinculada a esta conta.' },
        400,
      )
    }
    const params = new URLSearchParams()
    params.set('customer', customerId)
    params.set('return_url', `${returnOrigin}/conta`)

    const portalRes = await stripeRequest(stripeSecret, 'POST', '/billing_portal/sessions', params)
    if (!portalRes.ok || typeof portalRes.data.url !== 'string') {
      return jsonResponse(
        {
          error: 'portal_failed',
          message: 'Não foi possível abrir o portal de assinatura. Tente novamente.',
        },
        502,
      )
    }
    return jsonResponse({ url: portalRes.data.url })
  }

  // 2) Verificação imediata da sessão no retorno do Stripe Checkout (teste grátis ou cobrança)
  if (action === 'verify-session') {
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
    if (!sessionId || !sessionId.startsWith('cs_') || sessionId.length > 200) {
      return jsonResponse({ error: 'invalid_session_id', message: 'Sessão de pagamento inválida.' }, 400)
    }

    const sessionRes = await stripeRequest(
      stripeSecret,
      'GET',
      `/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=subscription`,
    )
    if (!sessionRes.ok) {
      return jsonResponse(
        { error: 'stripe_lookup_failed', message: 'Não foi possível validar o pagamento no Stripe.' },
        502,
      )
    }

    const session = sessionRes.data
    const metadata =
      session.metadata && typeof session.metadata === 'object'
        ? (session.metadata as Record<string, unknown>)
        : {}

    const ownerMatches =
      session.client_reference_id === user.id || metadata.supabase_user_id === user.id
    if (!ownerMatches) {
      return jsonResponse({ error: 'forbidden', message: 'Sessão não pertence a esta conta.' }, 403)
    }

    const subscriptionObj =
      session.subscription && typeof session.subscription === 'object'
        ? (session.subscription as Record<string, unknown>)
        : null
    const subId =
      typeof session.subscription === 'string'
        ? session.subscription
        : typeof subscriptionObj?.id === 'string'
          ? subscriptionObj.id
          : null
    const subStatus = typeof subscriptionObj?.status === 'string' ? subscriptionObj.status : ''
    const paymentStatus = typeof session.payment_status === 'string' ? session.payment_status : ''

    const isPaidOrTrial =
      paymentStatus === 'paid' ||
      paymentStatus === 'no_payment_required' ||
      subStatus === 'active' ||
      subStatus === 'trialing'

    if (!isPaidOrTrial) {
      return jsonResponse({
        active: false,
        paymentStatus,
        status: typeof session.status === 'string' ? session.status : 'open',
      })
    }

    const nextStatus =
      subStatus === 'trialing' ||
      (!subStatus && paymentStatus === 'no_payment_required' && metadata.trial_applied === 'true')
        ? 'trialing'
        : 'active'
    const customerId =
      typeof session.customer === 'string'
        ? session.customer
        : typeof profile.stripe_customer_id === 'string'
          ? profile.stripe_customer_id
          : null
    const plan =
      typeof metadata.account_type === 'string'
        ? metadata.account_type
        : typeof profile.account_type === 'string'
          ? profile.account_type
          : 'autonomo'
    const periodEnd =
      unixToIso(subscriptionObj?.current_period_end) ?? unixToIso(subscriptionObj?.trial_end)

    const updatePayload: Record<string, unknown> = {
      subscription_status: nextStatus,
      subscription_plan: plan,
      stripe_customer_id: customerId,
      stripe_subscription_id: subId,
      subscription_current_period_end: periodEnd,
      has_used_trial: true,
    }

    let { error: updateError } = await admin
      .from('profiles')
      .update(updatePayload)
      .eq('id', user.id)

    if (updateError?.code === '42703') {
      delete updatePayload.has_used_trial
      ;({ error: updateError } = await admin
        .from('profiles')
        .update(updatePayload)
        .eq('id', user.id))
    }

    if (updateError) {
      return jsonResponse(
        { error: 'db_update_failed', message: 'Pagamento aprovado, mas falhou ao atualizar perfil.' },
        500,
      )
    }

    return jsonResponse({
      active: true,
      subscriptionStatus: nextStatus,
      subscriptionPlan: plan,
    })
  }

  // 3) Criar sessão de Stripe Checkout (assinatura mensal com 7 dias grátis na 1ª assinatura elegível)
  const accountType = typeof profile.account_type === 'string' ? profile.account_type : 'autonomo'
  const currentStatus =
    typeof profile.subscription_status === 'string' ? profile.subscription_status : 'pending_payment'

  if (
    accountType === 'fisioterapeuta' ||
    currentStatus === 'legacy' ||
    currentStatus === 'active' ||
    currentStatus === 'trialing' ||
    currentStatus === 'included'
  ) {
    return jsonResponse({ alreadyActive: true })
  }

  const planKey: PaidPlan = accountType === 'empresa' ? 'empresa' : 'autonomo'
  const plan = PLAN_CONFIG[planKey]

  let customerId =
    typeof profile.stripe_customer_id === 'string' && profile.stripe_customer_id.trim()
      ? profile.stripe_customer_id.trim()
      : ''

  if (!customerId) {
    const custParams = new URLSearchParams()
    const email = (typeof profile.email === 'string' && profile.email.trim()) || user.email || ''
    if (email) custParams.set('email', email)
    if (typeof profile.full_name === 'string' && profile.full_name.trim()) {
      custParams.set('name', profile.full_name.trim())
    }
    custParams.set('metadata[supabase_user_id]', user.id)
    custParams.set('metadata[account_type]', planKey)

    const customerRes = await stripeRequest(stripeSecret, 'POST', '/customers', custParams)
    if (!customerRes.ok || typeof customerRes.data.id !== 'string') {
      return jsonResponse(
        { error: 'customer_create_failed', message: 'Não foi possível iniciar o cadastro no Stripe.' },
        502,
      )
    }
    customerId = customerRes.data.id

    await admin
      .from('profiles')
      .update({ stripe_customer_id: customerId })
      .eq('id', user.id)
  }

  // Elegibilidade ao período de teste de 7 dias: somente na primeira assinatura da conta.
  const hasUsedTrialFlag = Boolean((profile as Record<string, unknown>).has_used_trial)
  const hasStoredSubscription =
    typeof profile.stripe_subscription_id === 'string' &&
    profile.stripe_subscription_id.trim().length > 0
  let eligibleForTrial = !hasUsedTrialFlag && !hasStoredSubscription

  if (eligibleForTrial && customerId) {
    const hadPrior = await customerHasPriorSubscription(stripeSecret, customerId)
    if (hadPrior) {
      eligibleForTrial = false
      await admin
        .from('profiles')
        .update({ has_used_trial: true })
        .eq('id', user.id)
        .then(() => {})
        .catch(() => {})
    }
  }

  const checkoutParams = new URLSearchParams()
  checkoutParams.set('mode', 'subscription')
  checkoutParams.set('customer', customerId)
  checkoutParams.set('client_reference_id', user.id)
  checkoutParams.set('locale', 'pt-BR')
  checkoutParams.set('allow_promotion_codes', 'true')
  checkoutParams.set('payment_method_collection', 'always')
  checkoutParams.set(
    'success_url',
    `${returnOrigin}/assinatura?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
  )
  checkoutParams.set('cancel_url', `${returnOrigin}/assinatura?checkout=canceled`)
  checkoutParams.set('metadata[supabase_user_id]', user.id)
  checkoutParams.set('metadata[account_type]', planKey)
  checkoutParams.set('metadata[trial_applied]', eligibleForTrial ? 'true' : 'false')
  checkoutParams.set('subscription_data[metadata][supabase_user_id]', user.id)
  checkoutParams.set('subscription_data[metadata][account_type]', planKey)

  if (eligibleForTrial) {
    checkoutParams.set('subscription_data[trial_period_days]', String(TRIAL_PERIOD_DAYS))
  }

  const configuredPriceId = Deno.env.get(plan.priceEnvKey)?.trim()
  if (configuredPriceId) {
    checkoutParams.set('line_items[0][price]', configuredPriceId)
    checkoutParams.set('line_items[0][quantity]', '1')
  } else {
    checkoutParams.set('line_items[0][price_data][currency]', 'brl')
    checkoutParams.set('line_items[0][price_data][unit_amount]', String(plan.unitAmount))
    checkoutParams.set('line_items[0][price_data][recurring][interval]', 'month')
    checkoutParams.set('line_items[0][price_data][product_data][name]', plan.name)
    checkoutParams.set('line_items[0][price_data][product_data][description]', plan.description)
    checkoutParams.set('line_items[0][quantity]', '1')
  }

  const sessionRes = await stripeRequest(stripeSecret, 'POST', '/checkout/sessions', checkoutParams)
  if (!sessionRes.ok || typeof sessionRes.data.url !== 'string') {
    const stripeErr =
      sessionRes.data.error && typeof sessionRes.data.error === 'object'
        ? (sessionRes.data.error as Record<string, unknown>).message
        : undefined
    return jsonResponse(
      {
        error: 'checkout_create_failed',
        message:
          typeof stripeErr === 'string' && stripeErr
            ? `Erro no Stripe: ${stripeErr}`
            : 'Não foi possível criar a sessão de pagamento. Tente novamente.',
      },
      502,
    )
  }

  return jsonResponse({
    url: sessionRes.data.url,
    sessionId: sessionRes.data.id,
    trialApplied: eligibleForTrial,
  })
})
