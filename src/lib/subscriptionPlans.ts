import type { AccountType, SubscriptionStatus } from '@/types/account'

export type PaidPlanId = 'autonomo' | 'empresa'

export const TRIAL_PERIOD_DAYS = 7

export interface SubscriptionPlanInfo {
  id: PaidPlanId
  name: string
  shortLabel: string
  amountCents: number
  priceFormatted: string
  intervalLabel: string
  description: string
  features: readonly string[]
}

export const SUBSCRIPTION_PLANS: Record<PaidPlanId, SubscriptionPlanInfo> = {
  autonomo: {
    id: 'autonomo',
    name: 'Plano Autônomo',
    shortLabel: 'Autônomo',
    amountCents: 5990,
    priceFormatted: 'R$ 59,90',
    intervalLabel: '/mês',
    description: 'Ideal para fisioterapeutas que atendem de forma independente.',
    features: [
      'Prontuário completo e cadastro de pacientes',
      'Avaliação clínica com mapa corporal interativo',
      'Sessões, evoluções e gravação por voz com IA',
      'Agenda com sessões recorrentes',
      'Resumo clínico com IA e exportação em PDF',
      'Termos de consentimento com assinatura digital',
      'Controle financeiro próprio',
    ],
  },
  empresa: {
    id: 'empresa',
    name: 'Plano Empresa',
    shortLabel: 'Empresa',
    amountCents: 16990,
    priceFormatted: 'R$ 169,90',
    intervalLabel: '/mês',
    description: 'Para clínicas e consultórios que gerenciam uma equipe de fisioterapeutas.',
    features: [
      'Tudo incluso no Plano Autônomo',
      'Código exclusivo para vincular fisioterapeutas à equipe',
      'Aprovação e gestão de profissionais da clínica',
      'Visão centralizada de pacientes, agenda e prontuários',
      'Cada fisioterapeuta gerencia seus próprios atendimentos',
      'Histórico e registro de alterações por profissional',
    ],
  },
} as const

export const SUBSCRIPTION_STATUS_LABELS: Record<SubscriptionStatus, string> = {
  legacy: 'Acesso liberado',
  active: 'Assinatura ativa',
  trialing: 'Período de teste',
  included: 'Incluso na clínica',
  pending_payment: 'Pagamento pendente',
  past_due: 'Pagamento em atraso',
  canceled: 'Assinatura cancelada',
  unpaid: 'Pagamento não confirmado',
}

export function isPaidAccountType(accountType: AccountType | null | undefined): accountType is PaidPlanId {
  return accountType === 'autonomo' || accountType === 'empresa'
}

export function hasActiveSubscriptionAccess(
  accountType: AccountType | null | undefined,
  status: SubscriptionStatus | null | undefined,
): boolean {
  if (!accountType) return false
  // Fisioterapeuta vinculado a uma empresa não paga assinatura individual.
  if (accountType === 'fisioterapeuta') return true
  return status === 'legacy' || status === 'active' || status === 'trialing' || status === 'included'
}

export function requiresSubscriptionCheckout(
  accountType: AccountType | null | undefined,
  status: SubscriptionStatus | null | undefined,
): boolean {
  if (!isPaidAccountType(accountType)) return false
  return !hasActiveSubscriptionAccess(accountType, status)
}

export function getPlanForAccountType(accountType: AccountType | null | undefined): SubscriptionPlanInfo | null {
  if (!isPaidAccountType(accountType)) return null
  return SUBSCRIPTION_PLANS[accountType]
}

export function isEligibleForFreeTrial(input: {
  accountType: AccountType | null | undefined
  subscriptionStatus: SubscriptionStatus | null | undefined
  hasUsedTrial?: boolean | null
  stripeSubscriptionId?: string | null
}): boolean {
  if (!isPaidAccountType(input.accountType)) return false
  if (input.hasUsedTrial) return false
  if (input.stripeSubscriptionId) return false
  return input.subscriptionStatus === 'pending_payment'
}
