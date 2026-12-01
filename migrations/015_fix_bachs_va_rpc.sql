-- ============================================================================
-- Migration 015: Fix credit_virtual_account_deposit service_role guard
-- ============================================================================
-- PostgREST sets `request.jwt.claims` to JSON even for `service_role` calls,
-- which caused the previous guard `request.jwt.claims NOT IN ('', '{}', NULL)`
-- to reject legitimate service_role webhook credits.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.credit_virtual_account_deposit(
    p_reference             TEXT,
    p_event_id              TEXT,
    p_user_id               UUID,
    p_amount                NUMERIC,
    p_account_number        TEXT DEFAULT NULL,
    p_sender_name           TEXT DEFAULT NULL,
    p_sender_bank           TEXT DEFAULT NULL,
    p_sender_account_number TEXT DEFAULT NULL,
    p_narration             TEXT DEFAULT NULL,
    p_raw_payload           JSONB DEFAULT '{}'::jsonb
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_claimed    TEXT;
    v_user_email TEXT;
    v_tx_id      UUID;
    v_va_id      UUID;
    v_desc       TEXT;
    v_role       TEXT;
BEGIN
    v_role := COALESCE(auth.role(), current_setting('role', true), '');
    IF v_role NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
        RAISE EXCEPTION 'credit_virtual_account_deposit is service-role only.';
    END IF;

    IF p_reference IS NULL OR trim(p_reference) = '' THEN
        RETURN jsonb_build_object('status', 'error', 'message', 'Payment reference is required.');
    END IF;

    IF p_user_id IS NULL THEN
        RETURN jsonb_build_object('status', 'error', 'message', 'Target user_id is required.');
    END IF;

    IF p_amount IS NULL OR p_amount <= 0 THEN
        RETURN jsonb_build_object('status', 'error', 'message', 'Amount must be greater than zero.');
    END IF;

    SELECT email INTO v_user_email
    FROM public.profiles
    WHERE id = p_user_id
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('status', 'error', 'message', 'User profile not found for id ' || p_user_id::text);
    END IF;

    INSERT INTO public.processed_payments(reference, email, amount, gateway)
    VALUES (trim(p_reference), lower(COALESCE(v_user_email, '')), p_amount, 'bachs_va')
    ON CONFLICT (reference) DO NOTHING
    RETURNING reference INTO v_claimed;

    IF v_claimed IS NULL THEN
        RETURN jsonb_build_object('status', 'already_processed', 'reference', p_reference);
    END IF;

    INSERT INTO public.virtual_account_payments(
        reference, event_id, user_id, user_email, amount,
        account_number, sender_name, sender_bank, sender_account_number,
        narration, status, raw_payload
    ) VALUES (
        trim(p_reference), p_event_id, p_user_id, lower(COALESCE(v_user_email, '')), p_amount,
        p_account_number, p_sender_name, p_sender_bank, p_sender_account_number,
        p_narration, 'completed', COALESCE(p_raw_payload, '{}'::jsonb)
    ) RETURNING id INTO v_va_id;

    UPDATE public.profiles SET
        wallet_balance    = COALESCE(wallet_balance, 0)    + p_amount,
        balance           = COALESCE(balance, 0)           + p_amount,
        available_balance = COALESCE(available_balance, 0) + p_amount,
        last_funding_at   = now(),
        updated_at        = now()
    WHERE id = p_user_id;

    v_desc := 'Virtual Account Top-Up via Bachs.io' ||
              CASE WHEN p_sender_name IS NOT NULL AND trim(p_sender_name) != ''
                   THEN ' (' || trim(p_sender_name) || ')'
                   ELSE '' END;

    INSERT INTO public.transactions(
        user_id, user_email, type, amount, status, description,
        reference, gateway, platform, payment_method, metadata, created_at
    ) VALUES (
        p_user_id::text, lower(COALESCE(v_user_email, '')), 'funding', p_amount, 'completed', v_desc,
        trim(p_reference), 'bachs', 'bachs', 'bachs_virtual_account',
        jsonb_build_object(
            'virtual_account_payment_id', v_va_id,
            'event_id', p_event_id,
            'account_number', p_account_number,
            'sender_name', p_sender_name,
            'sender_bank', p_sender_bank,
            'sender_account_number', p_sender_account_number,
            'narration', p_narration
        ),
        now()
    ) RETURNING id INTO v_tx_id;

    RETURN jsonb_build_object(
        'status', 'success',
        'reference', p_reference,
        'user_id', p_user_id,
        'va_payment_id', v_va_id,
        'tx_id', v_tx_id,
        'amount', p_amount
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.credit_virtual_account_deposit(TEXT, TEXT, UUID, NUMERIC, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_virtual_account_deposit(TEXT, TEXT, UUID, NUMERIC, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB) TO service_role;
