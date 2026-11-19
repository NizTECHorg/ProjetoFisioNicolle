// Documento de identidade e telefone formatados pelo país escolhido.
// Sem imports com alias: roda em node --test.
//
// Como guardamos:
// - Documento brasileiro: só os 11 dígitos do CPF (igual antes). Outros países: "PT:123456789".
// - Telefone brasileiro: "(11) 98765-4321" (igual antes). Outros países: "+351 912 345 678".
import { isValidCpf, maskCpf } from './cpf.ts'

export type PaisCodigo =
  | 'BR' | 'PT' | 'US' | 'AR' | 'UY' | 'PY' | 'CL' | 'CO' | 'MX' | 'ES' | 'IT' | 'FR' | 'DE' | 'GB' | 'ZZ'

type Pais = {
  codigo: PaisCodigo
  nome: string
  bandeira: string
  /** Código de discagem sem "+". Vazio em "Outro". */
  ddi: string
  /** Nome do documento (CPF, NIF, DNI...). */
  documento: string
  /** Máscaras do documento. 0 = dígito, A = letra, X = letra ou dígito. */
  docMascaras: string[]
  /** Máscaras do número nacional (sem o código do país). */
  foneMascaras: string[]
  /** Tira o 0 inicial que as pessoas digitam no número nacional (ex.: 07911 no Reino Unido). */
  tiraZero?: boolean
}

/** Agrupa milhares com ponto: tamanhos de 6 a 10 dígitos. */
const MILHARES = ['000.000', '0.000.000', '00.000.000', '000.000.000', '0.000.000.000']

export const PAISES: readonly Pais[] = [
  { codigo: 'BR', nome: 'Brasil', bandeira: '🇧🇷', ddi: '55', documento: 'CPF', docMascaras: ['000.000.000-00'], foneMascaras: ['(00) 0000-0000', '(00) 00000-0000'] },
  { codigo: 'PT', nome: 'Portugal', bandeira: '🇵🇹', ddi: '351', documento: 'NIF', docMascaras: ['000 000 000'], foneMascaras: ['000 000 000'] },
  { codigo: 'US', nome: 'Estados Unidos', bandeira: '🇺🇸', ddi: '1', documento: 'SSN', docMascaras: ['000-00-0000'], foneMascaras: ['(000) 000-0000'] },
  { codigo: 'AR', nome: 'Argentina', bandeira: '🇦🇷', ddi: '54', documento: 'DNI', docMascaras: ['0.000.000', '00.000.000'], foneMascaras: ['00 0000-0000'], tiraZero: true },
  { codigo: 'UY', nome: 'Uruguai', bandeira: '🇺🇾', ddi: '598', documento: 'CI', docMascaras: ['000.000-0', '0.000.000-0'], foneMascaras: ['0000 0000', '00 000 000'], tiraZero: true },
  { codigo: 'PY', nome: 'Paraguai', bandeira: '🇵🇾', ddi: '595', documento: 'CI', docMascaras: ['000.000', '0.000.000'], foneMascaras: ['000 000 000'], tiraZero: true },
  { codigo: 'CL', nome: 'Chile', bandeira: '🇨🇱', ddi: '56', documento: 'RUT', docMascaras: ['0.000.000-X', '00.000.000-X'], foneMascaras: ['0 0000 0000'] },
  { codigo: 'CO', nome: 'Colômbia', bandeira: '🇨🇴', ddi: '57', documento: 'CC', docMascaras: MILHARES, foneMascaras: ['000 000 0000'] },
  { codigo: 'MX', nome: 'México', bandeira: '🇲🇽', ddi: '52', documento: 'CURP', docMascaras: ['XXXXXXXXXXXXXXXXXX'], foneMascaras: ['00 0000 0000'] },
  { codigo: 'ES', nome: 'Espanha', bandeira: '🇪🇸', ddi: '34', documento: 'DNI/NIE', docMascaras: ['X0000000-A'], foneMascaras: ['000 00 00 00'] },
  { codigo: 'IT', nome: 'Itália', bandeira: '🇮🇹', ddi: '39', documento: 'Codice fiscale', docMascaras: ['XXXXXXXXXXXXXXXX'], foneMascaras: ['000 000 000', '000 000 0000'] },
  { codigo: 'FR', nome: 'França', bandeira: '🇫🇷', ddi: '33', documento: 'NIR', docMascaras: ['0 00 00 00 000 000 00'], foneMascaras: ['0 00 00 00 00'], tiraZero: true },
  { codigo: 'DE', nome: 'Alemanha', bandeira: '🇩🇪', ddi: '49', documento: 'Steuer-ID', docMascaras: ['00 000 000 000'], foneMascaras: ['000 0000000', '000 00000000'], tiraZero: true },
  { codigo: 'GB', nome: 'Reino Unido', bandeira: '🇬🇧', ddi: '44', documento: 'NI number', docMascaras: ['AA 00 00 00 A'], foneMascaras: ['0000 000000'], tiraZero: true },
  { codigo: 'ZZ', nome: 'Outro país', bandeira: '🌐', ddi: '', documento: 'Documento', docMascaras: [], foneMascaras: [] },
]

const POR_CODIGO = new Map(PAISES.map((p) => [p.codigo, p]))

export function pais(codigo: PaisCodigo): Pais {
  return POR_CODIGO.get(codigo) ?? (POR_CODIGO.get('BR') as Pais)
}

function ehCodigo(valor: string): valor is PaisCodigo {
  return POR_CODIGO.has(valor as PaisCodigo)
}

// ---------------------------------------------------------------- máscara

function capacidade(mascara: string): number {
  return mascara.replace(/[^0AX]/g, '').length
}

function cabe(token: string, c: string): boolean {
  if (token === '0') return c >= '0' && c <= '9'
  if (token === 'A') return c >= 'A' && c <= 'Z'
  return /[0-9A-Z]/.test(c)
}

/** Escolhe a menor máscara onde o texto cabe (ou a maior) e aplica. */
function aplicar(mascaras: string[], bruto: string): { texto: string; completo: boolean } {
  if (!bruto) return { texto: '', completo: false }
  const ordenadas = [...mascaras].sort((a, b) => capacidade(a) - capacidade(b))
  const mascara = ordenadas.find((m) => capacidade(m) >= bruto.length) ?? ordenadas[ordenadas.length - 1] ?? ''
  let texto = ''
  let i = 0
  let preenchidos = 0
  for (const token of mascara) {
    if (i >= bruto.length) break
    if (token === '0' || token === 'A' || token === 'X') {
      while (i < bruto.length && !cabe(token, bruto.charAt(i))) i++
      if (i >= bruto.length) break
      texto += bruto.charAt(i++)
      preenchidos++
    } else {
      texto += token
    }
  }
  return { texto, completo: preenchidos === capacidade(mascara) }
}

// ---------------------------------------------------------------- documento

export type DocumentoLido = { pais: PaisCodigo; bruto: string }

function so(p: Pais, texto: string): string {
  const alfanumerico = p.docMascaras.some((m) => /[AX]/.test(m)) || p.codigo === 'ZZ'
  const limpo = texto.toUpperCase().replace(alfanumerico ? /[^0-9A-Z]/g : /\D/g, '')
  const max = p.docMascaras.length ? Math.max(...p.docMascaras.map(capacidade)) : 20
  return limpo.slice(0, max)
}

/** Aceita o valor guardado ("52998224725", "PT:123456789") ou o valor do campo do formulário. */
export function lerDocumento(valor: string | null | undefined): DocumentoLido {
  const texto = (valor ?? '').trim()
  const m = /^([A-Z]{2}):(.*)$/.exec(texto)
  const prefixo = m?.[1] ?? ''
  const codigo: PaisCodigo = ehCodigo(prefixo) ? prefixo : 'BR'
  return { pais: codigo, bruto: so(pais(codigo), m && ehCodigo(prefixo) ? (m[2] ?? '') : texto) }
}

/** Texto formatado do documento, sem o nome do país. */
export function formatarDocumento(valor: string | null | undefined): string {
  const { pais: codigo, bruto } = lerDocumento(valor)
  const p = pais(codigo)
  return p.docMascaras.length ? aplicar(p.docMascaras, bruto).texto : bruto
}

/** Valor do campo do formulário a partir do país escolhido e do que foi digitado. */
export function documentoDoCampo(codigo: PaisCodigo, digitado: string): string {
  const p = pais(codigo)
  const bruto = so(p, digitado)
  const texto = p.docMascaras.length ? aplicar(p.docMascaras, bruto).texto : bruto
  if (!texto) return ''
  return codigo === 'BR' ? texto : `${codigo}:${texto}`
}

/** Forma guardada no banco. Vazio vira ''. */
export function documentoParaSalvar(valor: string | null | undefined): string {
  const { pais: codigo, bruto } = lerDocumento(valor)
  if (!bruto) return ''
  return codigo === 'BR' ? bruto : `${codigo}:${bruto}`
}

/** Tamanho certo para o país (no Brasil, 11 dígitos). Não confere dígito verificador. */
export function documentoCompleto(valor: string | null | undefined): boolean {
  const { pais: codigo, bruto } = lerDocumento(valor)
  const p = pais(codigo)
  if (!p.docMascaras.length) return bruto.length >= 3
  return aplicar(p.docMascaras, bruto).completo
}

/** Completo e, no Brasil, CPF com dígitos verificadores certos. */
export function documentoValido(valor: string | null | undefined): boolean {
  const { pais: codigo, bruto } = lerDocumento(valor)
  if (codigo === 'BR') return isValidCpf(bruto)
  return documentoCompleto(valor)
}

/** "CPF" no Brasil; "NIF (Portugal)" fora. */
export function nomeDocumento(valor: string | null | undefined): string {
  const codigo = lerDocumento(valor).pais
  return rotuloDocumento(codigo)
}

export function rotuloDocumento(codigo: PaisCodigo): string {
  const p = pais(codigo)
  if (codigo === 'BR') return p.documento
  if (codigo === 'ZZ') return 'Documento'
  return `${p.documento} (${p.nome})`
}

/** Exemplo do formato para o placeholder. */
export function exemploDocumento(codigo: PaisCodigo): string {
  const p = pais(codigo)
  const mascara = [...p.docMascaras].sort((a, b) => capacidade(b) - capacidade(a))[0]
  return mascara ? mascara.replace(/[AX]/g, 'A') : 'Número do documento'
}

/** Esconde o começo: "***.***.247-25" no Brasil; "•••789" fora. */
export function documentoMascarado(valor: string | null | undefined): string {
  const { pais: codigo, bruto } = lerDocumento(valor)
  if (codigo === 'BR') return maskCpf(bruto)
  if (!bruto) return ''
  return `•••${bruto.slice(-3)}`
}

// ---------------------------------------------------------------- telefone

export type TelefoneLido = { pais: PaisCodigo; numero: string }

const COM_DDI = PAISES.filter((p) => p.ddi).sort((a, b) => b.ddi.length - a.ddi.length)

function nacional(p: Pais, digitos: string): string {
  let d = digitos
  if (p.tiraZero) d = d.replace(/^0+/, '')
  const max = p.foneMascaras.length ? Math.max(...p.foneMascaras.map(capacidade)) : 15
  return d.slice(0, max)
}

/** Aceita o que já está no cadastro: "(11) 98765-4321", "+351 912 345 678", "5511987654321". */
export function lerTelefone(valor: string | null | undefined): TelefoneLido {
  const texto = (valor ?? '').trim()
  const digitos = texto.replace(/\D/g, '')
  if (texto.startsWith('+')) {
    const achado = COM_DDI.find((p) => digitos.startsWith(p.ddi))
    if (achado) return { pais: achado.codigo, numero: nacional(achado, digitos.slice(achado.ddi.length)) }
    return { pais: 'ZZ', numero: digitos.slice(0, 15) }
  }
  if ((digitos.length === 12 || digitos.length === 13) && digitos.startsWith('55')) {
    return { pais: 'BR', numero: digitos.slice(2) }
  }
  return { pais: 'BR', numero: nacional(pais('BR'), digitos) }
}

/** Número formatado como aparece no campo (sem o código do país, que fica no seletor). */
export function formatarNumero(codigo: PaisCodigo, digitado: string): string {
  const p = pais(codigo)
  const d = digitado.replace(/\D/g, '')
  if (codigo === 'ZZ') return d ? `+${d.slice(0, 15)}` : ''
  return aplicar(p.foneMascaras, nacional(p, d)).texto
}

/** Valor salvo a partir do país e do que foi digitado. */
export function telefoneDoCampo(codigo: PaisCodigo, digitado: string): string {
  const texto = formatarNumero(codigo, digitado)
  if (!texto) return ''
  if (codigo === 'BR' || codigo === 'ZZ') return texto
  return `+${pais(codigo).ddi} ${texto}`
}

/** Formata para mostrar: "(11) 98765-4321" ou "+351 912 345 678". */
export function formatarTelefone(valor: string | null | undefined): string {
  const { pais: codigo, numero } = lerTelefone(valor)
  return telefoneDoCampo(codigo, numero)
}

/** Dígitos internacionais (ex.: "5511987654321") para algo legível. */
export function formatarDigitosInternacionais(digitos: string): string {
  return formatarTelefone(`+${digitos.replace(/\D/g, '')}`)
}

export function exemploTelefone(codigo: PaisCodigo): string {
  const p = pais(codigo)
  if (codigo === 'ZZ') return '+00 000 000 000'
  const mascara = [...p.foneMascaras].sort((a, b) => capacidade(b) - capacidade(a))[0]
  return mascara ?? ''
}
