import { test } from 'node:test'
import { equal } from 'node:assert/strict'
import {
  getPlanForAccountType,
  hasActiveSubscriptionAccess,
  requiresSubscriptionCheckout,
  SUBSCRIPTION_PLANS,
} from './subscriptionPlans.ts'

test('valores dos planos: autonomo R$ 59,90 e empresa R$ 169,90', () => {
  equal(SUBSCRIPTION_PLANS.autonomo.amountCents, 5990)
  equal(SUBSCRIPTION_PLANS.autonomo.priceFormatted, 'R$ 59,90')
  equal(SUBSCRIPTION_PLANS.empresa.amountCents, 16990)
  equal(SUBSCRIPTION_PLANS.empresa.priceFormatted, 'R$ 169,90')
  equal(getPlanForAccountType('fisioterapeuta'), null)
})

test('usuários já cadastrados (legacy) mantêm acesso liberado', () => {
  equal(hasActiveSubscriptionAccess('autonomo', 'legacy'), true)
  equal(hasActiveSubscriptionAccess('empresa', 'legacy'), true)
  equal(requiresSubscriptionCheckout('autonomo', 'legacy'), false)
  equal(requiresSubscriptionCheckout('empresa', 'legacy'), false)
})

test('novos cadastros de autônomo e empresa exigem checkout até pagamento', () => {
  equal(hasActiveSubscriptionAccess('autonomo', 'pending_payment'), false)
  equal(hasActiveSubscriptionAccess('empresa', 'pending_payment'), false)
  equal(requiresSubscriptionCheckout('autonomo', 'pending_payment'), true)
  equal(requiresSubscriptionCheckout('empresa', 'pending_payment'), true)
})

test('assinatura ativa ou trialing libera acesso', () => {
  equal(hasActiveSubscriptionAccess('autonomo', 'active'), true)
  equal(hasActiveSubscriptionAccess('empresa', 'trialing'), true)
  equal(requiresSubscriptionCheckout('autonomo', 'active'), false)
  equal(requiresSubscriptionCheckout('empresa', 'trialing'), false)
})

test('fisioterapeuta vinculado à clínica não paga assinatura individual', () => {
  equal(hasActiveSubscriptionAccess('fisioterapeuta', 'pending_payment'), true)
  equal(hasActiveSubscriptionAccess('fisioterapeuta', 'included'), true)
  equal(requiresSubscriptionCheckout('fisioterapeuta', 'pending_payment'), false)
})
