-- Only newly created session package sales use the tax-exclusive settlement rule.
-- Preserve the legacy ledger behavior for every other purchase.
CREATE OR REPLACE FUNCTION public.grant_sessions_if_paid_in_full(_purchase_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _p public.purchase_records;
  _mode text;
  _already int;
  _entitled int;
  _total_minor bigint;
  _paid_minor bigint;
BEGIN
  SELECT * INTO _p FROM public.purchase_records WHERE id = _purchase_id;
  IF NOT FOUND OR COALESCE(_p.sessions_purchased, 0) = 0 THEN RETURN; END IF;

  _mode := COALESCE(_p.session_fulfillment, 'first_payment');
  IF _mode = 'manual' THEN RETURN; END IF;

  -- Access has not started yet: hold the credits until the start date.
  IF _p.service_start_date IS NOT NULL
     AND _p.service_start_date > (now() AT TIME ZONE 'America/Winnipeg')::date THEN
    RETURN;
  END IF;

  _paid_minor  := COALESCE(_p.amount_paid_cents, 0);
  -- Session package prices are tax exclusive. Tax collected is not a session credit.
  IF _p.offer_snapshot->>'source' = 'session_package_sale' THEN
    _paid_minor := GREATEST(_paid_minor - COALESCE(_p.amount_tax_paid_cents, 0), 0);
  END IF;
  _total_minor := COALESCE(_p.contract_value_cents, 0);

  IF _paid_minor <= 0 THEN RETURN; END IF;

  IF _mode = 'per_installment' AND _total_minor > 0 THEN
    _entitled := LEAST(
      _p.sessions_purchased,
      FLOOR(_p.sessions_purchased::numeric * _paid_minor::numeric / _total_minor::numeric)::int
    );
  ELSE
    _entitled := _p.sessions_purchased;
  END IF;

  SELECT COALESCE(SUM(session_count), 0) INTO _already
    FROM public.session_ledger_events
   WHERE purchase_id = _purchase_id AND event_type = 'granted';

  IF _entitled <= _already THEN RETURN; END IF;

  INSERT INTO public.session_ledger_events(
    client_id, purchase_id, event_type, session_count, unit_value_minor,
    currency, effective_date, expires_at, source, note
  ) VALUES (
    _p.client_id, _p.id, 'granted', (_entitled - _already),
    CASE WHEN _p.sessions_purchased > 0 AND _paid_minor > 0
         THEN (_paid_minor / _p.sessions_purchased)::bigint ELSE NULL END,
    COALESCE(_p.currency, 'CAD'),
    GREATEST(
      COALESCE(_p.service_start_date, (now() AT TIME ZONE 'America/Winnipeg')::date),
      (now() AT TIME ZONE 'America/Winnipeg')::date
    ),
    _p.package_expiry_date,
    'auto_grant_on_payment',
    'Sessions granted on access activation'
  );
END $function$;

CREATE OR REPLACE FUNCTION public.recompute_purchase_totals(_purchase_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_paid bigint;
  v_refunded bigint;
  v_credited bigint;
  v_tax bigint;
  v_rows int;
  v_contract bigint;
  v_status text;
  v_net bigint;
  v_existing text;
  v_sub_id text;
  v_stripe_owned boolean;
  v_session_package boolean;
  v_settled_net bigint;
BEGIN
  SELECT COALESCE(SUM(CASE WHEN txn_type IN ('payment','deposit') AND NOT voided THEN amount_minor ELSE 0 END), 0),
         COALESCE(SUM(CASE WHEN txn_type IN ('refund','partial_refund') AND NOT voided THEN amount_minor ELSE 0 END), 0),
         COALESCE(SUM(CASE WHEN txn_type = 'credit_applied' AND NOT voided THEN amount_minor ELSE 0 END), 0),
         COALESCE(SUM(CASE WHEN txn_type IN ('payment','deposit') AND NOT voided THEN COALESCE(tax_minor, 0) ELSE 0 END), 0),
         COUNT(*)
    INTO v_paid, v_refunded, v_credited, v_tax, v_rows
  FROM public.payment_ledger
  WHERE purchase_id = _purchase_id;

  -- The tax still held: refunds give back their share of it.
  v_tax := CASE WHEN v_paid > 0
                THEN ROUND(v_tax::numeric * GREATEST(v_paid - v_refunded, 0) / v_paid)::bigint
                ELSE 0 END;

  SELECT COALESCE(
           NULLIF(contract_value_cents, 0),
           ROUND(COALESCE(full_payable_amount, 0)::numeric * 100)::bigint,
           0
         ),
         payment_status,
         stripe_subscription_id,
         COALESCE(offer_snapshot->>'source' = 'session_package_sale', false)
    INTO v_contract, v_existing, v_sub_id, v_session_package
  FROM public.purchase_records
  WHERE id = _purchase_id;

  v_contract := COALESCE(v_contract, 0);
  v_net := v_paid + v_credited - v_refunded;
  v_settled_net := CASE WHEN v_session_package THEN v_net - v_tax ELSE v_net END;

  v_status := CASE
    WHEN v_settled_net >= v_contract AND v_contract > 0 THEN 'Paid'
    WHEN v_contract = 0 AND v_net > 0 THEN 'Paid'
    WHEN v_net > 0 THEN 'Partially Paid'
    WHEN v_refunded > 0 THEN 'Refunded'
    ELSE 'Unpaid'
  END;

  -- Stripe-owned status: recurring purchases, terminal states, or no ledger rows.
  v_stripe_owned :=
    v_sub_id IS NOT NULL
    OR COALESCE(v_existing, '') IN ('Cancelled', 'Refunded')
    OR v_rows = 0;

  IF v_stripe_owned THEN
    v_status := COALESCE(v_existing, v_status);
  END IF;

  UPDATE public.purchase_records
  SET amount_paid_cents = v_paid,
      amount_refunded_cents = v_refunded,
      amount_credited_cents = v_credited,
      amount_tax_paid_cents = v_tax,
      amount_outstanding_cents = CASE
        WHEN v_contract > 0 AND v_settled_net >= v_contract THEN 0
        ELSE GREATEST(v_contract - (v_net - v_tax), 0)
      END,
      amount_paid = ROUND(v_paid::numeric / 100.0, 2),
      payment_status = v_status,
      service_status = CASE WHEN v_session_package AND v_settled_net > 0 AND service_status = 'Not Started' THEN 'Active' ELSE service_status END,
      paid_at = CASE
        WHEN v_status = 'Paid' AND paid_at IS NULL THEN (
          SELECT MAX(COALESCE(transaction_date::timestamptz, received_at, created_at))
          FROM public.payment_ledger
          WHERE purchase_id = _purchase_id
            AND NOT voided
            AND txn_type IN ('payment','deposit')
        )
        WHEN v_status <> 'Paid' AND NOT v_stripe_owned THEN NULL
        ELSE paid_at
      END,
      last_payment_update_source = CASE WHEN v_stripe_owned THEN COALESCE(last_payment_update_source, 'ledger') ELSE 'ledger' END,
      last_payment_update_at = now(),
      updated_at = now()
  WHERE id = _purchase_id;
END;
$function$;
