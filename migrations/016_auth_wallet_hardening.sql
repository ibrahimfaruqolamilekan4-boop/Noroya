-- Final authentication and wallet hardening for project sdbfuuxdquzvtcwryimh.
-- Standard @gmail.com accounts only; email confirmation is required by Supabase Auth.
-- Verified payment credits remain service-role only. Manual credits are admin-only.

BEGIN;

-- Keep the permanent security denylist canonical and writable only by the backend.
ALTER TABLE public.banned_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.banned_emails FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.banned_emails TO service_role;

-- Enforce strict Gmail on every Auth INSERT, blocking +, non-Gmail providers,
-- permanently banned canonical identities, and canonical Gmail reuse.
CREATE OR REPLACE FUNCTION public.canonicalize_gmail(raw_email text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN position('@' in lower(btrim(coalesce(raw_email,'')))) = 0
      THEN lower(btrim(coalesce(raw_email,'')))
    ELSE
      regexp_replace(
        split_part(lower(btrim(coalesce(raw_email,''))), '@', 1),
        '\+.*$', ''
      ) || '@' ||
      CASE
        WHEN split_part(lower(btrim(coalesce(raw_email,''))), '@', 2) = 'googlemail.com'
          THEN 'gmail.com'
        ELSE split_part(lower(btrim(coalesce(raw_email,''))), '@', 2)
      END
  END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_strict_gmail_and_ban_check()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  clean_email text := lower(btrim(coalesce(NEW.email, '')));
  local_part text;
  canon text;
BEGIN
  IF clean_email = '' OR clean_email NOT LIKE '%@gmail.com' THEN
    RAISE EXCEPTION 'Only standard @gmail.com email addresses are allowed.' USING ERRCODE = '22023';
  END IF;

  local_part := split_part(clean_email, '@', 1);
  IF position('+' in local_part) > 0 THEN
    RAISE EXCEPTION 'Gmail plus aliases are permanently blocked.' USING ERRCODE = '22023';
  END IF;

  IF local_part !~ '^[a-z0-9.]+$'
     OR left(local_part, 1) = '.'
     OR right(local_part, 1) = '.'
     OR position('..' in local_part) > 0 THEN
    RAISE EXCEPTION 'Invalid Gmail address format.' USING ERRCODE = '22023';
  END IF;

  canon := public.canonicalize_gmail(clean_email);
  IF EXISTS (
    SELECT 1 FROM public.banned_emails b
    WHERE lower(btrim(b.email)) = clean_email
       OR coalesce(b.canonical_email, public.canonicalize_gmail(b.email)) = canon
  ) THEN
    RAISE EXCEPTION 'This Gmail account is permanently banned.' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1 FROM auth.users u
    WHERE public.canonicalize_gmail(u.email) = canon
  ) THEN
    RAISE EXCEPTION 'An account with this canonical Gmail address already exists.' USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_strict_gmail_on_signup ON auth.users;
CREATE TRIGGER trg_enforce_strict_gmail_on_signup
BEFORE INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.enforce_strict_gmail_and_ban_check();

-- Client writes cannot change balances or roles. Service-role functions and
-- trusted server code remain the only balance mutation paths.
CREATE OR REPLACE FUNCTION public.guard_profile_sensitive_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
BEGIN
  IF jwt_role = 'service_role'
     OR current_user IN ('postgres', 'supabase_admin')
     OR coalesce(current_setting('app.bypass_balance_guard', true), '') = 'true' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.wallet_balance := 0;
    BEGIN NEW.balance := 0; EXCEPTION WHEN undefined_column THEN NULL; END;
    BEGIN NEW.available_balance := 0; EXCEPTION WHEN undefined_column THEN NULL; END;
    NEW.role := 'user';
    BEGIN NEW.user_role := 'user'; EXCEPTION WHEN undefined_column THEN NULL; END;
    RETURN NEW;
  END IF;

  NEW.wallet_balance := OLD.wallet_balance;
  BEGIN NEW.balance := OLD.balance; EXCEPTION WHEN undefined_column THEN NULL; END;
  BEGIN NEW.available_balance := OLD.available_balance; EXCEPTION WHEN undefined_column THEN NULL; END;
  NEW.role := OLD.role;
  BEGIN NEW.user_role := OLD.user_role; EXCEPTION WHEN undefined_column THEN NULL; END;
  BEGIN NEW.reseller_expires_at := OLD.reseller_expires_at; EXCEPTION WHEN undefined_column THEN NULL; END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_profile_sensitive_fields ON public.profiles;
CREATE TRIGGER trg_guard_profile_sensitive_fields
BEFORE INSERT OR UPDATE ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.guard_profile_sensitive_fields();

-- Revoke browser execution from every wallet/payment mutation function.
DO $$
DECLARE fn record;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'increment_balance', 'deduct_balance', 'deduct_wallet_and_record',
        'process_payment_webhook', 'process_webhook_credit_by_user',
        'credit_virtual_account_deposit', 'resolve_unmatched_payment',
        'admin_adjust_balance', 'transfer_wallet_balance'
      )
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn.sig);
  END LOOP;
END $$;

-- Permanently blocked identities.
INSERT INTO public.banned_emails(email, canonical_email, reason)
VALUES
 ('chinedu.okafor.ng+1798165363@gmail.com', 'chineduokaforng@gmail.com', 'Permanent ban: Gmail alias abuse and unauthorized backend manipulation'),
 ('juliet.john@moniepoint.com', 'juliet.john@moniepoint.com', 'Permanent ban: non-Gmail account policy violation')
ON CONFLICT (email) DO UPDATE
SET canonical_email = EXCLUDED.canonical_email, reason = EXCLUDED.reason;

COMMIT;
