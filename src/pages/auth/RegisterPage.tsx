import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { AuthLayout } from '@/components/auth/AuthLayout'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { getPlanForAccountType } from '@/lib/subscriptionPlans'
import { registerSchema, type RegisterFormData } from '@/schemas/auth.schema'
import { signUpWithEmail } from '@/services/auth.service'
import { lookupOrganizationByCode } from '@/services/team.service'
import { toast } from '@/stores/toast.store'

const ACCOUNT_TYPE_OPTIONS = [
  { value: '', label: 'Selecione o tipo' },
  { value: 'autonomo', label: 'Autônomo — atendo sozinho (R$ 59,90/mês)' },
  { value: 'empresa', label: 'Empresa — clínica que monta equipe (R$ 169,90/mês)' },
  { value: 'fisioterapeuta', label: 'Fisioterapeuta — trabalho em uma empresa' },
]

export function RegisterPage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const initialPlanParam = searchParams.get('plano')
  const initialAccountType =
    initialPlanParam === 'autonomo' || initialPlanParam === 'empresa'
      ? initialPlanParam
      : ('' as RegisterFormData['accountType'])

  const [accountCreated, setAccountCreated] = useState(false)
  const [showPassword, setShowPassword] = useState(false)

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    clearErrors,
    formState: { errors, isSubmitting },
  } = useForm<RegisterFormData>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      fullName: '',
      email: '',
      accountType: initialAccountType,
      joinCode: '',
      password: '',
      confirmPassword: '',
    },
  })

  const accountType = watch('accountType')
  const selectedPlan = getPlanForAccountType(accountType)
  const accountTypeField = register('accountType')

  async function onSubmit(data: RegisterFormData) {
    try {
      if (data.accountType === 'fisioterapeuta') {
        const exists = await lookupOrganizationByCode(data.joinCode ?? '')
        if (!exists) {
          toast(
            'Código da empresa não encontrado. Confira com o responsável e tente de novo.',
            'error',
          )
          return
        }
      }

      const { needsEmailConfirmation, hasSession } = await signUpWithEmail(data)
      setAccountCreated(true)

      if (data.accountType === 'fisioterapeuta') {
        toast('Cadastro concluído. Aguarde a empresa aceitar seu pedido.', 'success')
        return
      }

      if (hasSession) {
        toast('Perfil criado! Finalize o pagamento para liberar seu acesso.', 'success')
        navigate('/assinatura', { replace: true })
        return
      }

      // Vai para o login com o aviso em destaque (fica na tela até a pessoa fechar).
      navigate('/login', {
        replace: true,
        state: { contaCriada: { email: data.email, confirmarEmail: needsEmailConfirmation } },
      })
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Erro ao criar conta.', 'error')
    }
  }

  return (
    <AuthLayout
      title="Criar conta"
      subtitle="Cadastre-se para começar a gerenciar sua clínica"
      footer={
        <p>
          Já tem conta?{' '}
          <Link to="/login" className="font-medium text-forest hover:text-forest-mid">
            Entrar
          </Link>
        </p>
      }
    >
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-5" noValidate autoComplete="off">
        <Input
          label="Nome completo"
          type="text"
          autoComplete="name"
          placeholder="Seu nome"
          error={errors.fullName?.message}
          {...register('fullName')}
        />

        <div className="space-y-2">
          <Input
            label="CREFITO (opcional)"
            type="text"
            autoComplete="off"
            maxLength={40}
            placeholder="Ex.: CREFITO-3/123456-F"
            error={errors.crefito?.message}
            {...register('crefito')}
          />
          <p className="text-sm text-muted">
            Usado nos termos de consentimento. Você pode preencher depois em Minha conta.
          </p>
        </div>

        <Input
          label="E-mail"
          type="email"
          autoComplete="email"
          inputMode="email"
          spellCheck={false}
          placeholder="seu@email.com"
          error={errors.email?.message}
          {...register('email')}
        />

        <Select
          label="Tipo de conta"
          error={errors.accountType?.message}
          options={ACCOUNT_TYPE_OPTIONS}
          {...accountTypeField}
          onChange={(event) => {
            void accountTypeField.onChange(event)
            if (event.target.value !== 'fisioterapeuta') {
              setValue('joinCode', '')
              clearErrors('joinCode')
            }
          }}
        />

        {selectedPlan && (
          <div className="rounded-2xl border border-accent/25 bg-accent-soft/40 p-4 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-semibold text-ink">{selectedPlan.name}</span>
              <span className="font-bold text-forest">
                7 dias grátis · depois {selectedPlan.priceFormatted}
                {selectedPlan.intervalLabel}
              </span>
            </div>
            <p className="mt-1.5 text-xs leading-5 text-muted">
              Ao concluir o cadastro e entrar, você informa o cartão no checkout seguro da Stripe (R$
              0 hoje) e usa o plano por 7 dias grátis. Se não cancelar antes do fim do teste em Minha
              conta → Gerenciar assinatura e faturas, a mensalidade de {selectedPlan.priceFormatted} é
              cobrada automaticamente.
            </p>
          </div>
        )}

        {accountType === 'fisioterapeuta' && (
          <Input
            label="Código da empresa"
            placeholder="ABCD1234"
            hint="Peça o código de 8 caracteres ao responsável da clínica."
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="characters"
            error={errors.joinCode?.message}
            {...register('joinCode')}
          />
        )}

        <Input
          label="Senha"
          type={showPassword ? 'text' : 'password'}
          autoComplete="new-password"
          placeholder="••••••••••••"
          hint="Mínimo 8 caracteres, com maiúscula, minúscula, número e caractere especial"
          error={errors.password?.message}
          {...register('password')}
        />

        <Input
          label="Confirmar senha"
          type={showPassword ? 'text' : 'password'}
          autoComplete="new-password"
          placeholder="••••••••••••"
          error={errors.confirmPassword?.message}
          {...register('confirmPassword')}
        />

        <button
          type="button"
          onClick={() => setShowPassword((prev) => !prev)}
          className="text-xs text-muted transition-colors hover:text-forest"
        >
          {showPassword ? 'Ocultar senhas' : 'Mostrar senhas'}
        </button>

        <Button type="submit" fullWidth isLoading={isSubmitting} disabled={accountCreated}>
          Criar conta
        </Button>
      </form>
    </AuthLayout>
  )
}
