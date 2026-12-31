-- =============================================================================
-- Migration 019: Incident Response & Security Hardening (sdbfuuxdquzvtcwryimh)
-- Targets: Gmail dot/alias bypass, banned phone reuse (2348034517200),
--          RPC execute grants (supabase_complete_fix.sql), negative amount guard
-- Run this ENTIRE script in Supabase Dashboard -> SQL Editor -> New Query.
-- =============================================================================

BEGIN;

-- 1. Fix canonicalize_gmail() to ALSO strip dots ('.') in Gmail local part!
--    Previously migrations/016 stripped '+alias' but FORGOT dots, which let
--    chinedu.okafor.ng@gmail.com or c.h.i.n.e.d.u.okafor.ng@gmail.com bypass
--    the canonical ban stored as chineduokaforng@gmail.com.
CREATE OR REPLACE FUNCTION public.canonicalize_gmail(raw_email text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN position('@' in lower(btrim(coalesce(raw_email, '')))) = 0
      THEN lower(btrim(coalesce(raw_email, '')))
    ELSE
      CASE
        WHEN (CASE WHEN split_part(lower(btrim(coalesce(raw_email, ''))), '@', 2) = 'googlemail.com'
                   THEN 'gmail.com'
                   ELSE split_part(lower(btrim(coalesce(raw_email, ''))), '@', 2) END) = 'gmail.com'
          THEN replace(regexp_replace(split_part(lower(btrim(coalesce(raw_email, ''))), '@', 1), '\+.*$', ''), '.', '')
        ELSE regexp_replace(split_part(lower(btrim(coalesce(raw_email, ''))), '@', 1), '\+.*$', '')
      END
      || '@' ||
      CASE
        WHEN split_part(lower(btrim(coalesce(raw_email, ''))), '@', 2) = 'googlemail.com'
          THEN 'gmail.com'
        ELSE split_part(lower(btrim(coalesce(raw_email, ''))), '@', 2)
      END
  END;
$$;

-- 2. Ensure attacker email (base, alias, and dot-stripped canonical) is banned
CREATE TABLE IF NOT EXISTS public.banned_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  canonical_email text,
  reason text DEFAULT 'Permanent security ban',
  created_at timestamptz NOT NULL DEFAULT now()
);

UPDATE public.banned_emails
SET canonical_email = public.canonicalize_gmail(email);

INSERT INTO public.banned_emails (email, canonical_email, reason)
VALUES
  ('chinedu.okafor.ng@gmail.com', 'chineduokaforng@gmail.com', 'Incident ban: unauthorized balance manipulation & fraud'),
  ('chinedu.okafor.ng+1798165363@gmail.com', 'chineduokaforng@gmail.com', 'Incident ban: Gmail alias abuse & fraud'),
  ('chineduokaforng@gmail.com', 'chineduokaforng@gmail.com', 'Incident ban: canonical Gmail identity')
ON CONFLICT (email) DO UPDATE
SET canonical_email = EXCLUDED.canonical_email,
    reason = EXCLUDED.reason;

ALTER TABLE public.banned_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.banned_emails FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.banned_emails TO service_role;

-- 3. Create banned_phones table & permanently ban 2348034517200
CREATE TABLE IF NOT EXISTS public.banned_phones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_number text NOT NULL UNIQUE,
  reason text DEFAULT 'Permanent security ban',
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.banned_phones (phone_number, reason)
VALUES
  ('2348034517200', 'Incident ban: linked to chinedu.okafor.ng@gmail.com fraud'),
  ('08034517200', 'Incident ban: local format of 2348034517200'),
  ('+2348034517200', 'Incident ban: E.164 format of 2348034517200')
ON CONFLICT (phone_number) DO UPDATE
SET reason = EXCLUDED.reason;

ALTER TABLE public.banned_phones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.banned_phones FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.banned_phones TO service_role;

-- 4. Block banned phone numbers from being saved onto public.profiles
CREATE OR REPLACE FUNCTION public.block_banned_phone_on_profiles()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  digits text := regexp_replace(coalesce(NEW.phone_number, ''), '[^0-9]', '', 'g');
  local_fmt text;
  e164_fmt text;
BEGIN
  IF digits = '' THEN
    RETURN NEW;
  END IF;

  IF digits LIKE '0%' AND length(digits) = 11 THEN
    e164_fmt := '234' || substr(digits, 2);
    local_fmt := digits;
  ELSIF digits LIKE '234%' AND length(digits) = 13 THEN
    e164_fmt := digits;
    local_fmt := '0' || substr(digits, 4);
  ELSE
    e164_fmt := digits;
    local_fmt := digits;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.banned_phones bp
    WHERE regexp_replace(bp.phone_number, '[^0-9]', '', 'g') IN (digits, e164_fmt, local_fmt)
  ) THEN
    RAISE EXCEPTION 'This phone number is permanently banned.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'profiles') THEN
    DROP TRIGGER IF EXISTS trg_block_banned_phone_on_profiles ON public.profiles;
    CREATE TRIGGER trg_block_banned_phone_on_profiles
      BEFORE INSERT OR UPDATE OF phone_number ON public.profiles
      FOR EACH ROW EXECUTE FUNCTION public.block_banned_phone_on_profiles();
  END IF;
END $$;

-- 5. Re-lock deduct_balance & increment_balance (closes supabase_complete_fix.sql grant leak
--    AND prevents negative amount minting)
CREATE OR REPLACE FUNCTION public.deduct_balance(user_uuid UUID, amount NUMERIC)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_current_balance NUMERIC;
BEGIN
    IF COALESCE(auth.role(), '') <> 'service_role'
       AND current_user NOT IN ('postgres', 'supabase_admin') THEN
        RAISE EXCEPTION 'Unauthorized: deduct_balance is restricted to service_role only.';
    END IF;

    IF amount IS NULL OR amount <= 0 THEN
        RETURN FALSE;
    END IF;

    SELECT COALESCE(wallet_balance, balance, 0) INTO v_current_balance
    FROM public.profiles
    WHERE id = user_uuid
    FOR UPDATE;

    IF v_current_balance IS NULL THEN
        RETURN FALSE;
    END IF;

    IF v_current_balance >= amount THEN
        UPDATE public.profiles SET
            wallet_balance = GREATEST(COALESCE(wallet_balance, 0) - amount, 0),
            balance = GREATEST(COALESCE(balance, 0) - amount, 0),
            available_balance = GREATEST(COALESCE(available_balance, 0) - amount, 0),
            updated_at = timezone('utc'::text, now())
        WHERE id = user_uuid;
        RETURN TRUE;
    ELSE
        RETURN FALSE;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.increment_balance(user_uuid UUID, amount NUMERIC)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
    IF COALESCE(auth.role(), '') <> 'service_role'
       AND current_user NOT IN ('postgres', 'supabase_admin') THEN
        RAISE EXCEPTION 'Unauthorized: increment_balance is restricted to service_role only.';
    END IF;

    IF amount IS NULL OR amount <= 0 THEN
        RETURN FALSE;
    END IF;

    UPDATE public.profiles SET
        wallet_balance = COALESCE(wallet_balance, 0) + amount,
        balance = COALESCE(balance, 0) + amount,
        available_balance = COALESCE(available_balance, 0) + amount,
        updated_at = timezone('utc'::text, now())
    WHERE id = user_uuid;

    RETURN TRUE;
END;
$$;

DO $$
DECLARE fn record;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'increment_balance', 'deduct_balance', 'deduct_wallet_and_record',
        'process_payment_webhook', 'process_webhook_credit_by_user',
        'credit_virtual_account_deposit', 'resolve_unmatched_payment',
        'admin_adjust_balance', 'transfer_wallet_balance', 'execute_wallet_transfer_v2'
      )
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn.sig);
  END LOOP;
END $$;

-- 6. Zero out & mark banned any existing profile matching the attacker email or phone
UPDATE public.profiles
SET role = 'banned',
    wallet_balance = 0,
    balance = 0,
    available_balance = 0,
    updated_at = now()
WHERE public.canonicalize_gmail(coalesce(email, '')) = 'chineduokaforng@gmail.com'
   OR regexp_replace(coalesce(phone_number, ''), '[^0-9]', '', 'g') IN ('2348034517200', '08034517200');

COMMIT;

-- =============================================================================
-- FORENSIC QUERIES (run separately in SQL Editor to see HOW the funds appeared):
-- =============================================================================
-- A) Find ALL accounts linked to attacker email or phone:
-- SELECT id, email, phone_number, role, wallet_balance, balance, created_at
-- FROM public.profiles
-- WHERE public.canonicalize_gmail(coalesce(email, '')) = 'chineduokaforng@gmail.com'
--    OR regexp_replace(coalesce(phone_number, ''), '[^0-9]', '', 'g') IN ('2348034517200', '08034517200');
--
-- B) Check ALL transactions (look for funding/refunds without matching real deposits):
-- SELECT id, user_id, user_email, type, amount, status, gateway, reference, description, created_at
-- FROM public.transactions
-- WHERE lower(coalesce(user_email, '')) LIKE '%chinedu%'
--    OR user_id::text IN (
--      SELECT id::text FROM public.profiles
--      WHERE regexp_replace(coalesce(phone_number, ''), '[^0-9]', '', 'g') IN ('2348034517200', '08034517200')
--    )
-- ORDER BY created_at DESC;
--
-- C) Check if ANY dangerous balance RPC is still executable by anon/authenticated:
-- SELECT routine_name, grantee, privilege_type
-- FROM information_schema.role_routine_grants
-- WHERE routine_schema = 'public'
--   AND routine_name IN ('increment_balance', 'deduct_balance', 'process_payment_webhook', 'admin_adjust_balance')
--   AND grantee IN ('PUBLIC', 'anon', 'authenticated');
--
-- D) Check all non-Gmail or '+' alias users currently in auth.users:
-- SELECT id, email, created_at, email_confirmed_at, banned_until
-- FROM auth.users
-- WHERE lower(email) NOT LIKE '%@gmail.com' OR email LIKE '%+%'
-- ORDER BY created_at DESC;
