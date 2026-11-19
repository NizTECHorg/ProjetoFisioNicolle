import { useId, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { RequiredMark } from '@/components/ui/RequiredMark'
import {
  PAISES,
  documentoDoCampo,
  exemploDocumento,
  exemploTelefone,
  formatarDocumento,
  formatarNumero,
  lerDocumento,
  lerTelefone,
  pais,
  rotuloDocumento,
  telefoneDoCampo,
  type PaisCodigo,
} from '@/lib/paisFormato'

type CampoPaisProps = {
  /** Sem rótulo visível (use `ariaLabel`). */
  label?: string
  ariaLabel?: string
  value: string | null | undefined
  onChange: (value: string) => void
  onBlur?: () => void
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void
  error?: string
  hint?: string
  requiredMark?: boolean
  autoFocus?: boolean
  /** Versão menor, para listas dentro de diálogos. */
  compact?: boolean
  /** Borda vermelha sem mensagem (a mensagem fica fora). */
  invalid?: boolean
  /** Avisado quando a pessoa troca o país no seletor. */
  onPaisChange?: (codigo: PaisCodigo) => void
  /** País vindo de fora (ex.: o do telefone). Quando muda, o campo passa a usar esse país. */
  paisSugerido?: PaisCodigo
}

/** Guarda o país escolhido; quando o valor muda por fora (ex.: reset do formulário), segue o país do valor. */
function usePais(
  value: string,
  ler: (v: string) => PaisCodigo,
  sugerido?: PaisCodigo,
): [PaisCodigo, (p: PaisCodigo) => void] {
  const [escolhido, setEscolhido] = useState<PaisCodigo>(() => (value.trim() || !sugerido ? ler(value) : sugerido))
  const [visto, setVisto] = useState(value)
  const [sugeridoVisto, setSugeridoVisto] = useState(sugerido)
  if (value !== visto) {
    setVisto(value)
    if (value.trim()) setEscolhido(ler(value))
  }
  if (sugerido !== sugeridoVisto) {
    setSugeridoVisto(sugerido)
    if (sugerido) setEscolhido(sugerido)
  }
  return [value.trim() ? ler(value) : escolhido, setEscolhido]
}

function CampoPais({
  label,
  ariaLabel,
  error,
  hint,
  requiredMark,
  compact,
  invalid,
  paisAtual,
  curtoPais,
  opcaoPais,
  onPais,
  input,
}: Omit<CampoPaisProps, 'value' | 'onChange'> & {
  paisAtual: PaisCodigo
  curtoPais: (codigo: PaisCodigo) => string
  opcaoPais: (codigo: PaisCodigo) => string
  onPais: (codigo: PaisCodigo) => void
  input: (props: { id: string; className: string; describedBy?: string }) => ReactNode
}) {
  const id = useId()
  const errorId = `${id}-erro`
  const hintId = `${id}-dica`
  const temErro = !!error || !!invalid
  const borda = temErro ? 'border-error' : 'border-line hover:border-forest/25'
  const altura = compact ? 'min-h-11 text-sm' : 'py-3.5'
  const raio = compact ? 'rounded-xl' : 'rounded-2xl'

  return (
    <div className={compact ? 'min-w-0 flex-1 space-y-1' : 'space-y-2'}>
      {label ? (
        <label htmlFor={id} className="flex items-center gap-1.5 text-sm font-medium text-ink">
          {label}
          {requiredMark ? <RequiredMark /> : null}
        </label>
      ) : null}
      <div
        className={[
          'flex w-full items-stretch border bg-canvas transition-colors duration-200',
          'focus-within:border-accent focus-within:bg-surface focus-within:ring-2 focus-within:ring-accent/25',
          raio,
          borda,
        ].join(' ')}
      >
        <div className="relative flex shrink-0 items-center gap-1 border-r border-line pl-3 pr-2 text-sm text-ink">
          <span aria-hidden className="whitespace-nowrap">
            {curtoPais(paisAtual)}
          </span>
          <ChevronDown size={14} aria-hidden className="text-muted" />
          <select
            aria-label={`País — ${ariaLabel ?? label ?? 'campo'}`}
            value={paisAtual}
            onChange={(e) => onPais(e.target.value as PaisCodigo)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          >
            {PAISES.map((p) => (
              <option key={p.codigo} value={p.codigo}>
                {opcaoPais(p.codigo)}
              </option>
            ))}
          </select>
        </div>
        {input({
          id,
          className: [
            'w-full min-w-0 flex-1 bg-transparent px-3 text-ink placeholder:text-muted/50 focus:outline-none',
            altura,
            raio,
          ].join(' '),
          describedBy: error ? errorId : hint ? hintId : undefined,
        })}
      </div>
      {hint && !error ? (
        <p id={hintId} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="text-xs text-error">
          {error}
        </p>
      ) : null}
    </div>
  )
}

/** Telefone com país: escolhe o país e o número sai no formato daquele país. */
export function TelefoneInput(props: CampoPaisProps) {
  const value = props.value ?? ''
  const [paisAtual, setPais] = usePais(value, (v) => lerTelefone(v).pais, props.paisSugerido)
  const lido = lerTelefone(value)
  const numero = value.trim() ? lido.numero : ''

  return (
    <CampoPais
      {...props}
      paisAtual={paisAtual}
      curtoPais={(c) => {
        const p = pais(c)
        return p.ddi ? `${p.bandeira} +${p.ddi}` : `${p.bandeira} +`
      }}
      opcaoPais={(c) => {
        const p = pais(c)
        return p.ddi ? `${p.bandeira} ${p.nome} (+${p.ddi})` : `${p.bandeira} ${p.nome}`
      }}
      onPais={(codigo) => {
        setPais(codigo)
        props.onChange(telefoneDoCampo(codigo, numero))
        props.onPaisChange?.(codigo)
      }}
      input={({ id, className, describedBy }) => (
        <input
          id={id}
          type="tel"
          inputMode="tel"
          autoComplete="off"
          autoFocus={props.autoFocus}
          aria-label={props.label ? undefined : props.ariaLabel}
          aria-invalid={!!props.error || !!props.invalid}
          aria-describedby={describedBy}
          placeholder={exemploTelefone(paisAtual)}
          value={formatarNumero(paisAtual, numero)}
          onChange={(e) => props.onChange(telefoneDoCampo(paisAtual, e.target.value))}
          onBlur={props.onBlur}
          onKeyDown={props.onKeyDown}
          className={className}
        />
      )}
    />
  )
}

/** Documento com país: CPF no Brasil, NIF em Portugal, DNI na Argentina... já formatado. */
export function DocumentoInput(props: CampoPaisProps) {
  const value = props.value ?? ''
  const [paisAtual, setPais] = usePais(value, (v) => lerDocumento(v).pais, props.paisSugerido)
  const bruto = value.trim() ? lerDocumento(value).bruto : ''
  const soDigitos = pais(paisAtual).docMascaras.length > 0 && pais(paisAtual).docMascaras.every((m) => !/[AX]/.test(m))

  return (
    <CampoPais
      {...props}
      paisAtual={paisAtual}
      curtoPais={(c) => `${pais(c).bandeira} ${c === 'ZZ' ? 'Outro' : pais(c).documento}`}
      opcaoPais={(c) => `${pais(c).bandeira} ${pais(c).nome} — ${rotuloDocumento(c).replace(/ \(.*\)$/, '')}`}
      onPais={(codigo) => {
        setPais(codigo)
        props.onChange(documentoDoCampo(codigo, bruto))
        props.onPaisChange?.(codigo)
      }}
      input={({ id, className, describedBy }) => (
        <input
          id={id}
          type="text"
          inputMode={soDigitos ? 'numeric' : 'text'}
          autoCapitalize="characters"
          autoComplete="off"
          autoFocus={props.autoFocus}
          aria-label={props.label ? undefined : props.ariaLabel}
          aria-invalid={!!props.error || !!props.invalid}
          aria-describedby={describedBy}
          placeholder={exemploDocumento(paisAtual)}
          value={value.trim() ? formatarDocumento(value) : ''}
          onChange={(e) => props.onChange(documentoDoCampo(paisAtual, e.target.value))}
          onBlur={props.onBlur}
          onKeyDown={props.onKeyDown}
          className={className}
        />
      )}
    />
  )
}
