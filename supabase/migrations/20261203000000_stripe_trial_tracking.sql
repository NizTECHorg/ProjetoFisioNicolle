-- Rastreamento de elegibilidade ao teste grátis de 7 dias (impede segundo trial na mesma conta)

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS has_used_trial boolean NOT NULL DEFAULT false;

-- Quem já teve/tem assinatura Stripe não recebe novo período grátis
UPDATE public.profiles
SET has_used_trial = true
WHERE stripe_subscription_id IS NOT NULL
   OR subscription_status IN ('active', 'trialing', 'past_due', 'canceled', 'unpaid');

-- Atualiza trigger de proteção para incluir has_used_trial
CREATE OR REPLACE FUNCTION public.profiles_protect_subscription_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
BEGIN
  IF jwt_role IN ('authenticated', 'anon') THEN
    IF NEW.subscription_status IS DISTINCT FROM OLD.subscription_status
       OR NEW.subscription_plan IS DISTINCT FROM OLD.subscription_plan
       OR NEW.stripe_customer_id IS DISTINCT FROM OLD.stripe_customer_id
       OR NEW.stripe_subscription_id IS DISTINCT FROM OLD.stripe_subscription_id
       OR NEW.subscription_current_period_end IS DISTINCT FROM OLD.subscription_current_period_end
       OR NEW.has_used_trial IS DISTINCT FROM OLD.has_used_trial
    THEN
      RAISE EXCEPTION 'Não é permitido alterar dados de assinatura diretamente.'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
