import { useEffect, useRef, useState } from 'react'
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { Check, CreditCard, Lock, RefreshCw, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { useAuth } from '@/hooks/useAuth'
import {
  getPlanForAccountType,
  hasActiveSubscriptionAccess,
  SUBSCRIPTION_STATUS_LABELS,
} from '@/lib/subscriptionPlans'
import { createCheckoutSession, verifyCheckoutSession } from '@/services/billing.service'
import { toast } from '@/stores/toast.store'

export function SubscriptionCheckoutPage() {
  const { session, profile, isAuthenticated, isLoading, reloadProfile, signOut } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()

  const [startingCheckout, setStartingCheckout] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [checkingRefresh, setCheckingRefresh] = useState(false)
  const [verifyMessage, setVerifyMessage] = useState<string | null>(null)
  const verifiedRef = useRef<string | null>(null)

  const checkoutState = searchParams.get('checkout')
  const sessionId = searchParams.get('session_id')

  useEffect(() => {
    if (isLoading || !session || !profile) return
    if (checkoutState !== 'success' || !sessionId) return
    if (verifiedRef.current === sessionId) return

    verifiedRef.current = sessionId
    let cancelled = false

    async function confirmPayment() {
      setVerifying(true)
      setVerifyMessage('Confirmando seu pagamento com o Stripe…')
      try {
        const result = await verifyCheckoutSession(sessionId!)
        if (cancelled) return

        if (result.active) {
          await reloadProfile()
          if (cancelled) return
          toast('Assinatura ativada com sucesso! Bem-vindo ao Fluxo.', 'success')
          navigate('/painel', { replace: true })
          return
        }

        setVerifyMessage(
          'Seu pagamento ainda está sendo processado. Aguarde alguns segundos e clique em "Já paguei, verificar acesso".',
        )
      } catch (error) {
        if (cancelled) return
        const msg =
          error instanceof Error
            ? error.message
            : 'Não foi possível confirmar o pagamento agora. Tente novamente.'
        setVerifyMessage(msg)
        toast(msg, 'error')
      } finally {
        if (!cancelled) setVerifying(false)
      }
    }

    void confirmPayment()

    return () => {
      cancelled = true
    }
  }, [checkoutState, sessionId, isLoading, session, profile, reloadProfile, navigate])

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-forest border-t-transparent" />
      </div>
    )
  }

  if (!session) {
    return <Navigate to="/login" replace />
  }

  if (isAuthenticated || hasActiveSubscriptionAccess(profile?.realAccountType, profile?.subscriptionStatus)) {
    return <Navigate to="/painel" replace />
  }

  const plan = getPlanForAccountType(profile?.realAccountType)
  if (!plan) {
    return <Navigate to="/painel" replace />
  }

  const statusLabel = profile?.subscriptionStatus
    ? SUBSCRIPTION_STATUS_LABELS[profile.subscriptionStatus]
    : 'Pagamento pendente'

  async function handleStartCheckout() {
    if (startingCheckout || verifying) return
    setStartingCheckout(true)
    try {
      const result = await createCheckoutSession()
      if (result.alreadyActive) {
        await reloadProfile()
        toast('Sua assinatura já está ativa!', 'success')
        navigate('/painel', { replace: true })
        return
      }
      if (result.url) {
        window.location.assign(result.url)
        return
      }
      toast('Não foi possível abrir a página de pagamento.', 'error')
    } catch (error) {
      toast(
        error instanceof Error ? error.message : 'Erro ao iniciar checkout no Stripe.',
        'error',
      )
    } finally {
      setStartingCheckout(false)
    }
  }

  async function handleRefreshStatus() {
    if (checkingRefresh || verifying) return
    setCheckingRefresh(true)
    try {
      if (sessionId) {
        const result = await verifyCheckoutSession(sessionId)
        if (result.active) {
          await reloadProfile()
          toast('Assinatura confirmada! Liberando acesso…', 'success')
          navigate('/painel', { replace: true })
          return
        }
      }
      await reloadProfile()
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        next.delete('checkout')
        return next
      })
      toast('Status atualizado. Conclua o pagamento para liberar o acesso.', 'info')
    } catch (error) {
      toast(
        error instanceof Error ? error.message : 'Não foi possível verificar o status agora.',
        'error',
      )
    } finally {
      setCheckingRefresh(false)
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-canvas px-4 py-10">
      <div className="w-full max-w-lg rounded-3xl border border-line bg-surface p-6 shadow-[0_18px_50px_rgba(11,29,54,0.06)] sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-accent">
              <CreditCard size={22} aria-hidden="true" />
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-accent">
                Ativar conta
              </p>
              <h1 className="text-xl font-semibold text-ink sm:text-2xl">{plan.name}</h1>
            </div>
          </div>
          <span className="shrink-0 rounded-full border border-line bg-canvas px-3 py-1 text-xs font-medium text-muted">
            {statusLabel}
          </span>
        </div>

        <p className="mt-4 text-sm leading-6 text-muted">
          {profile?.fullName ? `Olá, ${profile.fullName.split(' ')[0]}! ` : ''}
          Para liberar seu acesso completo ao Fluxo Fisioterapia, finalize a assinatura do seu plano.
        </p>

        {checkoutState === 'canceled' ? (
          <div className="mt-4 rounded-2xl border border-warning/30 bg-warning/10 p-4 text-sm text-ink">
            O pagamento foi cancelado. Você pode tentar novamente clicando no botão abaixo.
          </div>
        ) : null}

        {verifyMessage ? (
          <div className="mt-4 flex items-center gap-3 rounded-2xl border border-accent/25 bg-accent-soft/50 p-4 text-sm text-ink">
            {verifying ? (
              <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-forest border-t-transparent" />
            ) : null}
            <span>{verifyMessage}</span>
          </div>
        ) : null}

        <div className="mt-6 rounded-2xl border border-line bg-canvas/70 p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <p className="text-sm font-semibold text-ink">{plan.name}</p>
              <p className="text-xs text-muted">{plan.description}</p>
            </div>
            <div className="flex items-baseline gap-1">
              <span className="text-3xl font-bold tracking-tight text-ink">
                {plan.priceFormatted}
              </span>
              <span className="text-sm text-muted">{plan.intervalLabel}</span>
            </div>
          </div>

          <ul className="mt-5 space-y-2.5 border-t border-line pt-4">
            {plan.features.map((feature) => (
              <li key={feature} className="flex items-start gap-2.5 text-sm text-ink">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-forest/10 text-forest">
                  <Check size={12} aria-hidden="true" />
                </span>
                <span>{feature}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="mt-6 space-y-3">
          <Button
            type="button"
            fullWidth
            isLoading={startingCheckout || verifying}
            disabled={startingCheckout || verifying}
            onClick={() => void handleStartCheckout()}
          >
            <Lock size={16} aria-hidden="true" />
            Assinar agora — {plan.priceFormatted}
            {plan.intervalLabel}
          </Button>

          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              type="button"
              variant="secondary"
              fullWidth
              isLoading={checkingRefresh}
              disabled={verifying || startingCheckout}
              onClick={() => void handleRefreshStatus()}
            >
              <RefreshCw size={15} aria-hidden="true" />
              Já paguei, verificar acesso
            </Button>

            <Button
              type="button"
              variant="ghost"
              fullWidth
              disabled={verifying || startingCheckout}
              onClick={() => void signOut()}
            >
              Sair da conta
            </Button>
          </div>
        </div>

        <div className="mt-6 flex items-center justify-center gap-2 border-t border-line pt-4 text-xs text-muted">
          <ShieldCheck size={15} className="shrink-0 text-forest" aria-hidden="true" />
          <span>Pagamento seguro processado pelo Stripe. Cancele quando quiser.</span>
        </div>
      </div>
    </div>
  )
}
