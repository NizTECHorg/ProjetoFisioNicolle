import { supabase } from '@/lib/supabase/client'

interface BillingErrorBody {
  error?: string
  message?: string
}

async function extractFunctionsError(
  error: { context?: unknown; message?: string } | null,
  data: unknown,
  fallback: string,
): Promise<string> {
  if (data && typeof data === 'object' && 'message' in data) {
    const msg = (data as BillingErrorBody).message
    if (typeof msg === 'string' && msg.trim()) return msg
  }

  const context = error?.context
  if (context && typeof context === 'object' && 'json' in context) {
    try {
      const resp = context as Response
      const body = (await resp.clone().json()) as BillingErrorBody
      if (typeof body.message === 'string' && body.message.trim()) {
        return body.message
      }
    } catch {
      // ignore json parse errors
    }
  }

  if (error?.message?.toLowerCase().includes('function was not found')) {
    return 'A função de pagamento (stripe-checkout) ainda não foi publicada no servidor.'
  }

  return fallback
}

function currentOrigin(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin
  }
  return 'https://fluxofisio.vercel.app'
}

export async function createCheckoutSession(): Promise<{
  url?: string
  sessionId?: string
  alreadyActive?: boolean
}> {
  const { data, error } = await supabase.functions.invoke('stripe-checkout', {
    body: {
      action: 'create-checkout',
      returnOrigin: currentOrigin(),
    },
  })

  if (error) {
    throw new Error(
      await extractFunctionsError(
        error,
        data,
        'Não foi possível iniciar o pagamento agora. Tente novamente.',
      ),
    )
  }

  const payload = data as {
    url?: string
    sessionId?: string
    alreadyActive?: boolean
    message?: string
  } | null

  if (!payload) {
    throw new Error('Resposta vazia ao iniciar o checkout.')
  }

  if (payload.alreadyActive) {
    return { alreadyActive: true }
  }

  if (!payload.url) {
    throw new Error(payload.message || 'Não foi possível obter o link de pagamento.')
  }

  return { url: payload.url, sessionId: payload.sessionId }
}

export async function verifyCheckoutSession(sessionId: string): Promise<{
  active: boolean
  subscriptionStatus?: string
}> {
  const { data, error } = await supabase.functions.invoke('stripe-checkout', {
    body: {
      action: 'verify-session',
      sessionId,
      returnOrigin: currentOrigin(),
    },
  })

  if (error) {
    throw new Error(
      await extractFunctionsError(
        error,
        data,
        'Não foi possível confirmar o pagamento. Tente verificar novamente.',
      ),
    )
  }

  const payload = data as { active?: boolean; subscriptionStatus?: string } | null
  return {
    active: Boolean(payload?.active),
    subscriptionStatus: payload?.subscriptionStatus,
  }
}

export async function createBillingPortalSession(): Promise<{ url: string }> {
  const { data, error } = await supabase.functions.invoke('stripe-checkout', {
    body: {
      action: 'portal',
      returnOrigin: currentOrigin(),
    },
  })

  if (error) {
    throw new Error(
      await extractFunctionsError(
        error,
        data,
        'Não foi possível abrir o portal de assinatura. Tente novamente.',
      ),
    )
  }

  const payload = data as { url?: string; message?: string } | null
  if (!payload?.url) {
    throw new Error(payload?.message || 'Portal de assinatura indisponível.')
  }

  return { url: payload.url }
}
