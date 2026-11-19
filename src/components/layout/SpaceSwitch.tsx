import { useState } from 'react'
import { Building2, UserRound } from 'lucide-react'
import { useAuth } from '@/hooks/useAuth'
import { toast } from '@/stores/toast.store'
import type { AccountSpace } from '@/types/account'

const LADOS: Array<{ space: AccountSpace; label: string; icon: typeof Building2 }> = [
  { space: 'principal', label: 'Empresa', icon: Building2 },
  { space: 'autonomo', label: 'Autônomo', icon: UserRound },
]

/**
 * Fisioterapeuta de empresa: alterna entre a conta da empresa (compartilhada) e a conta
 * autônoma (100% dele). Cada lado tem os próprios pacientes, agenda, quadro, contatos e PDFs.
 */
export function SpaceSwitch({ tone = 'dark' }: { tone?: 'dark' | 'light' }) {
  const { profile, switchSpace } = useAuth()
  const [trocando, setTrocando] = useState<AccountSpace | null>(null)

  if (!profile || profile.realAccountType !== 'fisioterapeuta') return null
  const atual = profile.activeSpace

  async function trocar(space: AccountSpace) {
    if (space === atual || trocando) return
    setTrocando(space)
    try {
      await switchSpace(space)
    } catch (error) {
      setTrocando(null)
      toast(error instanceof Error ? error.message : 'Não foi possível trocar de conta.', 'error')
    }
  }

  const escuro = tone === 'dark'

  return (
    <div
      role="radiogroup"
      aria-label="Conta em uso"
      className={[
        'grid grid-cols-2 gap-1 rounded-2xl p-1',
        escuro ? 'bg-white/[0.07]' : 'bg-canvas',
      ].join(' ')}
    >
      {LADOS.map(({ space, label, icon: Icon }) => {
        const ativo = space === atual
        const carregando = trocando === space
        return (
          <button
            key={space}
            type="button"
            role="radio"
            aria-checked={ativo}
            disabled={trocando !== null}
            onClick={() => void trocar(space)}
            className={[
              'flex min-h-10 items-center justify-center gap-1.5 rounded-xl px-2 text-xs font-semibold transition-colors',
              'disabled:cursor-wait',
              ativo
                ? escuro
                  ? 'bg-white text-forest shadow-sm'
                  : 'bg-forest text-white shadow-sm'
                : escuro
                  ? 'text-white/60 hover:bg-white/10 hover:text-white'
                  : 'text-muted hover:bg-surface hover:text-ink',
            ].join(' ')}
          >
            {carregando ? (
              <span
                aria-hidden
                className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
              />
            ) : (
              <Icon size={15} strokeWidth={1.9} aria-hidden />
            )}
            {label}
          </button>
        )
      })}
    </div>
  )
}
