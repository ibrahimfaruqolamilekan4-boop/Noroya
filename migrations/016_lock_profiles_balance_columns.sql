-- ============================================================================
-- Migration 016: Block Client-Side Wallet Balance & Role Tampering on profiles
-- ============================================================================
-- Root Cause: `profiles` had UPDATE RLS policies (`auth.uid() = id`) without
-- column-level protection, allowing any authenticated user to run:
--   supabase.from('profiles').update({ wallet_balance: ..., role: 'admin' })
-- directly from the browser / REST API.
--
-- Fix: Enforce a BEFORE UPDATE trigger that rejects any modification to
-- wallet_balance, balance, available_balance, role, user_role, or is_reseller
-- unless executed by `service_role` or a privileged SECURITY DEFINER RPC.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.prevent_client_balance_tampering()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(auth.role(), '') IN ('service_role', 'supabase_admin')
     OR current_user IN ('postgres', 'supabase_admin', 'service_role') THEN
    RETURN NEW;
  END IF;

  IF NEW.wallet_balance IS DISTINCT FROM OLD.wallet_balance
     OR NEW.balance IS DISTINCT FROM OLD.balance
     OR NEW.available_balance IS DISTINCT FROM OLD.available_balance
     OR NEW.role IS DISTINCT FROM OLD.role
     OR NEW.user_role IS DISTINCT FROM OLD.user_role
     OR NEW.is_reseller IS DISTINCT FROM OLD.is_reseller THEN
    RAISE EXCEPTION 'Unauthorized: wallet balance and role cannot be modified from the client.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_client_balance_tampering ON public.profiles;
CREATE TRIGGER trg_prevent_client_balance_tampering
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_client_balance_tampering();
