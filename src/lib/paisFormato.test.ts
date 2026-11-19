import { test } from 'node:test'
import { equal } from 'node:assert/strict'
import {
  documentoCompleto,
  documentoDoCampo,
  documentoMascarado,
  documentoParaSalvar,
  documentoValido,
  formatarDigitosInternacionais,
  formatarDocumento,
  formatarNumero,
  formatarTelefone,
  lerDocumento,
  lerTelefone,
  nomeDocumento,
  telefoneDoCampo,
} from './paisFormato.ts'
import { resolveWhatsAppDigits } from './patientContact.ts'

test('CPF brasileiro continua igual: formata no campo e salva só dígitos', () => {
  equal(documentoDoCampo('BR', '52998224725'), '529.982.247-25')
  equal(documentoDoCampo('BR', '5299'), '529.9')
  equal(documentoParaSalvar('529.982.247-25'), '52998224725')
  equal(formatarDocumento('52998224725'), '529.982.247-25')
  equal(documentoValido('52998224725'), true)
  equal(documentoValido('123.456.789-00'), false)
  equal(nomeDocumento('52998224725'), 'CPF')
  equal(documentoMascarado('52998224725'), '***.***.247-25')
})

test('documento de outro país guarda o país junto', () => {
  equal(documentoDoCampo('PT', '123456789'), 'PT:123 456 789')
  equal(documentoParaSalvar('PT:123 456 789'), 'PT:123456789')
  equal(lerDocumento('PT:123456789').pais, 'PT')
  equal(formatarDocumento('PT:123456789'), '123 456 789')
  equal(nomeDocumento('PT:123456789'), 'NIF (Portugal)')
  equal(documentoValido('PT:12345678'), false)
  equal(documentoValido('PT:123456789'), true)
})

test('máscaras com ponto e traço por país', () => {
  equal(formatarDocumento('US:123456789'), '123-45-6789')
  equal(formatarDocumento('AR:12345678'), '12.345.678')
  equal(formatarDocumento('AR:1234567'), '1.234.567')
  equal(formatarDocumento('CL:12345678K'), '12.345.678-K')
  equal(documentoDoCampo('ES', '12345678z'), 'ES:12345678-Z')
  equal(documentoDoCampo('UY', '12345678'), 'UY:1.234.567-8')
  equal(documentoCompleto('UY:1234567'), true)
  equal(documentoDoCampo('ZZ', 'ab-12'), 'ZZ:AB12')
})

test('telefone brasileiro continua sem +55', () => {
  equal(telefoneDoCampo('BR', '11987654321'), '(11) 98765-4321')
  equal(telefoneDoCampo('BR', '1134567890'), '(11) 3456-7890')
  equal(formatarNumero('BR', '119'), '(11) 9')
  equal(lerTelefone('(11) 98765-4321').pais, 'BR')
  equal(lerTelefone('5511987654321').numero, '11987654321')
})

test('telefone de outro país sai com +código e máscara', () => {
  equal(telefoneDoCampo('PT', '912345678'), '+351 912 345 678')
  equal(telefoneDoCampo('US', '2025550123'), '+1 (202) 555-0123')
  equal(telefoneDoCampo('GB', '07911123456'), '+44 7911 123456')
  equal(telefoneDoCampo('AR', '1123456789'), '+54 11 2345-6789')
  equal(lerTelefone('+351 912 345 678').pais, 'PT')
  equal(lerTelefone('+351 912 345 678').numero, '912345678')
  equal(telefoneDoCampo('ZZ', '+999 1234'), '+9991234')
  equal(formatarTelefone('+351912345678'), '+351 912 345 678')
  equal(formatarDigitosInternacionais('5511987654321'), '(11) 98765-4321')
  equal(formatarDigitosInternacionais('351912345678'), '+351 912 345 678')
})

test('WhatsApp aceita número estrangeiro salvo com +', () => {
  const pt = resolveWhatsAppDigits('+351 912 345 678')
  equal(pt.ok && pt.digits, '351912345678')
  const br = resolveWhatsAppDigits('(11) 98765-4321')
  equal(br.ok && br.digits, '5511987654321')
  const brMais = resolveWhatsAppDigits('+55 11 98765-4321')
  equal(brMais.ok && brMais.digits, '5511987654321')
  equal(resolveWhatsAppDigits('+351 9').ok, false)
})
