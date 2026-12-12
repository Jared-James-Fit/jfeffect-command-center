-- Manage account (Dec 11 2026): one admin action that changes what someone is
-- (a member or a coaching client), who coaches them, their coaching package and
-- how their access is covered, in ONE transaction, with one audit record.
--
-- Why: the account was changed from five places that disagreed (Coaching Setup
-- wrote the coach straight onto a member's row, Manage Services only changed
-- directory labels, Move to coaching / Change plan / the coach workspace each
-- wrote tier, status and coach their own way). A member could end up with a
-- coach and an "Online coaching" label and still be listed under Members, with
-- no coaching features (Ariana Willison, Dec 11 2026).
--
-- Rules:
-- * Admin only (auth.uid() with the admin role; the caller's own login, so every
--   audit trigger records who did it).
-- * Optimistic: _expected names what the screen showed (tier, coach, active
--   enrollment, live override, latest label revision). Anything different means
--   someone else changed the account first: nothing is written.
-- * The tier moves only through plan_apply_tier (the one place that moves
--   someone between coaching and self-serve, keeping every record).
-- * Billing is never touched: no sale, charge, subscription, payment link or
--   price is created, changed or cancelled here. A package enrollment keeps the
--   sale it was tied to, like switch_client_service_package.
-- * Nothing is deleted: an ended enrollment or a revoked override stays as
--   history.
SET lock_timeout = '3s';
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.account_manage_apply(
  _client_id uuid,
  _expected jsonb,
  _target jsonb,
  _labels jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_actor uuid := auth.uid();
  c public.clients%ROWTYPE;
  after_c public.clients%ROWTYPE;
  v_today date := (now() AT TIME ZONE 'America/Winnipeg')::date;
  v_enr public.coaching_package_enrollments%ROWTYPE;
  v_ovr public.client_access_overrides%ROWTYPE;
  v_new_ovr uuid;
  v_new_enr uuid;
  v_tier text := _target->>'tier';
  v_coach uuid := nullif(_target->>'coach_id', '')::uuid;
  v_pkg_given boolean := _target ? 'package_id';
  v_pkg uuid := nullif(_target->>'package_id', '')::uuid;
  v_access_given boolean := _target ? 'access';
  v_access text := nullif(_target->>'access', '');
  v_mode text;
  v_before jsonb;
  v_after jsonb;
  v_latest_label uuid;
  v_tier_result jsonb;
BEGIN
  IF v_actor IS NULL OR NOT public.has_role(v_actor, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Only an admin can change an account.' USING ERRCODE = '42501';
  END IF;
  IF v_tier NOT IN ('coaching', 'self_serve') THEN
    RAISE EXCEPTION 'Choose Member or Coaching client.' USING ERRCODE = '22023';
  END IF;
  IF v_access_given AND v_access IS NOT NULL AND v_access NOT IN ('complimentary', 'external') THEN
    RAISE EXCEPTION 'Unknown access choice.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(_client_id::text, 0));
  SELECT * INTO c FROM public.clients WHERE id = _client_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No such account.' USING ERRCODE = 'P0002';
  END IF;
  IF coalesce(c.archived, false) OR coalesce(c.status, '') IN ('Deactivated', 'Deleted', 'Archived') THEN
    RAISE EXCEPTION 'This account is archived or deactivated. Reactivate it first.' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO v_enr FROM public.coaching_package_enrollments
   WHERE client_id = _client_id AND status = 'active' FOR UPDATE;
  SELECT * INTO v_ovr FROM public.client_access_overrides
   WHERE client_id = _client_id AND revoked_at IS NULL FOR UPDATE;

  -- what the screen showed must still be true
  IF (_expected->>'tier') IS DISTINCT FROM c.service_tier
     OR nullif(_expected->>'coach_id', '')::uuid IS DISTINCT FROM c.assigned_coach_id
     OR nullif(_expected->>'enrollment_id', '')::uuid IS DISTINCT FROM v_enr.id
     OR nullif(_expected->>'override_id', '')::uuid IS DISTINCT FROM v_ovr.id THEN
    RAISE EXCEPTION 'This account was just changed by someone else. Reopen Manage account and try again.' USING ERRCODE = '40001';
  END IF;

  v_before := jsonb_build_object(
    'tier', c.service_tier, 'status', c.status, 'coach_id', c.assigned_coach_id, 'payment_status', c.payment_status,
    'package_id', v_enr.package_id, 'enrollment_id', v_enr.id,
    'access', v_ovr.mode, 'override_id', v_ovr.id);

  IF v_tier = 'coaching' AND v_coach IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.coaches WHERE id = v_coach AND NOT coalesce(archived, false) AND coalesce(status, 'Active') = 'Active'
  ) THEN
    RAISE EXCEPTION 'Pick an active coach.' USING ERRCODE = '22023';
  END IF;

  -- 1. what they are
  IF v_tier = 'coaching' THEN
    IF c.service_tier IS DISTINCT FROM 'coaching' THEN
      v_tier_result := public.plan_apply_tier(_client_id, 'coaching', v_coach);
      IF NOT coalesce((v_tier_result->>'ok')::boolean, false) THEN
        RAISE EXCEPTION 'Couldn''t move them to coaching (%).', v_tier_result->>'skipped';
      END IF;
    END IF;
    -- the coach: assigned, transferred or left unassigned (plan_apply_tier keeps an old one)
    UPDATE public.clients SET assigned_coach_id = v_coach
     WHERE id = _client_id AND assigned_coach_id IS DISTINCT FROM v_coach;
  ELSE
    IF c.service_tier IS DISTINCT FROM 'self_serve' THEN
      v_tier_result := public.plan_apply_tier(_client_id, 'free', NULL);
      IF NOT coalesce((v_tier_result->>'ok')::boolean, false) THEN
        RAISE EXCEPTION 'Couldn''t move them to the free app (%).', v_tier_result->>'skipped';
      END IF;
    END IF;
    -- a member never keeps a coach (an old direct edit could have left one)
    UPDATE public.clients SET assigned_coach_id = NULL
     WHERE id = _client_id AND assigned_coach_id IS NOT NULL;
    -- coaching ends: the package and any coaching access the admin granted end with it
    v_pkg_given := true;
    v_pkg := NULL;
    v_access_given := true;
    v_access := NULL;
  END IF;

  -- 2. the coaching package (history kept; never a sale, charge or subscription)
  IF v_pkg_given AND v_pkg IS DISTINCT FROM v_enr.package_id THEN
    IF v_pkg IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.coaching_packages WHERE id = v_pkg AND status = 'active' AND kind = 'subscription'
    ) THEN
      RAISE EXCEPTION 'Choose an active coaching package.' USING ERRCODE = '22023';
    END IF;
    IF v_enr.id IS NOT NULL THEN
      IF v_enr.starts_on > v_today THEN
        RAISE EXCEPTION 'Their current package starts in the future. Review it in Billing first.' USING ERRCODE = '55000';
      END IF;
      UPDATE public.coaching_package_enrollments
         SET status = 'ended', ends_on = greatest(v_enr.starts_on, v_today - 1), ended_at = now()
       WHERE id = v_enr.id;
    END IF;
    IF v_pkg IS NOT NULL THEN
      INSERT INTO public.coaching_package_enrollments
        (client_id, package_id, starts_on, sale_id, period_anchor, contracted_price_cents, created_by, note)
      VALUES (_client_id, v_pkg, v_today, v_enr.sale_id, v_enr.period_anchor, v_enr.contracted_price_cents, v_actor,
              'Set from Manage account')
      RETURNING id INTO v_new_enr;
    END IF;
  END IF;

  -- 3. how their access is covered when nothing is billed in the app
  v_mode := CASE v_access WHEN 'complimentary' THEN 'complimentary' WHEN 'external' THEN 'keep_access' END;
  IF v_access_given AND (v_mode IS DISTINCT FROM v_ovr.mode
       OR (v_mode = 'keep_access' AND v_ovr.reason IS DISTINCT FROM 'Paid outside JF Effect')) THEN
    IF v_ovr.id IS NOT NULL THEN
      UPDATE public.client_access_overrides SET revoked_at = now(), revoked_by = v_actor WHERE id = v_ovr.id;
      INSERT INTO public.client_access_events (client_id, kind, detail, actor)
      VALUES (_client_id, 'override_ended', jsonb_build_object('override_id', v_ovr.id, 'mode', v_ovr.mode, 'source', 'manage_account'), v_actor);
    END IF;
    IF v_mode IS NOT NULL THEN
      INSERT INTO public.client_access_overrides (client_id, mode, reason, set_by)
      VALUES (_client_id, v_mode, CASE WHEN v_mode = 'keep_access' THEN 'Paid outside JF Effect' ELSE 'Complimentary coaching' END, v_actor)
      RETURNING id INTO v_new_ovr;
      INSERT INTO public.client_access_events (client_id, kind, detail, actor)
      VALUES (_client_id, 'override_set', jsonb_build_object('override_id', v_new_ovr, 'mode', v_mode, 'replaced', v_ovr.id, 'source', 'manage_account'), v_actor);
      -- an automatic move to Free waiting on them no longer applies
      UPDATE public.plan_changes
         SET status = 'cancelled', cancelled_at = now(),
             note = CASE WHEN v_mode = 'complimentary' THEN 'Kept: complimentary access' ELSE 'Kept: access kept by the admin' END
       WHERE client_id = _client_id AND source = 'system' AND kind = 'end' AND status = 'scheduled';
    END IF;
  END IF;

  -- the older "No payment needed" switch is the same thing as complimentary access:
  -- choosing anything else turns it off (it was never a charge or a sale)
  IF v_access_given AND v_mode IS DISTINCT FROM 'complimentary' THEN
    UPDATE public.clients SET payment_status = 'Not Sent'
     WHERE id = _client_id AND payment_status = 'Complimentary';
  END IF;

  -- 4. directory service labels (the same append-only event Manage Services writes)
  IF _labels IS NOT NULL THEN
    SELECT id INTO v_latest_label FROM public.client_activity_log
     WHERE client_id = _client_id AND action = 'service_classifications_saved'
       AND actor_role = 'system' AND actor_user_id IS NULL
     ORDER BY created_at DESC, id LIMIT 1;
    IF v_latest_label IS DISTINCT FROM nullif(_labels->>'revision', '')::uuid THEN
      RAISE EXCEPTION 'This account was just changed by someone else. Reopen Manage account and try again.' USING ERRCODE = '40001';
    END IF;
    INSERT INTO public.client_activity_log (id, client_id, actor_user_id, actor_role, action, details)
    VALUES ((_labels->>'next')::uuid, _client_id, NULL, 'system', 'service_classifications_saved',
            jsonb_build_object('settings', _labels->'settings', 'staff_user_id', v_actor));
  END IF;

  -- 5. one audit record with the before and after
  SELECT * INTO after_c FROM public.clients WHERE id = _client_id;
  SELECT * INTO v_enr FROM public.coaching_package_enrollments WHERE client_id = _client_id AND status = 'active';
  SELECT * INTO v_ovr FROM public.client_access_overrides WHERE client_id = _client_id AND revoked_at IS NULL;
  v_after := jsonb_build_object(
    'tier', after_c.service_tier, 'status', after_c.status, 'coach_id', after_c.assigned_coach_id, 'payment_status', after_c.payment_status,
    'package_id', v_enr.package_id, 'enrollment_id', v_enr.id,
    'access', v_ovr.mode, 'override_id', v_ovr.id);

  IF v_after IS DISTINCT FROM v_before OR _labels IS NOT NULL THEN
    INSERT INTO public.admin_audit_log (actor_user_id, actor_role, action, target_table, target_id, summary, before, after)
    VALUES (v_actor, 'admin', 'account.manage', 'clients', _client_id::text,
            coalesce(nullif(btrim(_target->>'summary'), ''), 'Account changed from Manage account'),
            v_before, v_after || CASE WHEN _labels IS NOT NULL THEN jsonb_build_object('labels', _labels->'settings') ELSE '{}'::jsonb END);
  END IF;
  IF c.service_tier IS DISTINCT FROM after_c.service_tier THEN
    INSERT INTO public.account_lifecycle_events (client_id, user_id, event, actor_user_id, actor_role, details)
    VALUES (_client_id, c.user_id,
            CASE WHEN after_c.service_tier = 'coaching' THEN 'moved_to_coaching' ELSE 'moved_to_membership' END,
            v_actor, 'admin',
            jsonb_build_object('source', 'manage_account', 'previous', v_before, 'next', v_after));
  END IF;

  RETURN v_after;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.account_manage_apply(uuid, jsonb, jsonb, jsonb) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.account_manage_apply(uuid, jsonb, jsonb, jsonb) TO authenticated, service_role;
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
