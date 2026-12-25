-- =============================================================================
-- NORODATA / NOROYA — SUPABASE SECURITY, AUTH LOCKDOWN & ATTACKER CLEANUP SQL
-- Run this ENTIRE script once in Supabase Dashboard -> SQL Editor -> New Query
-- It is idempotent (safe to re-run).
-- =============================================================================

BEGIN;

-- 1. Ensure banned_emails exists with canonical Gmail tracking
CREATE TABLE IF NOT EXISTS public.banned_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  canonical_email text,
  reason text DEFAULT 'Permanent security ban',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.banned_emails
  ADD COLUMN IF NOT EXISTS canonical_email text,
  ADD COLUMN IF NOT EXISTS reason text DEFAULT 'Permanent security ban';

CREATE OR REPLACE FUNCTION public.canonicalize_gmail(raw_email text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  clean text := lower(btrim(coalesce(raw_email, '')));
  local_part text;
  domain_part text;
BEGIN
  IF position('@' IN clean) = 0 THEN
    RETURN clean;
  END IF;
  local_part := split_part(clean, '@', 1);
  domain_part := split_part(clean, '@', 2);
  IF domain_part = 'googlemail.com' THEN
    domain_part := 'gmail.com';
  END IF;
  -- Strip +alias tag
  IF position('+' IN local_part) > 0 THEN
    local_part := split_part(local_part, '+', 1);
  END IF;
  -- Strip dots for Gmail canonical matching
  IF domain_part = 'gmail.com' THEN
    local_part := replace(local_part, '.', '');
  END IF;
  RETURN local_part || '@' || domain_part;
END;
$$;

-- Backfill canonical_email on existing bans
UPDATE public.banned_emails
SET canonical_email = public.canonicalize_gmail(email)
WHERE canonical_email IS NULL;

-- Permanently blacklist the attacker email and its base/canonical Gmail
INSERT INTO public.banned_emails (email, canonical_email, reason)
VALUES
  ('chinedu.okafor.ng+1798165363@gmail.com', public.canonicalize_gmail('chinedu.okafor.ng+1798165363@gmail.com'), 'Unauthorized backend manipulation / Gmail alias abuse'),
  ('chinedu.okafor.ng@gmail.com', public.canonicalize_gmail('chinedu.okafor.ng@gmail.com'), 'Base Gmail of banned attacker alias'),
  ('chineduokaforng@gmail.com', public.canonicalize_gmail('chineduokaforng@gmail.com'), 'Canonical Gmail of banned attacker alias')
ON CONFLICT (email) DO UPDATE
SET canonical_email = EXCLUDED.canonical_email,
    reason = EXCLUDED.reason;

-- Keep banned_emails readable/writable only by service_role
ALTER TABLE public.banned_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.banned_emails FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.banned_emails TO service_role;

-- 2. Fix ALL foreign keys in public schema referencing auth.users(id), public.profiles(id), or public.wallets(id)
--    so deleting ANY user from Supabase Authentication Dashboard works cleanly.
--    - Immutable ledger tables (transactions, wallet_transactions, admin_wallet_adjustments, audit_logs):
--      drop the FK constraint so audit proof and prevent_transaction_tampering() stay 100% intact.
--    - All other tables (including wallets, orders, notifications, etc.):
--      convert to ON DELETE CASCADE (or ON DELETE SET NULL for nullable audit columns).
DO $$
DECLARE
  r record;
  action_clause text;
BEGIN
  FOR r IN
    SELECT
      con.oid,
      con.conname,
      cls.relname AS table_name,
      att.attname AS column_name,
      att.attnotnull AS is_not_null,
      fnsp.nspname AS target_schema,
      fcls.relname AS target_table,
      fatt.attname AS target_column
    FROM pg_constraint con
    JOIN pg_class cls ON cls.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = cls.relnamespace
    JOIN pg_class fcls ON fcls.oid = con.confrelid
    JOIN pg_namespace fnsp ON fnsp.oid = fcls.relnamespace
    JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS ck(attnum, ord) ON true
    JOIN pg_attribute att ON att.attrelid = cls.oid AND att.attnum = ck.attnum
    JOIN LATERAL unnest(con.confkey) WITH ORDINALITY AS fck(attnum, ord) ON fck.ord = ck.ord
    JOIN pg_attribute fatt ON fatt.attrelid = fcls.oid AND fatt.attnum = fck.attnum
    WHERE con.contype = 'f'
      AND nsp.nspname = 'public'
      AND (
        (fnsp.nspname = 'auth' AND fcls.relname = 'users')
        OR (fnsp.nspname = 'public' AND fcls.relname IN ('profiles', 'wallets'))
      )
      AND array_length(con.conkey, 1) = 1
  LOOP
    IF r.table_name IN ('transactions', 'wallet_transactions', 'admin_wallet_adjustments', 'audit_logs', 'ledger_entries') THEN
      BEGIN
        EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', r.table_name, r.conname);
        RAISE NOTICE 'Dropped blocking FK %.% (%) -> %.%', r.table_name, r.conname, r.column_name, r.target_schema, r.target_table;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Skipped dropping FK %.% (%): %', r.table_name, r.conname, r.column_name, SQLERRM;
      END;
      CONTINUE;
    END IF;

    IF r.is_not_null THEN
      action_clause := 'ON DELETE CASCADE';
    ELSIF r.column_name IN ('admin_id', 'approved_by', 'created_by', 'updated_by', 'referred_by') THEN
      action_clause := 'ON DELETE SET NULL';
    ELSE
      action_clause := 'ON DELETE CASCADE';
    END IF;

    BEGIN
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', r.table_name, r.conname);
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES %I.%I(%I) %s',
        r.table_name,
        r.conname,
        r.column_name,
        r.target_schema,
        r.target_table,
        r.target_column,
        action_clause
      );
      RAISE NOTICE 'Updated FK %.% (%) -> %.%(%) %', r.table_name, r.conname, r.column_name, r.target_schema, r.target_table, r.target_column, action_clause;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Skipped FK %.% (%): %', r.table_name, r.conname, r.column_name, SQLERRM;
    END;
  END LOOP;
END $$;

-- 3. Delete attacker account chinedu.okafor.ng+1798165363@gmail.com
--    (keeps historical rows in transactions/admin_wallet_adjustments untouched)
DO $$
DECLARE
  target_uid uuid;
  tbl record;
BEGIN
  FOR target_uid IN
    SELECT id FROM auth.users
    WHERE lower(email) = 'chinedu.okafor.ng+1798165363@gmail.com'
       OR public.canonicalize_gmail(email) = public.canonicalize_gmail('chinedu.okafor.ng+1798165363@gmail.com')
  LOOP
    FOR tbl IN
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name IN (
          'wallets', 'orders', 'notifications', 'referrals', 'support_tickets',
          'esim_inquiries', 'marketplace_orders', 'virtual_accounts', 'users', 'profiles'
        )
        AND column_name IN ('user_id', 'id')
    LOOP
      BEGIN
        EXECUTE format('DELETE FROM public.%I WHERE %I::text = $1::text', tbl.table_name, tbl.column_name)
        USING target_uid;
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END LOOP;

    BEGIN DELETE FROM auth.sessions WHERE user_id = target_uid; EXCEPTION WHEN OTHERS THEN NULL; END;
    BEGIN DELETE FROM auth.refresh_tokens WHERE user_id::text = target_uid::text; EXCEPTION WHEN OTHERS THEN NULL; END;
    BEGIN DELETE FROM auth.identities WHERE user_id = target_uid; EXCEPTION WHEN OTHERS THEN NULL; END;
    DELETE FROM auth.users WHERE id = target_uid;
    RAISE NOTICE 'Deleted attacker auth.users id=%', target_uid;
  END LOOP;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'profiles') THEN
    DELETE FROM public.profiles
    WHERE lower(coalesce(email, '')) = 'chinedu.okafor.ng+1798165363@gmail.com'
       OR public.canonicalize_gmail(email) = public.canonicalize_gmail('chinedu.okafor.ng+1798165363@gmail.com');
  END IF;
END $$;

-- 4. Enforce STRICT Gmail-only (no non-Gmail, no '+' aliases, no banned canonical Gmail)
--    directly inside Supabase Auth BEFORE INSERT on auth.users!
CREATE OR REPLACE FUNCTION public.enforce_strict_gmail_and_ban_check()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  clean_email text := lower(btrim(coalesce(NEW.email, '')));
  local_part text;
  canon text;
BEGIN
  -- 1. Reject missing or non-@gmail.com emails
  IF clean_email = '' OR clean_email NOT LIKE '%@gmail.com' THEN
    RAISE EXCEPTION 'Only standard @gmail.com email addresses are allowed.'
      USING ERRCODE = '22023';
  END IF;

  -- 2. Reject Gmail '+' aliases (e.g. name+123@gmail.com)
  IF position('+' IN clean_email) > 0 THEN
    RAISE EXCEPTION 'Gmail plus aliases (e.g. name+123@gmail.com) are permanently blocked.'
      USING ERRCODE = '22023';
  END IF;

  -- 3. Strict local-part check (only letters, numbers, single dots)
  local_part := split_part(clean_email, '@', 1);
  IF local_part !~ '^[a-z0-9.]+$'
     OR left(local_part, 1) = '.'
     OR right(local_part, 1) = '.'
     OR position('..' IN local_part) > 0 THEN
    RAISE EXCEPTION 'Invalid Gmail address format.'
      USING ERRCODE = '22023';
  END IF;

  canon := public.canonicalize_gmail(clean_email);

  -- 4. Block permanently banned exact or canonical Gmail addresses
  IF EXISTS (
    SELECT 1 FROM public.banned_emails b
    WHERE lower(btrim(b.email)) = clean_email
       OR coalesce(b.canonical_email, public.canonicalize_gmail(b.email)) = canon
  ) THEN
    RAISE EXCEPTION 'This Gmail account is permanently banned.'
      USING ERRCODE = '42501';
  END IF;

  -- 5. Block duplicate canonical Gmail accounts (dot-trick prevention)
  IF EXISTS (
    SELECT 1 FROM auth.users u
    WHERE public.canonicalize_gmail(u.email) = canon
  ) THEN
    RAISE EXCEPTION 'An account with this Gmail address already exists.'
      USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_strict_gmail_on_signup ON auth.users;
CREATE TRIGGER trg_enforce_strict_gmail_on_signup
  BEFORE INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_strict_gmail_and_ban_check();

-- 5. Lock down wallet balances & roles on public.profiles so clients can NEVER
--    mint funds or grant themselves admin privileges from browser/API calls.
CREATE OR REPLACE FUNCTION public.guard_profile_sensitive_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
BEGIN
  -- Allow server-side service_role and internal SQL/postgres triggers
  IF jwt_role = 'service_role' OR current_user IN ('postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Force zero starting balance and lowest privilege on any client-initiated profile insert
    NEW.wallet_balance := 0;
    BEGIN NEW.balance := 0; EXCEPTION WHEN undefined_column THEN NULL; END;
    BEGIN NEW.available_balance := 0; EXCEPTION WHEN undefined_column THEN NULL; END;
    BEGIN NEW.role := 'user'; EXCEPTION WHEN undefined_column THEN NULL; END;
    BEGIN NEW.user_role := 'user'; EXCEPTION WHEN undefined_column THEN NULL; END;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Silently prevent any client-side tampering with money or role columns
    NEW.wallet_balance := OLD.wallet_balance;
    BEGIN NEW.balance := OLD.balance; EXCEPTION WHEN undefined_column THEN NULL; END;
    BEGIN NEW.available_balance := OLD.available_balance; EXCEPTION WHEN undefined_column THEN NULL; END;
    BEGIN NEW.role := OLD.role; EXCEPTION WHEN undefined_column THEN NULL; END;
    BEGIN NEW.user_role := OLD.user_role; EXCEPTION WHEN undefined_column THEN NULL; END;
    BEGIN NEW.reseller_expires_at := OLD.reseller_expires_at; EXCEPTION WHEN undefined_column THEN NULL; END;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'profiles') THEN
    DROP TRIGGER IF EXISTS trg_guard_profile_sensitive_fields ON public.profiles;
    CREATE TRIGGER trg_guard_profile_sensitive_fields
      BEFORE INSERT OR UPDATE ON public.profiles
      FOR EACH ROW
      EXECUTE FUNCTION public.guard_profile_sensitive_fields();
  END IF;
END $$;

-- 6. Revoke direct browser/user access to ALL wallet-mutating RPC functions!
--    ONLY backend server calls using SUPABASE_SERVICE_ROLE_KEY may execute them.
DO $$
DECLARE
  fn record;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'increment_balance',
        'deduct_balance',
        'deduct_wallet_and_record',
        'process_payment_webhook',
        'process_webhook_credit_by_user',
        'admin_adjust_balance',
        'transfer_wallet_balance'
      )
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn.sig);
    RAISE NOTICE 'Locked down RPC: %', fn.sig;
  END LOOP;
END $$;

-- 7. Ensure services_config has all columns required by Pricing Manager -> Buy Data sync
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'services_config') THEN
    ALTER TABLE public.services_config
      ADD COLUMN IF NOT EXISTS provider text DEFAULT 'mozosubz',
      ADD COLUMN IF NOT EXISTS mozosubz_service text,
      ADD COLUMN IF NOT EXISTS mozosubz_plan_id text,
      ADD COLUMN IF NOT EXISTS bigisub_identifier_id text,
      ADD COLUMN IF NOT EXISTS bigisub_plan_id text,
      ADD COLUMN IF NOT EXISTS item_name text,
      ADD COLUMN IF NOT EXISTS plan_name text,
      ADD COLUMN IF NOT EXISTS name text,
      ADD COLUMN IF NOT EXISTS network text,
      ADD COLUMN IF NOT EXISTS network_type text,
      ADD COLUMN IF NOT EXISTS provider_or_network text,
      ADD COLUMN IF NOT EXISTS service_type text DEFAULT 'data',
      ADD COLUMN IF NOT EXISTS plan_category text,
      ADD COLUMN IF NOT EXISTS selling_price numeric(12,2) DEFAULT 0,
      ADD COLUMN IF NOT EXISTS retail_price numeric(12,2) DEFAULT 0,
      ADD COLUMN IF NOT EXISTS cost_price numeric(12,2) DEFAULT 0,
      ADD COLUMN IF NOT EXISTS validity_days text DEFAULT '30 Days',
      ADD COLUMN IF NOT EXISTS is_active boolean DEFAULT true,
      ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();
  END IF;
END $$;

COMMIT;

-- =============================================================================
-- OPTIONAL: Review any other existing non-Gmail or '+' alias accounts:
-- SELECT id, email, created_at, email_confirmed_at
-- FROM auth.users
-- WHERE lower(email) NOT LIKE '%@gmail.com'
--    OR email LIKE '%+%'
-- ORDER BY created_at DESC;
-- =============================================================================
