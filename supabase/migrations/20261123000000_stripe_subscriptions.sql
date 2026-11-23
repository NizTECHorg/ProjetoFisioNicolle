-- Assinaturas Stripe por tipo de perfil (Autônomo R$ 59,90/mês | Empresa R$ 169,90/mês)
-- Usuários já cadastrados recebem subscription_status = 'legacy' e mantêm acesso integral.
-- Novos cadastros de autônomo/empresa iniciam como 'pending_payment' até concluir o checkout.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS subscription_status text NOT NULL DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS subscription_plan text,
  ADD COLUMN IF NOT EXISTS stripe_customer_id text,
  ADD COLUMN IF NOT EXISTS stripe_subscription_id text,
  ADD COLUMN IF NOT EXISTS subscription_current_period_end timestamptz;

-- Backfill do plano para usuários já cadastrados
UPDATE public.profiles
SET subscription_plan = COALESCE(account_type, 'autonomo')
WHERE subscription_plan IS NULL;

-- A partir desta migração, novos perfis iniciam aguardando pagamento
ALTER TABLE public.profiles
  ALTER COLUMN subscription_status SET DEFAULT 'pending_payment';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'profiles_subscription_status_check'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_subscription_status_check
      CHECK (
        subscription_status IN (
          'legacy',
          'active',
          'trialing',
          'pending_payment',
          'past_due',
          'canceled',
          'unpaid',
          'included'
        )
      );
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_stripe_customer_id_uidx
  ON public.profiles (stripe_customer_id)
  WHERE stripe_customer_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_stripe_subscription_id_uidx
  ON public.profiles (stripe_subscription_id)
  WHERE stripe_subscription_id IS NOT NULL;

-- Fisioterapeutas vinculados a uma clínica não pagam assinatura individual
CREATE OR REPLACE FUNCTION public.profiles_set_initial_subscription()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.account_type = 'fisioterapeuta' THEN
    NEW.subscription_status := 'included';
    NEW.subscription_plan := 'fisioterapeuta';
  ELSE
    IF NEW.subscription_plan IS NULL THEN
      NEW.subscription_plan := COALESCE(NEW.account_type, 'autonomo');
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_set_initial_subscription ON public.profiles;
CREATE TRIGGER trg_profiles_set_initial_subscription
  BEFORE INSERT ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.profiles_set_initial_subscription();

-- Impede que usuários comuns alterem campos de assinatura diretamente via cliente (apenas service_role / admin)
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
    THEN
      RAISE EXCEPTION 'Não é permitido alterar dados de assinatura diretamente.'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_protect_subscription_columns ON public.profiles;
CREATE TRIGGER trg_profiles_protect_subscription_columns
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.profiles_protect_subscription_columns();
