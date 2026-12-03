import { supabase } from '@/lib/supabase/client'
import { env } from '@/config/env'
import {
  checkRateLimit,
  formatRetryAfter,
  mapAuthError,
  mapDbError,
  resetRateLimit,
  sanitizeEmail,
  sanitizeText,
} from '@/lib/security'
import { isRejectedAccount, normalizeJoinCode } from '@/lib/accountAccess'
import {
  accountNameSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  recoveryPasswordSchema,
  registerSchema,
  type LoginFormData,
  type RecoveryPasswordFormData,
  type RegisterFormData,
} from '@/schemas/auth.schema'
import { fetchMembership } from '@/services/team.service'
import type { AccountSpace, AccountType, ClinicProfile, SubscriptionStatus } from '@/types/account'

const ACCOUNT_TYPES = new Set<AccountType>(['autonomo', 'empresa', 'fisioterapeuta'])
const SUBSCRIPTION_STATUSES = new Set<SubscriptionStatus>([
  'legacy',
  'active',
  'trialing',
  'included',
  'pending_payment',
  'past_due',
  'canceled',
  'unpaid',
])

interface ProfileRow {
  id: string
  full_name: string | null
  email: string | null
  role: string
  avatar_url: string | null
  is_active: boolean
  account_type: string | null
  active_space?: string | null
  crefito?: string | null
  subscription_status?: string | null
  subscription_plan?: string | null
  stripe_customer_id?: string | null
  stripe_subscription_id?: string | null
  subscription_current_period_end?: string | null
  has_used_trial?: boolean | null
  created_at: string
  updated_at: string
}

function mapAccountType(value: string | null): AccountType {
  if (value && ACCOUNT_TYPES.has(value as AccountType)) {
    return value as AccountType
  }
  return 'autonomo'
}

function accountTypes(row: ProfileRow): Pick<ClinicProfile, 'accountType' | 'realAccountType' | 'activeSpace'> {
  const realAccountType = mapAccountType(row.account_type)
  const activeSpace: AccountSpace =
    realAccountType === 'fisioterapeuta' && row.active_space === 'autonomo' ? 'autonomo' : 'principal'
  return {
    realAccountType,
    activeSpace,
    accountType: activeSpace === 'autonomo' ? 'autonomo' : realAccountType,
  }
}

function mapSubscriptionStatus(value: string | null | undefined, accountType: AccountType): SubscriptionStatus {
  if (value && SUBSCRIPTION_STATUSES.has(value as SubscriptionStatus)) {
    return value as SubscriptionStatus
  }
  if (accountType === 'fisioterapeuta') return 'included'
  // Compatibilidade: bancos ainda sem a coluna de assinatura mantêm acesso liberado.
  return 'legacy'
}

function mapClinicProfile(row: ProfileRow): ClinicProfile {
  const types = accountTypes(row)
  return {
    id: row.id,
    fullName: row.full_name ?? '',
    email: row.email ?? '',
    role: row.role,
    avatarUrl: row.avatar_url,
    isActive: row.is_active,
    ...types,
    crefito: row.crefito ?? '',
    subscriptionStatus: mapSubscriptionStatus(row.subscription_status, types.realAccountType),
    subscriptionPlan: row.subscription_plan ?? null,
    stripeCustomerId: row.stripe_customer_id ?? null,
    stripeSubscriptionId: row.stripe_subscription_id ?? null,
    subscriptionCurrentPeriodEnd: row.subscription_current_period_end ?? null,
    hasUsedTrial: Boolean(row.has_used_trial) || Boolean(row.stripe_subscription_id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function assertRateLimit(keys: string[]) {
  for (const key of keys) {
    const rateCheck = checkRateLimit(key)
    if (!rateCheck.allowed) {
      throw new Error(
        `Muitas tentativas. Tente novamente em ${formatRetryAfter(rateCheck.retryAfterMs ?? 0)}.`,
      )
    }
  }
}

export async function signInWithEmail(data: LoginFormData): Promise<void> {
  const parsed = loginSchema.parse(data)
  const email = sanitizeEmail(parsed.email)

  assertRateLimit([`auth:login:${email}`, 'auth:login:global'])

  const { data: authData, error } = await supabase.auth.signInWithPassword({
    email,
    password: parsed.password,
  })

  if (error) {
    throw new Error(mapAuthError(error))
  }

  resetRateLimit(`auth:login:${email}`)

  const userId = authData.user?.id
  if (!userId) return

  const profile = await fetchProfile(userId)
  if (!profile) return

  let membership = null
  try {
    membership = await fetchMembership(userId)
  } catch {
    // Query error: keep session. AuthProvider fail-closes fisio to /aguardando (D-03).
  }

  if (isRejectedAccount(profile.isActive, membership?.status)) {
    await signOut()
    throw new Error('Pedido recusado. Use outro e-mail para um novo cadastro.')
  }
}

export async function signUpWithEmail(
  data: RegisterFormData,
): Promise<{ needsEmailConfirmation: boolean; hasSession: boolean }> {
  const parsed = registerSchema.parse(data)
  const email = sanitizeEmail(parsed.email)
  const fullName = sanitizeText(parsed.fullName, 100)

  assertRateLimit([`auth:register:${email}`, 'auth:register:global'])

  const { data: signUpData, error } = await supabase.auth.signUp({
    email,
    password: parsed.password,
    options: {
      data: {
        full_name: fullName,
        crefito: parsed.crefito ? sanitizeText(parsed.crefito, 40) : null,
        account_type: parsed.accountType,
        join_code:
          parsed.accountType === 'fisioterapeuta'
            ? normalizeJoinCode(parsed.joinCode ?? '')
            : null,
      },
      emailRedirectTo: `${env.appUrl}/auth/confirm`,
    },
  })

  if (error) {
    throw new Error(mapAuthError(error))
  }

  // Para evitar enumeração de contas (Account Enumeration) segundo as melhores práticas
  // de segurança e privacidade (LGPD), não vazamos para o cliente se o e-mail já existe.
  resetRateLimit(`auth:register:${email}`)

  const hasSession = Boolean(signUpData.session)
  return { needsEmailConfirmation: !hasSession, hasSession }
}

export async function signOut(): Promise<void> {
  const { error } = await supabase.auth.signOut()
  if (error) {
    throw new Error(mapAuthError(error))
  }
}

const PROFILE_COLUMNS =
  'id, full_name, email, role, avatar_url, is_active, account_type, crefito, created_at, updated_at'
const PROFILE_SUBSCRIPTION_COLUMNS_BASE =
  'subscription_status, subscription_plan, stripe_customer_id, stripe_subscription_id, subscription_current_period_end'
const PROFILE_SUBSCRIPTION_COLUMNS =
  `${PROFILE_SUBSCRIPTION_COLUMNS_BASE}, has_used_trial`

export async function fetchProfile(userId: string): Promise<ClinicProfile | null> {
  let { data, error } = await supabase
    .from('profiles')
    .select(`${PROFILE_COLUMNS}, active_space, ${PROFILE_SUBSCRIPTION_COLUMNS}`)
    .eq('id', userId)
    .maybeSingle()

  // 42703 = coluna inexistente: faz fallback progressivo caso alguma migração ainda não tenha rodado.
  if (error?.code === '42703') {
    ;({ data, error } = await supabase
      .from('profiles')
      .select(`${PROFILE_COLUMNS}, active_space, ${PROFILE_SUBSCRIPTION_COLUMNS_BASE}`)
      .eq('id', userId)
      .maybeSingle())
  }

  if (error?.code === '42703') {
    ;({ data, error } = await supabase
      .from('profiles')
      .select(`${PROFILE_COLUMNS}, active_space`)
      .eq('id', userId)
      .maybeSingle())
  }

  if (error?.code === '42703') {
    ;({ data, error } = await supabase
      .from('profiles')
      .select(PROFILE_COLUMNS)
      .eq('id', userId)
      .maybeSingle())
  }

  if (error || !data) {
    return null
  }

  return mapClinicProfile(data as ProfileRow)
}

/** Troca o lado ativo (fisioterapeuta de empresa: empresa ⇄ autônomo). */
export async function setActiveSpace(space: AccountSpace): Promise<void> {
  const { error } = await supabase.rpc('set_active_space', { p_space: space })
  if (error) {
    throw new Error(
      error.code === 'PGRST202'
        ? 'Falta rodar o SQL do lado autônomo no Supabase.'
        : 'Não foi possível trocar de conta. Tente de novo.',
    )
  }
}

export async function updateOwnName(userId: string, fullName: string): Promise<void> {
  const parsedName = accountNameSchema.parse(fullName)

  const { error: updateError } = await supabase
    .from('profiles')
    .update({ full_name: parsedName })
    .eq('id', userId)

  if (updateError) {
    throw new Error(mapDbError(updateError))
  }

  const { error: metadataError } = await supabase.auth.updateUser({
    data: { full_name: parsedName },
  })

  if (metadataError) {
    throw new Error(mapAuthError(metadataError))
  }
}

export async function updateOwnCrefito(userId: string, crefito: string): Promise<void> {
  const valor = sanitizeText(crefito.trim(), 40)

  const { error } = await supabase
    .from('profiles')
    .update({ crefito: valor || null })
    .eq('id', userId)

  if (error) {
    throw new Error(mapDbError(error))
  }
}

export async function changePassword(
  email: string,
  input: { currentPassword: string; newPassword: string; confirmPassword: string },
): Promise<void> {
  const parsed = changePasswordSchema(email).parse(input)

  const { error } = await supabase.auth.updateUser({
    password: parsed.newPassword,
    current_password: parsed.currentPassword,
  })

  if (error) {
    throw new Error(mapAuthError(error))
  }
}

function mapRecoveryRequestError(error: {
  message?: string
  status?: number
  code?: string
}): string {
  if (
    error.code === 'over_request_rate_limit' ||
    error.status === 429 ||
    (error.message?.toLowerCase().includes('rate limit') ?? false)
  ) {
    return mapAuthError(error)
  }

  return 'Não foi possível enviar o link. Tente de novo.'
}

export async function requestPasswordReset(emailInput: string): Promise<void> {
  const parsed = forgotPasswordSchema.parse({ email: emailInput })
  const email = sanitizeEmail(parsed.email)

  assertRateLimit([`auth:recovery:${email}`, 'auth:recovery:global'])

  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${env.appUrl}/auth/confirm`,
  })

  if (error) {
    throw new Error(mapRecoveryRequestError(error))
  }

  resetRateLimit(`auth:recovery:${email}`)
}

export async function setPasswordFromRecovery(
  input: RecoveryPasswordFormData,
): Promise<void> {
  const parsed = recoveryPasswordSchema.parse(input)

  const rateKeys = ['auth:recovery:set:global']
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (user?.id) {
    rateKeys.unshift(`auth:recovery:set:${user.id}`)
  }
  assertRateLimit(rateKeys)

  const { error } = await supabase.auth.updateUser({
    password: parsed.password,
  })

  if (error) {
    throw new Error(
      mapAuthError(error) || 'Não foi possível salvar a nova senha. Tente de novo.',
    )
  }

  await signOut()
}
