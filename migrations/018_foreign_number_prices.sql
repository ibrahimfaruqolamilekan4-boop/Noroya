-- 018_foreign_number_prices.sql
-- Stores admin-managed selling prices for foreign virtual numbers (per country + service).
-- Users read active prices; only server-side service_role (via requireAdmin endpoints) writes.

CREATE TABLE IF NOT EXISTS public.foreign_number_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_code text NOT NULL,
  country_name text NOT NULL,
  service_code text NOT NULL,
  service_name text NOT NULL,
  provider_server text NOT NULL DEFAULT 'usa_server_2',
  price numeric(12, 2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (country_code, service_code)
);

CREATE INDEX IF NOT EXISTS idx_foreign_number_prices_active
  ON public.foreign_number_prices (is_active, country_code, service_code);

ALTER TABLE public.foreign_number_prices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users can read active foreign number prices" ON public.foreign_number_prices;
CREATE POLICY "Authenticated users can read active foreign number prices"
  ON public.foreign_number_prices
  FOR SELECT
  USING (is_active = true);

-- Seed starter rows (admin can edit prices or add/disable any row from Admin Control)
INSERT INTO public.foreign_number_prices (country_code, country_name, service_code, service_name, provider_server, price, is_active)
VALUES
  ('US', 'United States (+1)', 'whatsapp', 'WhatsApp', 'usa_server_2', 1500, true),
  ('US', 'United States (+1)', 'telegram', 'Telegram', 'usa_server_2', 1200, true),
  ('US', 'United States (+1)', 'instagram', 'Instagram', 'usa_server_2', 1000, true),
  ('US', 'United States (+1)', 'google', 'Google / Gmail', 'usa_server_2', 1000, true),
  ('US', 'United States (+1)', 'discord', 'Discord', 'usa_server_2', 900, true),
  ('US', 'United States (+1)', 'tiktok', 'TikTok', 'usa_server_2', 900, true),
  ('GB', 'United Kingdom (+44)', 'whatsapp', 'WhatsApp', 'usa_server_2', 1800, true),
  ('GB', 'United Kingdom (+44)', 'telegram', 'Telegram', 'usa_server_2', 1400, true),
  ('GB', 'United Kingdom (+44)', 'instagram', 'Instagram', 'usa_server_2', 1200, true),
  ('GB', 'United Kingdom (+44)', 'google', 'Google / Gmail', 'usa_server_2', 1200, true),
  ('CA', 'Canada (+1)', 'whatsapp', 'WhatsApp', 'usa_server_2', 1500, true),
  ('CA', 'Canada (+1)', 'telegram', 'Telegram', 'usa_server_2', 1200, true)
ON CONFLICT (country_code, service_code) DO NOTHING;
