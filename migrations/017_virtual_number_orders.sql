-- 017_virtual_number_orders.sql
-- Tracks foreign virtual number (OTP) orders purchased via BenOTP.
-- Wallet deductions and refunds MUST be executed server-side using service_role RPCs.

CREATE TABLE IF NOT EXISTS public.virtual_number_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'benotp',
  provider_server text NOT NULL,
  provider_order_id text,
  country_code text NOT NULL,
  service_code text NOT NULL,
  service_name text,
  phone_number text,
  otp_code text,
  sms_text text,
  provider_cost numeric(12, 2) NOT NULL DEFAULT 0,
  amount_charged numeric(12, 2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'received', 'cancelled', 'expired', 'failed', 'refunded')),
  refunded_at timestamptz,
  expires_at timestamptz,
  reference text UNIQUE NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_virtual_number_orders_user_id
  ON public.virtual_number_orders (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_virtual_number_orders_status
  ON public.virtual_number_orders (status);

ALTER TABLE public.virtual_number_orders ENABLE ROW LEVEL SECURITY;

-- Users can only read their own orders; all mutations happen via server-side service_role.
DROP POLICY IF EXISTS "Users can view own virtual number orders" ON public.virtual_number_orders;
CREATE POLICY "Users can view own virtual number orders"
  ON public.virtual_number_orders
  FOR SELECT
  USING (auth.uid() = user_id);
