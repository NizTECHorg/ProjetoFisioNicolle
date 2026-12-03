import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import { useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import { Camera, CreditCard, ExternalLink, Trash2 } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { z } from 'zod'
import { DeleteAccountDialog } from '@/components/account/DeleteAccountDialog'
import { PdfBrandingCard } from '@/components/account/PdfBrandingCard'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { PageHeader } from '@/components/ui/PageHeader'
import { useAuth } from '@/hooks/useAuth'
import { accountTypeLabel } from '@/lib/accountAccess'
import { accountDeletionKind } from '@/lib/accountDeletion'
import { preparePatientPhoto } from '@/lib/cropPatientPhoto'
import {
  getPlanForAccountType,
  SUBSCRIPTION_STATUS_LABELS,
} from '@/lib/subscriptionPlans'
import {
  accountNameSchema,
  changePasswordSchema,
  crefitoFormSchema,
  type ChangePasswordFormData,
  type CrefitoFormData,
} from '@/schemas/auth.schema'
import { removeAccountPhoto, signAccountAvatarUrl, uploadAccountPhoto } from '@/services/accountPhoto.service'
import {
  countAccountDeletionPatients,
  signOutAfterAccountDeletion,
} from '@/services/accountDeletion.service'
import { changePassword, updateOwnCrefito, updateOwnName } from '@/services/auth.service'
import { createBillingPortalSession } from '@/services/billing.service'
import { toast } from '@/stores/toast.store'

const PERMISSION = 'Você não tem permissão para esta ação.'
const PHOTO_TYPE = 'Envie PNG, JPEG ou WebP.'
const PHOTO_SIZE = 'A foto deve ter no máximo 8 MB.'
const PHOTO_SAVE = 'Não foi possível salvar a foto. Tente de novo.'
const PHOTO_REMOVE = 'Não foi possível remover a foto. Tente de novo.'
const CREFITO_SAVE = 'Não foi possível salvar. Tente de novo.'
const NAME_SAVE = 'Não foi possível salvar o nome. Tente de novo.'
const WRONG_CURRENT_PASSWORD = 'Senha atual incorreta.'
const SAME_PASSWORD = 'A nova senha deve ser diferente da atual.'
const PASSWORD_RATE_LIMIT = 'Muitas tentativas. Aguarde e tente novamente mais tarde.'
const PASSWORD_SAVE = 'Não foi possível atualizar a senha. Tente de novo.'
const PASSWORD_HINT = 'Mínimo 8 caracteres, com maiúscula, minúscula, número e caractere especial'
const EMPTY_PASSWORD_FORM: ChangePasswordFormData = {
  currentPassword: '',
  newPassword: '',
  confirmPassword: '',
}

const nameFormSchema = z.object({
  fullName: accountNameSchema,
})

type NameForm = z.infer<typeof nameFormSchema>

function knownPhotoMessage(error: unknown): string | null {
  if (!(error instanceof Error)) return null
  if (
    error.message === PERMISSION ||
    error.message === PHOTO_TYPE ||
    error.message === PHOTO_SIZE ||
    error.message === PHOTO_SAVE ||
    error.message === PHOTO_REMOVE
  ) {
    return error.message
  }
  return null
}

function accountInitials(displayName: string): string {
  const initials = displayName
    .split(' ')
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase()
  return initials || 'U'
}

export function AccountPage() {
  const { profile, user, membership, reloadProfile } = useAuth()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const savedName = (profile?.fullName ?? user?.user_metadata.full_name ?? '').trim()
  const email = user?.email ?? profile?.email ?? ''
  const avatarPath =
    typeof profile?.avatarUrl === 'string' && profile.avatarUrl.length > 0 ? profile.avatarUrl : null
  const initials = accountInitials(savedName || 'Usuário')

  const [signedUrl, setSignedUrl] = useState<string | null>(null)
  const [imageBroken, setImageBroken] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deletePatientCount, setDeletePatientCount] = useState<number | null>(null)
  const [openingPortal, setOpeningPortal] = useState(false)
  const deletionKind = accountDeletionKind(profile?.realAccountType, membership)
  const subscriptionPlan = getPlanForAccountType(profile?.realAccountType)
  const subscriptionStatusLabel = profile?.subscriptionStatus
    ? SUBSCRIPTION_STATUS_LABELS[profile.subscriptionStatus]
    : 'Acesso liberado'
  const renewalDateLabel = profile?.subscriptionCurrentPeriodEnd
    ? new Intl.DateTimeFormat('pt-BR').format(new Date(profile.subscriptionCurrentPeriodEnd))
    : null

  async function onOpenBillingPortal() {
    if (openingPortal) return
    setOpeningPortal(true)
    try {
      const { url } = await createBillingPortalSession()
      window.location.assign(url)
    } catch (error) {
      toast(
        error instanceof Error
          ? error.message
          : 'Não foi possível abrir o portal de assinatura.',
        'error',
      )
    } finally {
      setOpeningPortal(false)
    }
  }

  const {
    register,
    handleSubmit,
    watch,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<NameForm>({
    resolver: zodResolver(nameFormSchema),
    defaultValues: { fullName: savedName },
  })

  const savedCrefito = (profile?.crefito ?? '').trim()
  const {
    register: registerCrefito,
    handleSubmit: handleCrefitoSubmit,
    watch: watchCrefito,
    reset: resetCrefito,
    formState: { errors: crefitoErrors, isSubmitting: crefitoSubmitting },
  } = useForm<CrefitoFormData>({
    resolver: zodResolver(crefitoFormSchema),
    defaultValues: { crefito: savedCrefito },
  })
  const crefitoUnchanged = (watchCrefito('crefito') ?? '').trim() === savedCrefito

  useEffect(() => {
    resetCrefito({ crefito: savedCrefito })
  }, [savedCrefito, resetCrefito])

  async function onCrefitoSubmit(data: CrefitoFormData) {
    if (!user?.id) return
    try {
      await updateOwnCrefito(user.id, data.crefito)
      await reloadProfile()
      toast('CREFITO salvo.', 'success')
    } catch (error) {
      toast(error instanceof Error && error.message === PERMISSION ? PERMISSION : CREFITO_SAVE, 'error')
    }
  }

  const nameValue = watch('fullName')
  const nameUnchanged = nameValue.trim() === savedName
  const showingPhoto = Boolean(signedUrl) && !imageBroken

  const sessionEmailRef = useRef(email)
  sessionEmailRef.current = email
  const [showPasswords, setShowPasswords] = useState(false)
  const resolvePassword = useCallback<Resolver<ChangePasswordFormData>>(
    (values, context, options) =>
      zodResolver(changePasswordSchema(sessionEmailRef.current))(values, context, options),
    [],
  )
  const {
    register: registerPassword,
    handleSubmit: handlePasswordSubmit,
    reset: resetPassword,
    setError: setPasswordError,
    setFocus: setPasswordFocus,
    setValue: setPasswordValue,
    formState: { errors: passwordErrors, isSubmitting: isPasswordSubmitting },
  } = useForm<ChangePasswordFormData>({
    resolver: resolvePassword,
    defaultValues: EMPTY_PASSWORD_FORM,
  })

  useEffect(() => {
    reset({ fullName: savedName })
  }, [savedName, reset])

  useEffect(() => {
    let cancelled = false
    setImageBroken(false)
    if (!avatarPath) {
      setSignedUrl(null)
      return
    }
    void signAccountAvatarUrl(avatarPath)
      .then((url) => {
        if (!cancelled) setSignedUrl(url)
      })
      .catch(() => {
        if (!cancelled) setSignedUrl(null)
      })
    return () => {
      cancelled = true
    }
  }, [avatarPath])

  async function onPhotoChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    if (uploading) {
      input.value = ''
      return
    }
    const file = input.files?.[0]
    input.value = ''
    if (!file || !user?.id) return
    setUploading(true)
    try {
      const prepared = await preparePatientPhoto(file)
      await uploadAccountPhoto(user.id, prepared.blob, prepared.mimeType)
      toast('Foto atualizada.', 'success')
      await reloadProfile()
    } catch (error) {
      toast(knownPhotoMessage(error) ?? PHOTO_SAVE, 'error')
    } finally {
      setUploading(false)
    }
  }

  async function onRemovePhoto() {
    if (!user?.id || removing) return
    setRemoving(true)
    try {
      await removeAccountPhoto(user.id)
      toast('Foto removida.', 'success')
      setConfirmOpen(false)
      await reloadProfile()
    } catch (error) {
      toast(knownPhotoMessage(error) ?? PHOTO_REMOVE, 'error')
    } finally {
      setRemoving(false)
    }
  }

  async function onSubmit(data: NameForm) {
    if (!user?.id) return
    try {
      await updateOwnName(user.id, data.fullName)
      await reloadProfile()
      toast('Nome atualizado.', 'success')
    } catch (error) {
      if (error instanceof Error && error.message === PERMISSION) {
        toast(PERMISSION, 'error')
        return
      }
      toast(NAME_SAVE, 'error')
    }
  }

  async function onPasswordSubmit(data: ChangePasswordFormData) {
    try {
      await changePassword(email, data)
      resetPassword(EMPTY_PASSWORD_FORM)
      toast('Senha atualizada.', 'success')
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      if (message === WRONG_CURRENT_PASSWORD) {
        setPasswordValue('currentPassword', '')
        setPasswordError('currentPassword', { type: 'server', message: WRONG_CURRENT_PASSWORD })
        setPasswordFocus('currentPassword')
        return
      }
      if (message === SAME_PASSWORD) {
        setPasswordError('newPassword', { type: 'server', message: SAME_PASSWORD })
        return
      }
      if (message === PASSWORD_RATE_LIMIT) {
        toast(PASSWORD_RATE_LIMIT, 'error')
        return
      }
      toast(PASSWORD_SAVE, 'error')
    }
  }

  function openDeleteDialog() {
    setDeletePatientCount(null)
    setDeleteOpen(true)
    if (deletionKind === 'empresa') {
      void countAccountDeletionPatients().then(setDeletePatientCount)
    }
  }

  async function onAccountDeleted() {
    await signOutAfterAccountDeletion()
    queryClient.clear()
    navigate('/', { replace: true })
    toast('Sua conta foi excluída.', 'success')
  }

  return (
    <section className="mx-auto w-full max-w-2xl font-sans">
      <PageHeader
        className="dash-in"
        title="Minha conta" info="Seus dados de acesso. Troque foto, nome e senha; a exclusão da conta também fica aqui."
        description="Foto, nome, senha e exclusão desta conta."
      />

      <div className="space-y-6">
      <article className="rounded-2xl border border-line bg-surface p-4 text-ink md:p-6">
        <div className="flex flex-col gap-4">
          <h2 className="text-xl font-semibold leading-[1.2]">Foto e nome</h2>

          <div className="flex flex-wrap items-center gap-2">
            <label
              className="group/photo relative inline-flex h-16 w-16 shrink-0 overflow-hidden rounded-full"
              aria-busy={uploading}
            >
              {showingPhoto ? (
                <img
                  src={signedUrl ?? undefined}
                  alt=""
                  className="h-full w-full object-cover"
                  onError={() => setImageBroken(true)}
                />
              ) : (
                <span className="flex h-full w-full items-center justify-center bg-accent/20 text-sm font-semibold text-accent">
                  {initials}
                </span>
              )}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
                className="sr-only"
                aria-label={showingPhoto ? 'Trocar foto' : 'Escolher foto'}
                disabled={uploading}
                onChange={(event) => {
                  void onPhotoChange(event)
                }}
              />
              <span className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-full bg-forest/55 text-white opacity-0 group-hover/photo:opacity-100 group-focus-within/photo:opacity-100 [@media(hover:none)]:opacity-100">
                {uploading ? (
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                ) : (
                  <Camera aria-hidden="true" size={20} />
                )}
              </span>
            </label>

            {avatarPath ? (
              <button
                type="button"
                className="inline-flex min-h-11 items-center px-2 text-xs text-muted hover:text-error"
                onClick={() => setConfirmOpen(true)}
              >
                Remover foto
              </button>
            ) : null}
          </div>

          <div className="flex flex-col gap-2">
            <div className="space-y-2">
              <p className="text-sm leading-normal">E-mail</p>
              <p className="text-sm leading-normal">{email}</p>
              <p className="text-xs leading-normal text-muted">O e-mail de login não muda aqui.</p>
            </div>
            <div className="space-y-2">
              <p className="text-sm leading-normal">Tipo de conta</p>
              <p className="text-sm leading-normal">
                {profile?.realAccountType === 'fisioterapeuta'
                  ? `Fisioterapeuta · usando a ${profile.activeSpace === 'autonomo' ? 'conta autônoma' : 'conta da empresa'}`
                  : accountTypeLabel(profile?.accountType)}
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-4" noValidate>
            <Input
              label="Nome"
              type="text"
              autoComplete="name"
              error={errors.fullName?.message}
              {...register('fullName')}
            />
            <div>
              <Button type="submit" isLoading={isSubmitting} disabled={nameUnchanged}>
                Salvar nome
              </Button>
            </div>
          </form>
        </div>
      </article>

      <PdfBrandingCard accountType={profile?.accountType} />

      <article className="rounded-2xl border border-line bg-surface p-4 text-ink md:p-6">
        <form
          onSubmit={handleCrefitoSubmit(onCrefitoSubmit)}
          className="flex flex-col gap-4"
          noValidate
        >
          <h2 className="text-xl font-semibold leading-[1.2]">CREFITO</h2>
          <Input
            label="CREFITO"
            type="text"
            autoComplete="off"
            maxLength={40}
            placeholder="Ex.: CREFITO-3/123456-F"
            error={crefitoErrors.crefito?.message}
            {...registerCrefito('crefito')}
          />
          <div>
            <Button type="submit" isLoading={crefitoSubmitting} disabled={crefitoUnchanged}>
              Salvar CREFITO
            </Button>
          </div>
        </form>
      </article>

      <article className="rounded-2xl border border-line bg-surface p-4 text-ink md:p-6">
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CreditCard size={18} className="text-accent" aria-hidden="true" />
              <h2 className="text-xl font-semibold leading-[1.2]">Assinatura</h2>
            </div>
            <span className="rounded-full border border-line bg-canvas px-3 py-1 text-xs font-medium text-forest">
              {subscriptionStatusLabel}
            </span>
          </div>

          <div className="space-y-1 text-sm text-muted">
            {subscriptionPlan ? (
              <p className="text-ink">
                <strong className="font-semibold">{subscriptionPlan.name}</strong> —{' '}
                {subscriptionPlan.priceFormatted}
                {subscriptionPlan.intervalLabel}
              </p>
            ) : (
              <p className="text-ink">
                <strong className="font-semibold">Acesso vinculado à clínica</strong>
              </p>
            )}
            {profile?.subscriptionStatus === 'legacy' ? (
              <p>Sua conta já estava cadastrada e possui acesso liberado.</p>
            ) : profile?.subscriptionStatus === 'trialing' ? (
              <p>
                {renewalDateLabel
                  ? `Seu período de teste grátis de 7 dias vai até ${renewalDateLabel}. Se não cancelar antes dessa data, a primeira mensalidade será cobrada automaticamente.`
                  : 'Você está no período de teste grátis de 7 dias. Se não cancelar antes do fim do teste, a primeira mensalidade será cobrada automaticamente.'}
              </p>
            ) : renewalDateLabel ? (
              <p>Próxima renovação prevista: {renewalDateLabel}.</p>
            ) : null}
            {profile?.stripeCustomerId ? (
              <p className="text-xs text-muted">
                Para cancelar sua assinatura, trocar o cartão ou ver recibos, acesse o portal abaixo.
              </p>
            ) : null}
          </div>

          {profile?.stripeCustomerId ? (
            <div>
              <Button
                type="button"
                variant="secondary"
                isLoading={openingPortal}
                onClick={() => void onOpenBillingPortal()}
              >
                <ExternalLink size={15} aria-hidden="true" />
                Gerenciar assinatura e faturas
              </Button>
            </div>
          ) : null}
        </div>
      </article>

      <article className="rounded-2xl border border-line bg-surface p-4 text-ink md:p-6">
        <form
          onSubmit={handlePasswordSubmit(onPasswordSubmit)}
          className="flex flex-col gap-4"
          noValidate
        >
          <h2 className="text-xl font-semibold leading-[1.2]">Senha</h2>
          <p className="text-sm leading-normal text-muted">
            Informe a senha atual para gravar a nova.
          </p>
          <Input
            label="Senha atual"
            type={showPasswords ? 'text' : 'password'}
            autoComplete="current-password"
            placeholder="••••••••••••"
            error={passwordErrors.currentPassword?.message}
            {...registerPassword('currentPassword')}
          />
          <Input
            label="Nova senha"
            type={showPasswords ? 'text' : 'password'}
            autoComplete="new-password"
            placeholder="••••••••••••"
            hint={PASSWORD_HINT}
            error={passwordErrors.newPassword?.message}
            {...registerPassword('newPassword')}
          />
          <Input
            label="Confirmar nova senha"
            type={showPasswords ? 'text' : 'password'}
            autoComplete="new-password"
            placeholder="••••••••••••"
            error={passwordErrors.confirmPassword?.message}
            {...registerPassword('confirmPassword')}
          />
          <button
            type="button"
            onClick={() => setShowPasswords((current) => !current)}
            className="inline-flex min-h-11 items-center text-xs text-muted transition-colors hover:text-forest"
          >
            {showPasswords ? 'Ocultar senhas' : 'Mostrar senhas'}
          </button>
          <div>
            <Button type="submit" isLoading={isPasswordSubmitting}>
              Salvar senha
            </Button>
          </div>
        </form>
      </article>

      <section
        aria-labelledby="account-danger-zone"
        className="min-w-0 rounded-2xl border border-error/25 bg-error/5 p-4 sm:p-5"
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p
              id="account-danger-zone"
              className="text-xs font-semibold uppercase tracking-[0.16em] text-error"
            >
              Área sensível
            </p>
            <h2 className="mt-1 text-sm font-semibold text-ink">Excluir minha conta</h2>
            <p className="mt-1 text-xs leading-5 text-muted">
              {deletionKind === 'fisio_empresa'
                ? 'Apaga a sua conta, de vez. Os pacientes que você cadastrou ficam com a empresa.'
                : 'Apaga a sua conta e tudo dela, de vez. Não dá para desfazer.'}
            </p>
          </div>
          <button
            type="button"
            onClick={openDeleteDialog}
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-2xl border border-error/30 bg-surface px-4 text-sm font-semibold text-error transition-colors hover:bg-error hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-error/30"
          >
            <Trash2 aria-hidden="true" size={16} />
            Excluir minha conta
          </button>
        </div>
      </section>
      </div>

      <ConfirmDialog
        open={confirmOpen && Boolean(avatarPath)}
        title="Remover foto"
        description="A foto sai da sua conta. As iniciais voltam."
        confirmLabel="Remover foto"
        cancelLabel="Voltar"
        tone="danger"
        isLoading={removing}
        onConfirm={() => {
          void onRemovePhoto()
        }}
        onClose={() => {
          if (!removing) setConfirmOpen(false)
        }}
      />

      <DeleteAccountDialog
        open={deleteOpen && Boolean(user?.id)}
        userId={user?.id ?? ''}
        kind={deletionKind}
        patientCount={deletePatientCount}
        onClose={() => setDeleteOpen(false)}
        onDeleted={onAccountDeleted}
      />
    </section>
  )
}
