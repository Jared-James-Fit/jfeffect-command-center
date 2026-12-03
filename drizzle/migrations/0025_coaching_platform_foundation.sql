-- Coaching platform foundation (Dec 2 2026). docs/COACHING_PLATFORM_BUILD.md.
-- Businesses (organizations) with coaches and clients, one rule for who
-- reaches a client, JF Effect-internal surfaces narrowed to JF Effect's own
-- coaches, business permissions, centralized platform features, test-account
-- isolation. Idempotent; nothing here changes what JF Effect's existing
-- accounts can do (every existing coach and client is in JF Effect).
SET lock_timeout = '5s';

-- ─────────────────────────── 1. Businesses ───────────────────────────
ALTER TABLE public.organizations DROP CONSTRAINT IF EXISTS organizations_kind_check;
ALTER TABLE public.organizations ADD CONSTRAINT organizations_kind_check
  CHECK (kind IN ('jf_effect', 'independent', 'coaching'));
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS is_test boolean NOT NULL DEFAULT false;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS plan_key text;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS settings jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS created_by uuid;
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.organization_members ADD COLUMN IF NOT EXISTS permissions jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.organization_members ADD COLUMN IF NOT EXISTS invited_by uuid;

ALTER TABLE public.coaches ADD COLUMN IF NOT EXISTS org_id uuid;
UPDATE public.coaches SET org_id = public.jf_org_id() WHERE org_id IS NULL;
ALTER TABLE public.coaches ALTER COLUMN org_id SET DEFAULT public.jf_org_id();
ALTER TABLE public.coaches ALTER COLUMN org_id SET NOT NULL;
DO $$ BEGIN
  ALTER TABLE public.coaches ADD CONSTRAINT coaches_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS coaches_org_idx ON public.coaches (org_id);
ALTER TABLE public.coaches ADD COLUMN IF NOT EXISTS bio text;
ALTER TABLE public.coaches ADD COLUMN IF NOT EXISTS specialties text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.coaches ADD COLUMN IF NOT EXISTS onboarding jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.coaches ADD COLUMN IF NOT EXISTS onboarded_at timestamptz;

ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS org_id uuid;
UPDATE public.clients SET org_id = public.jf_org_id() WHERE org_id IS NULL;
ALTER TABLE public.clients ALTER COLUMN org_id SET DEFAULT public.jf_org_id();
ALTER TABLE public.clients ALTER COLUMN org_id SET NOT NULL;
DO $$ BEGIN
  ALTER TABLE public.clients ADD CONSTRAINT clients_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS clients_org_idx ON public.clients (org_id);

-- Additional coaches (the primary coach stays clients.assigned_coach_id).
CREATE TABLE IF NOT EXISTS public.client_coaches (
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  coach_id uuid NOT NULL REFERENCES public.coaches(id) ON DELETE CASCADE,
  added_by uuid,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, coach_id)
);
CREATE INDEX IF NOT EXISTS client_coaches_coach_idx ON public.client_coaches (coach_id);
ALTER TABLE public.client_coaches ENABLE ROW LEVEL SECURITY;

-- ─────────────────────────── 2. Helpers ───────────────────────────
/** The business a login coaches in (their active coach row's), JF Effect first. */
CREATE OR REPLACE FUNCTION public.coach_org_id(_uid uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT co.org_id FROM public.coaches co
   WHERE co.user_id = _uid AND co.status = 'Active' AND NOT coalesce(co.archived, false)
   ORDER BY (co.org_id = public.jf_org_id()) DESC, co.created_at
   LIMIT 1
$$;

/** An active coach in JF Effect's own business (no role or two-step check: callers add those). */
CREATE OR REPLACE FUNCTION public.is_jf_coach(_uid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT _uid IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.coaches co
     WHERE co.user_id = _uid AND co.status = 'Active' AND NOT coalesce(co.archived, false)
       AND co.org_id = public.jf_org_id())
$$;

/** has_role(coach) for JF Effect's own coaches only (the JF Effect-internal surfaces). */
CREATE OR REPLACE FUNCTION public.is_jf_coach_role(_uid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.has_role(_uid, 'coach'::public.app_role) AND public.is_jf_coach(_uid)
$$;

/** A business permission's default for an organization role. */
CREATE OR REPLACE FUNCTION public.org_role_default(_role text, _key text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE _role
    WHEN 'owner' THEN true
    WHEN 'admin' THEN _key IN ('clients.view_all', 'clients.manage', 'clients.invite', 'members.manage',
                               'templates.manage', 'settings.manage')
    WHEN 'coach' THEN _key IN ('clients.invite')
    ELSE false END
$$;

/**
 * Does this login hold this permission in this business? An active member
 * (with an active coach row, so a removed coach loses it at once): the
 * member's own override, else the role's default. The platform admin passes.
 */
CREATE OR REPLACE FUNCTION public.has_org_permission_for(_uid uuid, _org uuid, _key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT _uid IS NOT NULL AND _org IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = _uid AND r.role = 'admin'::public.app_role)
    OR EXISTS (
      SELECT 1 FROM public.organization_members m
        JOIN public.organizations o ON o.id = m.org_id AND o.status = 'active'
       WHERE m.org_id = _org AND m.user_id = _uid AND m.status = 'active'
         AND EXISTS (SELECT 1 FROM public.coaches co WHERE co.user_id = _uid AND co.org_id = _org
                      AND co.status = 'Active' AND NOT coalesce(co.archived, false))
         AND coalesce((m.permissions ->> _key)::boolean, public.org_role_default(m.role, _key))))
$$;

/** The same, for the signed-in person (with their two-step sign-in). */
CREATE OR REPLACE FUNCTION public.has_org_permission(_org uuid, _key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.has_org_permission_for(auth.uid(), _org, _key) AND public.caller_mfa_ok(auth.uid())
$$;

/** Coaching businesses (never JF Effect) where this login sees every client: owner/admin with clients.view_all. */
CREATE OR REPLACE FUNCTION public.org_ids_with_all_clients(_uid uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT m.org_id FROM public.organization_members m
    JOIN public.organizations o ON o.id = m.org_id AND o.status = 'active' AND o.kind <> 'jf_effect'
   WHERE m.user_id = _uid AND m.status = 'active' AND m.role IN ('owner', 'admin')
     AND coalesce((m.permissions ->> 'clients.view_all')::boolean, public.org_role_default(m.role, 'clients.view_all'))
     AND EXISTS (SELECT 1 FROM public.coaches co WHERE co.user_id = _uid AND co.org_id = m.org_id
                  AND co.status = 'Active' AND NOT coalesce(co.archived, false))
$$;

/** Does this login coach this client (primary, additional, or their business's owner/admin)? */
CREATE OR REPLACE FUNCTION public._coach_reaches(_uid uuid, _client uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT _uid IS NOT NULL AND _client IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.clients c JOIN public.coaches co ON co.id = c.assigned_coach_id
             WHERE c.id = _client AND co.user_id = _uid AND co.archived = false AND co.status = 'Active')
    OR EXISTS (SELECT 1 FROM public.client_coaches cc JOIN public.coaches co ON co.id = cc.coach_id
                WHERE cc.client_id = _client AND co.user_id = _uid AND co.archived = false AND co.status = 'Active')
    OR EXISTS (SELECT 1 FROM public.clients c
                WHERE c.id = _client AND c.org_id IN (SELECT public.org_ids_with_all_clients(_uid))))
$$;

-- ─────────────────────── 3. Who reaches a client ───────────────────────
CREATE OR REPLACE FUNCTION public.coached_client_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT c.id
    FROM public.clients c
    JOIN public.coaches co ON co.id = c.assigned_coach_id
   WHERE co.user_id = auth.uid() AND co.archived = false AND co.status = 'Active'
  UNION
  SELECT cc.client_id
    FROM public.client_coaches cc
    JOIN public.coaches co ON co.id = cc.coach_id
   WHERE co.user_id = auth.uid() AND co.archived = false AND co.status = 'Active'
  UNION
  SELECT c.id FROM public.clients c
   WHERE c.org_id IN (SELECT public.org_ids_with_all_clients(auth.uid()))
  UNION
  SELECT h.client_id
    FROM public.competition_handling h
    JOIN public.coaches co ON co.user_id = h.handler_user_id
   WHERE h.handler_user_id = auth.uid()
     AND co.archived = false
     AND co.status = 'Active'
     AND h.status <> 'cancelled'
     AND (h.access_starts_on IS NULL OR h.access_starts_on <= (now() AT TIME ZONE 'UTC')::date + 1)
     AND (h.access_ends_on IS NULL OR h.access_ends_on >= (now() AT TIME ZONE 'UTC')::date - 1)
$$;

CREATE OR REPLACE FUNCTION public.is_assigned_coach(_client_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public._coach_reaches(auth.uid(), _client_id)
$$;

CREATE OR REPLACE FUNCTION public._staff_can_reach(_staff uuid, _client uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT _staff IS NOT NULL AND _client IS NOT NULL AND (
    public.has_role(_staff, 'admin')
    OR (public.has_role(_staff, 'coach') AND (
      public._coach_reaches(_staff, _client)
      OR EXISTS (SELECT 1 FROM public.competition_handling h JOIN public.coaches co ON co.user_id = h.handler_user_id
                  WHERE h.client_id = _client AND h.handler_user_id = _staff
                    AND co.archived = false AND co.status = 'Active' AND h.status <> 'cancelled'
                    AND (h.access_starts_on IS NULL OR h.access_starts_on <= (now() AT TIME ZONE 'UTC')::date + 1)
                    AND (h.access_ends_on IS NULL OR h.access_ends_on >= (now() AT TIME ZONE 'UTC')::date - 1)))))
$$;

-- client_coaches: staff who reach the client read it; writes go through org_* functions below.
DROP POLICY IF EXISTS "Coaches read client coaches" ON public.client_coaches;
CREATE POLICY "Coaches read client coaches" ON public.client_coaches FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
         OR client_id IN (SELECT public.coached_client_ids()));

-- organizations / members: members read their own business; the platform admin all.
DROP POLICY IF EXISTS "Members read their business" ON public.organizations;
CREATE POLICY "Members read their business" ON public.organizations FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
         OR id IN (SELECT public.my_org_ids()));

-- ─────────────── 4. JF Effect-internal surfaces: JF Effect's coaches only ───────────────
CREATE OR REPLACE FUNCTION public.is_coach_or_admin(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.has_role(_user_id, 'admin'::public.app_role) OR public.is_jf_coach(_user_id)
$$;

CREATE OR REPLACE FUNCTION public.is_community_staff()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT auth.uid() IS NOT NULL
     AND (public.has_role(auth.uid(), 'admin') OR public.is_jf_coach_role(auth.uid()))
$$;

CREATE OR REPLACE FUNCTION public.is_exercise_library_staff()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.has_role(auth.uid(), 'admin') OR public.is_jf_coach_role(auth.uid())
$$;

CREATE OR REPLACE FUNCTION public.community_is_coach(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH me AS (
    SELECT coalesce((SELECT cp0.same_person_as FROM public.community_profiles cp0 WHERE cp0.user_id = _user_id), _user_id) AS uid
  ),
  accounts AS MATERIALIZED (
    SELECT me.uid AS user_id FROM me
    UNION
    SELECT cpl.user_id FROM public.community_profiles cpl JOIN me ON cpl.same_person_as = me.uid
  )
  SELECT EXISTS (SELECT 1 FROM public.community_profiles cp JOIN me ON cp.user_id = me.uid WHERE cp.title IS NOT NULL)
      OR EXISTS (SELECT 1 FROM accounts a
                  WHERE public.has_role(a.user_id, 'admin')
                     OR (public.has_role(a.user_id, 'coach') AND public.is_jf_coach(a.user_id)))
$$;

-- Crew is JF Effect's: a client of another business gets the coaching portal, not Crew.
CREATE OR REPLACE FUNCTION public.can_view_community()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT auth.uid() IS NOT NULL AND (
    public.is_community_staff()
    OR EXISTS (
      SELECT 1 FROM public.clients c
       WHERE c.user_id = auth.uid()
         AND c.org_id = public.jf_org_id()
         AND coalesce(c.archived, false) = false
         AND c.archived_at IS NULL
         AND coalesce(c.status, '') <> 'Archived'
         AND coalesce(c.portal_access_disabled, false) = false))
$$;

-- Forms library: JF Effect's organization forms and colleagues' shared forms only inside the same business.
CREATE OR REPLACE FUNCTION public.nf_staff_form_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT f.id
    FROM public.nf_forms f
   WHERE (SELECT public.has_role(auth.uid(), 'admin'::public.app_role))
      OR (
        (SELECT EXISTS (SELECT 1 FROM public.coaches co WHERE co.user_id = auth.uid() AND co.archived = false))
        AND (
          f.owner_id = auth.uid()
          OR (f.owner_id IS NULL AND (SELECT public.is_jf_coach(auth.uid())))
          OR (f.shared AND public.coach_org_id(f.owner_id) IS NOT DISTINCT FROM (SELECT public.coach_org_id(auth.uid())))
        )
      )
$$;

-- Program templates: "team" visibility means the owner's own business.
DROP POLICY IF EXISTS "Coach read team or shared pl_templates" ON public.pl_templates;
CREATE POLICY "Coach read team or shared pl_templates" ON public.pl_templates FOR SELECT TO authenticated
  USING (
    archived = false
    AND (SELECT public.is_active_coach((SELECT auth.uid())))
    AND (
      (visibility = 'team'
       AND (CASE WHEN owner_user_id IS NULL THEN public.jf_org_id() ELSE public.coach_org_id(owner_user_id) END)
           IS NOT DISTINCT FROM (SELECT public.coach_org_id((SELECT auth.uid()))))
      OR public.coach_has_template_share(id, (SELECT auth.uid()))
    )
  );

-- Block types: built-ins, your own, and your business's coaches' own.
DO $$ BEGIN
  IF to_regclass('public.program_block_types') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Coaches read block types" ON public.program_block_types;
    CREATE POLICY "Coaches read block types" ON public.program_block_types FOR SELECT TO authenticated
      USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
             OR ((SELECT public.has_role((SELECT auth.uid()), 'coach'::public.app_role))
                 AND (owner_id IS NULL OR owner_id = (SELECT auth.uid())
                      OR public.coach_org_id(owner_id) IS NOT DISTINCT FROM (SELECT public.coach_org_id((SELECT auth.uid()))))));
  END IF;
END $$;

-- The bare-coach policies on JF Effect-internal tables (generated from the live policies):
-- has_role(coach) becomes "a JF Effect coach".
DO $$
DECLARE
  p record;
  q text;
  w text;
  pat constant text := 'has_role(( SELECT auth.uid() AS uid), ''coach''::app_role)';
  rep constant text := 'is_jf_coach_role(( SELECT auth.uid() AS uid))';
BEGIN
  FOR p IN
    SELECT schemaname, tablename, policyname, qual, with_check
      FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename IN ('app_settings', 'chat_gifs', 'chat_sounds', 'coach_faqs', 'coaching_packages',
                         'media_activity_events', 'media_campaigns', 'media_content_comments',
                         'media_content_records', 'media_content_review_events', 'media_pages',
                         'media_performance_entries', 'task_comments', 'task_subtasks')
       AND (position(pat IN coalesce(qual, '')) > 0 OR position(pat IN coalesce(with_check, '')) > 0)
  LOOP
    q := replace(p.qual, pat, rep);
    w := replace(p.with_check, pat, rep);
    IF q IS NOT NULL AND w IS NOT NULL THEN
      EXECUTE format('ALTER POLICY %I ON %I.%I USING (%s) WITH CHECK (%s)', p.policyname, p.schemaname, p.tablename, q, w);
    ELSIF q IS NOT NULL THEN
      EXECUTE format('ALTER POLICY %I ON %I.%I USING (%s)', p.policyname, p.schemaname, p.tablename, q);
    ELSIF w IS NOT NULL THEN
      EXECUTE format('ALTER POLICY %I ON %I.%I WITH CHECK (%s)', p.policyname, p.schemaname, p.tablename, w);
    END IF;
  END LOOP;
END $$;

-- JF Effect membership follows a JF Effect coach row, never a coach of another business.
CREATE OR REPLACE FUNCTION public._jf_member_sync(_uid uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  want text;
  cur public.organization_members;
  had boolean;
  who text;
BEGIN
  IF _uid IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = _uid) THEN
    RETURN;
  END IF;
  SELECT CASE
           WHEN EXISTS (SELECT 1 FROM public.business_owners WHERE user_id = _uid)
                AND EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _uid AND role = 'admin') THEN 'owner'
           WHEN EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _uid AND role = 'admin') THEN 'admin'
           WHEN EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _uid AND role = 'coach')
                AND (public.is_jf_coach(_uid)
                     OR NOT EXISTS (SELECT 1 FROM public.coaches co WHERE co.user_id = _uid)) THEN 'coach'
           WHEN EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _uid AND role = 'finance') THEN 'finance'
           WHEN EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _uid AND role::text = 'specialist') THEN 'specialist'
         END
    INTO want;
  SELECT * INTO cur FROM public.organization_members WHERE org_id = public.jf_org_id() AND user_id = _uid;
  had := FOUND;
  SELECT coalesce(nullif(btrim(p.full_name), ''), u.email, 'A teammate')
    INTO who
    FROM auth.users u LEFT JOIN public.profiles p ON p.id = u.id
   WHERE u.id = _uid;
  IF want IS NULL THEN
    IF had AND cur.status = 'active' THEN
      UPDATE public.organization_members
         SET status = 'revoked', revoked_at = now(), updated_at = now()
       WHERE org_id = public.jf_org_id() AND user_id = _uid;
      PERFORM public._org_audit(public.jf_org_id(), 'member.revoked', 'member', _uid,
        who || ' no longer has team access', jsonb_build_object('role', cur.role));
    END IF;
    RETURN;
  END IF;
  IF NOT had THEN
    INSERT INTO public.organization_members (org_id, user_id, role) VALUES (public.jf_org_id(), _uid, want);
    PERFORM public._org_audit(public.jf_org_id(), 'member.added', 'member', _uid,
      who || ' joined the team as ' || want, jsonb_build_object('role', want));
  ELSIF cur.status <> 'active' THEN
    UPDATE public.organization_members
       SET status = 'active', role = want, revoked_at = NULL, updated_at = now()
     WHERE org_id = public.jf_org_id() AND user_id = _uid;
    PERFORM public._org_audit(public.jf_org_id(), 'member.restored', 'member', _uid,
      who || '''s team access is back (' || want || ')', jsonb_build_object('role', want));
  ELSIF cur.role <> want THEN
    UPDATE public.organization_members SET role = want, updated_at = now()
     WHERE org_id = public.jf_org_id() AND user_id = _uid;
    PERFORM public._org_audit(public.jf_org_id(), 'member.role_changed', 'member', _uid,
      who || ' is now ' || want || ' (was ' || cur.role || ')', jsonb_build_object('from', cur.role, 'to', want));
  END IF;
END $$;

/**
 * (internal) A coaching business's membership follows its coach rows: an
 * active coach row = an active member (role kept; a new member is 'coach'),
 * none = revoked. JF Effect's own membership stays _jf_member_sync's.
 */
CREATE OR REPLACE FUNCTION public._org_member_sync(_uid uuid, _org uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  active boolean;
  cur public.organization_members;
  had boolean;
BEGIN
  IF _uid IS NULL OR _org IS NULL OR _org = public.jf_org_id() THEN RETURN; END IF;
  active := EXISTS (SELECT 1 FROM public.coaches co WHERE co.user_id = _uid AND co.org_id = _org
                     AND co.status = 'Active' AND NOT coalesce(co.archived, false));
  SELECT * INTO cur FROM public.organization_members WHERE org_id = _org AND user_id = _uid;
  had := FOUND;
  IF active AND NOT had THEN
    INSERT INTO public.organization_members (org_id, user_id, role)
    VALUES (_org, _uid, CASE WHEN (SELECT owner_user_id FROM public.organizations WHERE id = _org) = _uid THEN 'owner' ELSE 'coach' END);
    PERFORM public._org_audit(_org, 'member.added', 'member', _uid, 'A coach joined the business', '{}'::jsonb);
  ELSIF active AND cur.status <> 'active' THEN
    UPDATE public.organization_members SET status = 'active', revoked_at = NULL, updated_at = now()
     WHERE org_id = _org AND user_id = _uid;
    PERFORM public._org_audit(_org, 'member.restored', 'member', _uid, 'A coach''s access is back', '{}'::jsonb);
  ELSIF NOT active AND had AND cur.status = 'active' THEN
    UPDATE public.organization_members SET status = 'revoked', revoked_at = now(), updated_at = now()
     WHERE org_id = _org AND user_id = _uid;
    PERFORM public._org_audit(_org, 'member.revoked', 'member', _uid, 'A coach no longer has access', '{}'::jsonb);
  END IF;
END $$;
REVOKE ALL ON FUNCTION public._org_member_sync(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.tg_coaches_org_member()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.user_id IS NOT NULL THEN
    PERFORM public._org_member_sync(OLD.user_id, OLD.org_id);
    PERFORM public._jf_member_sync(OLD.user_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.user_id IS NOT NULL THEN
    PERFORM public._org_member_sync(NEW.user_id, NEW.org_id);
    PERFORM public._jf_member_sync(NEW.user_id);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.tg_coaches_org_member() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS coaches_org_member ON public.coaches;
CREATE TRIGGER coaches_org_member AFTER INSERT OR UPDATE OF user_id, org_id, status, archived OR DELETE ON public.coaches
  FOR EACH ROW EXECUTE FUNCTION public.tg_coaches_org_member();

-- ─────────────────────── 5. Platform features ───────────────────────
CREATE TABLE IF NOT EXISTS public.platform_features (
  key text PRIMARY KEY CHECK (key ~ '^[a-z]+\.[a-z_]+$'),
  label text NOT NULL,
  description text NOT NULL DEFAULT '',
  area text NOT NULL DEFAULT 'cleo',
  default_roles text[] NOT NULL DEFAULT '{}',
  sort_order int NOT NULL DEFAULT 100
);
ALTER TABLE public.platform_features ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Signed-in read the feature catalog" ON public.platform_features;
CREATE POLICY "Signed-in read the feature catalog" ON public.platform_features FOR SELECT TO authenticated USING (true);

CREATE TABLE IF NOT EXISTS public.platform_feature_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  feature_key text NOT NULL REFERENCES public.platform_features(key) ON DELETE CASCADE,
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  org_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  plan_key text,
  enabled boolean NOT NULL DEFAULT true,
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz,
  revoked_at timestamptz,
  granted_by uuid,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(user_id, org_id, plan_key) = 1)
);
CREATE INDEX IF NOT EXISTS platform_feature_grants_key_idx ON public.platform_feature_grants (feature_key) WHERE revoked_at IS NULL;
ALTER TABLE public.platform_feature_grants ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admin reads feature grants" ON public.platform_feature_grants;
CREATE POLICY "Admin reads feature grants" ON public.platform_feature_grants FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));

INSERT INTO public.platform_features (key, label, description, area, default_roles, sort_order) VALUES
  ('cleo.training_scoring', 'Training program scoring', 'Score programs and blocks, review the recommendations, apply the ones you approve and rescore.', 'cleo', '{coach}', 10),
  ('cleo.nutrition_scoring', 'Nutrition plan scoring', 'Score nutrition plans, review the recommendations, apply the ones you approve and rescore.', 'cleo', '{coach}', 11),
  ('cleo.cardio_scoring', 'Cardio plan scoring', 'Score cardio plans with recommendations.', 'cleo', '{}', 12),
  ('cleo.program_adjust', 'Adjust programs in your own words', 'Free-form program changes with Cleo, beyond the scoring recommendations.', 'cleo', '{}', 20),
  ('cleo.nutrition_adjust', 'Adjust nutrition plans in your own words', 'Free-form nutrition plan changes with Cleo.', 'cleo', '{}', 21),
  ('cleo.program_generation', 'Generate programs', 'Program Intelligence''s AI reads and Generate Next Program.', 'cleo', '{}', 22),
  ('cleo.cardio_planning', 'Cardio planning', 'Cleo — Cardio proposals.', 'cleo', '{}', 23),
  ('cleo.chat', 'Cleo chat', 'The Cleo assistant and its conversations.', 'cleo', '{}', 30),
  ('cleo.checkin_recaps', 'Check-in recaps', 'AI recaps and suggested replies on weekly check-ins.', 'cleo', '{}', 31),
  ('cleo.checkin_recommendations', 'Check-in recommendations', 'Coordinated recommendations after check-ins.', 'cleo', '{}', 32),
  ('cleo.autopilot', 'Autopilot', 'Weekly assessments and automatic updates.', 'cleo', '{}', 33),
  ('cleo.automation', 'Coaching automation', 'Drafted replies queued from reports, check-ins and videos.', 'cleo', '{}', 34),
  ('cleo.recovery_assist', 'Recovery assist', 'Recovery reads, pain reply drafts and program suggestions.', 'cleo', '{}', 35),
  ('cleo.competition', 'Competition intelligence', 'Meet forecasts, strategy and game plans.', 'cleo', '{}', 36),
  ('cleo.meetings', 'Meeting intelligence', 'Meeting briefs, transcripts and follow-ups.', 'cleo', '{}', 37),
  ('cleo.client_brief', 'Client brief', 'Cleo''s client brief and proactive insights.', 'cleo', '{}', 38),
  ('cleo.monitoring', 'Monitoring', 'Proactive monitoring and alerts across clients.', 'cleo', '{}', 39),
  ('coach.program_import', 'Import programs', 'Bring programs in from spreadsheets, documents, photos, text or links.', 'coaching', '{coach}', 50),
  ('coach.nutrition_import', 'Import nutrition plans', 'Bring meal plans in from files, photos, text or links.', 'coaching', '{coach}', 51),
  ('coach.custom_exercises', 'Custom exercises', 'Add exercises your business uses that the library doesn''t have.', 'coaching', '{coach}', 52)
ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label, description = EXCLUDED.description, area = EXCLUDED.area,
  sort_order = EXCLUDED.sort_order;

/**
 * Is this feature on for this login? The platform admin: always. Else the
 * most specific live grant (person, then their business, then its plan),
 * else the feature's default for their role (coach / client).
 */
CREATE OR REPLACE FUNCTION public.feature_enabled(_uid uuid, _key text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  f public.platform_features;
  v_org uuid;
  v_plan text;
  v boolean;
BEGIN
  IF _uid IS NULL THEN RETURN false; END IF;
  SELECT * INTO f FROM public.platform_features WHERE key = _key;
  IF NOT FOUND THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = _uid AND r.role = 'admin'::public.app_role) THEN
    RETURN true;
  END IF;
  SELECT g.enabled INTO v FROM public.platform_feature_grants g
   WHERE g.feature_key = _key AND g.user_id = _uid AND g.revoked_at IS NULL
     AND g.starts_at <= now() AND (g.ends_at IS NULL OR g.ends_at > now())
   ORDER BY g.created_at DESC LIMIT 1;
  IF FOUND THEN RETURN v; END IF;
  v_org := public.coach_org_id(_uid);
  IF v_org IS NULL THEN
    SELECT c.org_id INTO v_org FROM public.clients c WHERE c.user_id = _uid ORDER BY c.created_at LIMIT 1;
  END IF;
  IF v_org IS NOT NULL THEN
    SELECT g.enabled INTO v FROM public.platform_feature_grants g
     WHERE g.feature_key = _key AND g.org_id = v_org AND g.revoked_at IS NULL
       AND g.starts_at <= now() AND (g.ends_at IS NULL OR g.ends_at > now())
     ORDER BY g.created_at DESC LIMIT 1;
    IF FOUND THEN RETURN v; END IF;
    SELECT o.plan_key INTO v_plan FROM public.organizations o WHERE o.id = v_org;
    IF v_plan IS NOT NULL THEN
      SELECT g.enabled INTO v FROM public.platform_feature_grants g
       WHERE g.feature_key = _key AND g.plan_key = v_plan AND g.revoked_at IS NULL
         AND g.starts_at <= now() AND (g.ends_at IS NULL OR g.ends_at > now())
       ORDER BY g.created_at DESC LIMIT 1;
      IF FOUND THEN RETURN v; END IF;
    END IF;
  END IF;
  RETURN ('coach' = ANY (f.default_roles)
          AND EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = _uid AND r.role = 'coach'::public.app_role)
          AND EXISTS (SELECT 1 FROM public.coaches co WHERE co.user_id = _uid AND co.status = 'Active' AND NOT coalesce(co.archived, false)))
      OR ('client' = ANY (f.default_roles)
          AND EXISTS (SELECT 1 FROM public.clients c WHERE c.user_id = _uid));
END $$;

/** The signed-in person's version (with their two-step sign-in, as has_role does). */
CREATE OR REPLACE FUNCTION public.feature_on(_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.feature_enabled(auth.uid(), _key) AND public.caller_mfa_ok(auth.uid())
$$;

/** Every feature key that's on for the signed-in person. */
CREATE OR REPLACE FUNCTION public.my_features()
RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT f.key FROM public.platform_features f
   WHERE public.feature_enabled(auth.uid(), f.key) AND public.caller_mfa_ok(auth.uid())
$$;

/** (admin) Grant, deny or take back a feature for a person, a business or a plan. */
CREATE OR REPLACE FUNCTION public.admin_feature_grant(
  _key text, _user uuid DEFAULT NULL, _org uuid DEFAULT NULL, _plan text DEFAULT NULL,
  _enabled boolean DEFAULT true, _ends_at timestamptz DEFAULT NULL, _note text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF num_nonnulls(_user, _org, nullif(btrim(coalesce(_plan, '')), '')) <> 1 THEN
    RAISE EXCEPTION 'Name one person, business or plan' USING ERRCODE = '22023';
  END IF;
  UPDATE public.platform_feature_grants SET revoked_at = now()
   WHERE feature_key = _key AND revoked_at IS NULL
     AND user_id IS NOT DISTINCT FROM _user AND org_id IS NOT DISTINCT FROM _org
     AND plan_key IS NOT DISTINCT FROM nullif(btrim(coalesce(_plan, '')), '');
  INSERT INTO public.platform_feature_grants (feature_key, user_id, org_id, plan_key, enabled, ends_at, granted_by, note)
  VALUES (_key, _user, _org, nullif(btrim(coalesce(_plan, '')), ''), _enabled, _ends_at, auth.uid(), left(_note, 300))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.admin_feature_revoke(_grant uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  UPDATE public.platform_feature_grants SET revoked_at = now() WHERE id = _grant AND revoked_at IS NULL;
END $$;

-- Cleo: a coach's assist.* keys follow cleo.recovery_assist; Cleo chat also opens with cleo.chat.
CREATE OR REPLACE FUNCTION public.cleo_has_feature(_uid uuid, _key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH f AS (SELECT level FROM public.cleo_features WHERE key = _key),
  who AS (
    SELECT
      _uid IS NOT NULL AND EXISTS (SELECT 1 FROM public.business_owners b WHERE b.user_id = _uid) AS owner,
      _uid IS NOT NULL AND EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = _uid AND r.role = 'admin'::public.app_role) AS admin,
      _uid IS NOT NULL AND EXISTS (
          SELECT 1 FROM public.user_roles r
            JOIN public.coaches co ON co.user_id = r.user_id
           WHERE r.user_id = _uid AND r.role = 'coach'::public.app_role
             AND co.status = 'Active' AND NOT coalesce(co.archived, false)
        ) AS coach
  )
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM f) THEN false
    WHEN (SELECT owner FROM who) THEN true
    WHEN (SELECT level FROM f) = 'owner' THEN false
    WHEN NOT ((SELECT admin FROM who) OR (SELECT coach FROM who)) THEN false
    WHEN (SELECT level FROM f) = 'assist' THEN (SELECT admin FROM who) OR public.feature_enabled(_uid, 'cleo.recovery_assist')
    ELSE EXISTS (
      SELECT 1 FROM public.cleo_entitlement_grants g
       WHERE g.user_id = _uid AND g.feature_key = _key AND g.revoked_at IS NULL
         AND g.starts_at <= now() AND (g.expires_at IS NULL OR g.expires_at > now())
    )
  END
$$;

CREATE OR REPLACE FUNCTION public.cleo_allowed()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN false
    WHEN public.has_role(auth.uid(), 'admin'::public.app_role) THEN true
    WHEN public.is_admin_viewer() THEN (public.cleo_access_settings() ->> 'finance')::boolean
    WHEN public.has_role(auth.uid(), 'coach'::public.app_role) THEN
      (public.is_jf_coach(auth.uid()) AND coalesce((public.cleo_access_settings() ->> 'coach')::boolean, false))
      OR public.feature_enabled(auth.uid(), 'cleo.chat')
    ELSE false
  END
$$;

-- ─────────────────────── 6. Test accounts ───────────────────────
CREATE TABLE IF NOT EXISTS public.test_accounts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('client', 'member', 'coach', 'team_owner')),
  origin text NOT NULL DEFAULT 'admin' CHECK (origin IN ('ai', 'admin')),
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  persona jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  seeded_at timestamptz,
  archived_at timestamptz
);
ALTER TABLE public.test_accounts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admin reads test accounts" ON public.test_accounts;
CREATE POLICY "Admin reads test accounts" ON public.test_accounts FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));

ALTER TABLE public.virtual_accounts ADD COLUMN IF NOT EXISTS converted_at timestamptz;

/** A test login: a reserved test domain (never a live virtual account), or a test account. */
CREATE OR REPLACE FUNCTION public.is_test_login(_uid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.test_accounts t WHERE t.user_id = _uid)
      OR coalesce((
    SELECT (lower(split_part(u.email, '@', 2)) IN ('example.com', 'example.org', 'example.net')
            OR lower(u.email) ~ '\.(test|example|invalid|localhost)$')
           AND NOT EXISTS (SELECT 1 FROM public.virtual_accounts v WHERE v.user_id = u.id AND v.converted_at IS NULL)
      FROM auth.users u
     WHERE u.id = _uid
  ), false)
$$;

/**
 * Any synthetic account: a test login, an account classed test/sandbox, or a
 * virtual account. App Review demo accounts (class 'demo') are left out on
 * purpose: reviewers must be able to use Crew as a member would.
 */
CREATE OR REPLACE FUNCTION public.is_synthetic_user(_uid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT _uid IS NOT NULL AND (
    public.is_test_login(_uid)
    OR EXISTS (SELECT 1 FROM public.account_classifications a WHERE a.user_id = _uid AND a.class IN ('test', 'sandbox'))
    OR EXISTS (SELECT 1 FROM public.virtual_accounts v WHERE v.user_id = _uid))
$$;

/** The synthetic accounts (as a set, for policies and Crew reads). */
CREATE OR REPLACE FUNCTION public.synthetic_user_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT t.user_id FROM public.test_accounts t
  UNION SELECT a.user_id FROM public.account_classifications a WHERE a.class IN ('test', 'sandbox')
  UNION SELECT v.user_id FROM public.virtual_accounts v WHERE v.converted_at IS NOT NULL
$$;

/** Is this login staff who may see across the line (admin or a JF Effect coach)? No two-step check: identity only. */
CREATE OR REPLACE FUNCTION public._sees_synthetic(_uid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT _uid IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = _uid AND r.role = 'admin'::public.app_role)
    OR public.is_jf_coach(_uid)
    OR public.is_synthetic_user(_uid))
$$;

-- Crew: synthetic accounts are hidden from real members (both ways stay visible to staff and to other test accounts).
CREATE OR REPLACE FUNCTION public.community_blocked_authors()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH me AS (SELECT public.community_main_account(auth.uid()) AS id),
  mine AS (SELECT me.id FROM me UNION SELECT cp.user_id FROM public.community_profiles cp, me WHERE cp.same_person_as = me.id),
  other AS (
    SELECT public.community_main_account(b.blocked_user_id) AS id FROM public.chat_user_blocks b WHERE b.user_id IN (SELECT id FROM mine)
    UNION
    SELECT public.community_main_account(b.user_id) FROM public.chat_user_blocks b WHERE b.blocked_user_id IN (SELECT id FROM mine)
    UNION
    SELECT d.user_id FROM public.account_deletions d
     WHERE d.status IN ('pending', 'deleted') AND d.user_id IS NOT NULL AND d.user_id NOT IN (SELECT id FROM mine)
    UNION
    SELECT c.user_id FROM public.clients c
     WHERE c.status = 'Deactivated' AND c.user_id IS NOT NULL AND c.user_id NOT IN (SELECT id FROM mine))
  SELECT o.id FROM other o WHERE NOT public.community_is_coach(o.id)
  UNION
  SELECT cp.user_id FROM public.community_profiles cp JOIN other o ON cp.same_person_as = o.id WHERE NOT public.community_is_coach(o.id)
  UNION
  SELECT s.id FROM public.synthetic_user_ids() AS s(id)
   WHERE NOT public._sees_synthetic(auth.uid()) AND s.id NOT IN (SELECT id FROM mine)
$$;

/** (internal) Would this interaction cross between a synthetic account and a real member? Staff are never "real members" here. */
CREATE OR REPLACE FUNCTION public._crosses_synthetic_line(_actor uuid, _target uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT _actor IS NOT NULL AND _target IS NOT NULL AND _actor <> _target
     AND public.is_synthetic_user(_actor) IS DISTINCT FROM public.is_synthetic_user(_target)
     AND NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id IN (_actor, _target)
                      AND r.role IN ('admin'::public.app_role, 'coach'::public.app_role, 'finance'::public.app_role))
$$;

CREATE OR REPLACE FUNCTION public.tg_synthetic_isolation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  actor uuid;
  target uuid;
BEGIN
  IF TG_TABLE_NAME = 'community_reactions' OR TG_TABLE_NAME = 'community_comment_likes' THEN
    actor := NEW.user_id;
    SELECT p.author_user_id INTO target FROM public.community_posts p WHERE p.id = NEW.post_id;
  ELSIF TG_TABLE_NAME = 'community_comments' THEN
    actor := NEW.author_user_id;
    SELECT p.author_user_id INTO target FROM public.community_posts p WHERE p.id = NEW.post_id;
    IF NEW.reply_to_user_id IS NOT NULL AND public._crosses_synthetic_line(actor, NEW.reply_to_user_id) THEN
      RAISE EXCEPTION 'Test accounts can''t interact with members' USING ERRCODE = '42501', HINT = 'synthetic_isolation';
    END IF;
  ELSIF TG_TABLE_NAME = 'community_follows' THEN
    actor := NEW.follower_id; target := NEW.followee_id;
  ELSIF TG_TABLE_NAME = 'community_follow_requests' THEN
    actor := NEW.requester_id; target := NEW.target_id;
  ELSIF TG_TABLE_NAME = 'community_close_friends' THEN
    actor := NEW.owner_id; target := NEW.friend_id;
  ELSIF TG_TABLE_NAME = 'community_post_sends' THEN
    actor := NEW.sender_id; target := NEW.target_user_id;
  ELSIF TG_TABLE_NAME = 'chat_group_members' THEN
    -- a member-made chat (direct / crew) may not mix synthetic accounts and real members
    IF EXISTS (SELECT 1 FROM public.chat_groups g WHERE g.id = NEW.group_id AND g.kind IN ('direct', 'crew')) THEN
      IF EXISTS (SELECT 1 FROM public.chat_group_members m
                  WHERE m.group_id = NEW.group_id AND m.user_id <> NEW.user_id
                    AND public._crosses_synthetic_line(NEW.user_id, m.user_id)) THEN
        RAISE EXCEPTION 'Test accounts can''t message members' USING ERRCODE = '42501', HINT = 'synthetic_isolation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF public._crosses_synthetic_line(actor, target) THEN
    RAISE EXCEPTION 'Test accounts can''t interact with members' USING ERRCODE = '42501', HINT = 'synthetic_isolation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.tg_synthetic_isolation() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['community_reactions', 'community_comment_likes', 'community_comments', 'community_follows',
                           'community_follow_requests', 'community_close_friends', 'community_post_sends', 'chat_group_members']
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS synthetic_isolation ON public.%I', t);
      EXECUTE format('CREATE TRIGGER synthetic_isolation BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.tg_synthetic_isolation()', t);
    END IF;
  END LOOP;
END $$;

-- ─────────────── 7. A client follows their primary coach's business ───────────────
CREATE OR REPLACE FUNCTION public.tg_clients_org_follows_coach()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_coach_org uuid;
  v_coach_user uuid;
  v_actor uuid := auth.uid();
  v_admin boolean := v_actor IS NULL OR EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = v_actor AND r.role = 'admin'::public.app_role);
BEGIN
  IF NEW.assigned_coach_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.assigned_coach_id IS DISTINCT FROM OLD.assigned_coach_id) THEN
    SELECT co.org_id, co.user_id INTO v_coach_org, v_coach_user FROM public.coaches co WHERE co.id = NEW.assigned_coach_id;
    IF v_coach_org IS NOT NULL THEN NEW.org_id := v_coach_org; END IF;
    -- a synthetic client and a real coach (or the other way) never meet, unless the coach is the platform admin
    IF v_coach_user IS NOT NULL AND NEW.user_id IS NOT NULL
       AND public.is_synthetic_user(NEW.user_id) IS DISTINCT FROM public.is_synthetic_user(v_coach_user)
       AND NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = v_coach_user AND r.role = 'admin'::public.app_role) THEN
      RAISE EXCEPTION 'Test accounts and real accounts can''t be coached together' USING ERRCODE = '42501', HINT = 'synthetic_isolation';
    END IF;
  END IF;
  IF NEW.org_id IS NULL THEN NEW.org_id := public.jf_org_id(); END IF;
  IF TG_OP = 'UPDATE' AND NEW.org_id IS DISTINCT FROM OLD.org_id AND NOT v_admin THEN
    RAISE EXCEPTION 'Only the platform admin moves a client to another business' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.tg_clients_org_follows_coach() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS clients_org_follows_coach ON public.clients;
CREATE TRIGGER clients_org_follows_coach BEFORE INSERT OR UPDATE OF assigned_coach_id, org_id ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.tg_clients_org_follows_coach();

-- ─────────────────────── 8. Business management ───────────────────────
/** (admin) Create a coaching business (solo or team) owned by a login that already exists. */
CREATE OR REPLACE FUNCTION public.admin_business_create(_name text, _owner uuid, _is_test boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_org uuid; v_slug text;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF _owner IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = _owner) THEN
    RAISE EXCEPTION 'Owner not found' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = _owner AND r.role = 'admin') THEN
    RAISE EXCEPTION 'The platform admin can''t own another business' USING ERRCODE = '22023';
  END IF;
  v_slug := left(trim(both '-' from regexp_replace(lower(coalesce(_name, '')), '[^a-z0-9]+', '-', 'g')), 50);
  IF length(v_slug) < 3 THEN v_slug := 'coaching'; END IF;
  v_slug := v_slug || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
  INSERT INTO public.organizations (kind, name, slug, owner_user_id, is_test, created_by)
  VALUES ('coaching', left(btrim(_name), 120), v_slug, _owner, coalesce(_is_test, false), auth.uid())
  RETURNING id INTO v_org;
  PERFORM public._org_audit(v_org, 'organization.created', 'organization', v_org, 'Business created', '{}'::jsonb);
  RETURN v_org;
END $$;

/** (business) Change a member's role or permissions. Owner role is fixed to the business owner. */
CREATE OR REPLACE FUNCTION public.org_member_set(_org uuid, _user uuid, _role text DEFAULT NULL, _permissions jsonb DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE cur public.organization_members; v_owner uuid;
BEGIN
  IF NOT public.has_org_permission(_org, 'members.manage') THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  IF _org = public.jf_org_id() THEN RAISE EXCEPTION 'JF Effect''s team is managed from Team' USING ERRCODE = '22023'; END IF;
  SELECT * INTO cur FROM public.organization_members WHERE org_id = _org AND user_id = _user AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'Not a member' USING ERRCODE = '22023'; END IF;
  SELECT owner_user_id INTO v_owner FROM public.organizations WHERE id = _org;
  IF _role IS NOT NULL THEN
    IF _role NOT IN ('admin', 'coach') THEN RAISE EXCEPTION 'Role must be admin or coach' USING ERRCODE = '22023'; END IF;
    IF _user = v_owner THEN RAISE EXCEPTION 'The owner stays owner' USING ERRCODE = '22023'; END IF;
    UPDATE public.organization_members SET role = _role, updated_at = now() WHERE org_id = _org AND user_id = _user;
    PERFORM public._org_audit(_org, 'member.role_changed', 'member', _user, 'Role changed to ' || _role,
      jsonb_build_object('from', cur.role, 'to', _role));
  END IF;
  IF _permissions IS NOT NULL THEN
    IF _user = v_owner THEN RAISE EXCEPTION 'The owner has every permission' USING ERRCODE = '22023'; END IF;
    UPDATE public.organization_members
       SET permissions = (SELECT coalesce(jsonb_object_agg(k, v), '{}'::jsonb) FROM jsonb_each(_permissions) e(k, v)
                           WHERE k IN ('clients.view_all', 'clients.manage', 'clients.invite', 'members.manage',
                                       'templates.manage', 'settings.manage') AND jsonb_typeof(v) = 'boolean'),
           updated_at = now()
     WHERE org_id = _org AND user_id = _user;
    PERFORM public._org_audit(_org, 'member.permissions_changed', 'member', _user, 'Permissions changed', _permissions);
  END IF;
END $$;

/** (business) Move a client to another coach in the same business (the platform admin: any business). History stays with the client. */
CREATE OR REPLACE FUNCTION public.org_transfer_client(_client uuid, _to_coach uuid, _keep_previous_as_additional boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c public.clients; v_to public.coaches; v_from uuid; v_admin boolean := public.has_role(auth.uid(), 'admin');
BEGIN
  SELECT * INTO c FROM public.clients WHERE id = _client;
  IF NOT FOUND THEN RAISE EXCEPTION 'Client not found' USING ERRCODE = '22023'; END IF;
  SELECT * INTO v_to FROM public.coaches WHERE id = _to_coach AND status = 'Active' AND NOT coalesce(archived, false);
  IF NOT FOUND THEN RAISE EXCEPTION 'That coach isn''t active' USING ERRCODE = '22023'; END IF;
  IF NOT v_admin THEN
    IF NOT public.has_org_permission(c.org_id, 'clients.manage') OR v_to.org_id <> c.org_id THEN
      RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
    END IF;
  END IF;
  v_from := c.assigned_coach_id;
  IF v_from IS NOT DISTINCT FROM _to_coach THEN RETURN; END IF;
  UPDATE public.clients SET assigned_coach_id = _to_coach, updated_at = now() WHERE id = _client;
  DELETE FROM public.client_coaches WHERE client_id = _client AND coach_id = _to_coach;
  IF _keep_previous_as_additional AND v_from IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.coaches WHERE id = v_from AND org_id = v_to.org_id) THEN
    INSERT INTO public.client_coaches (client_id, coach_id, added_by) VALUES (_client, v_from, auth.uid())
    ON CONFLICT DO NOTHING;
  END IF;
  PERFORM public._org_audit(v_to.org_id, 'client.transferred', 'client', _client, 'Client moved to another coach',
    jsonb_build_object('from_coach', v_from, 'to_coach', _to_coach));
END $$;

/** (business) Add or remove an additional coach on a client (same business). */
CREATE OR REPLACE FUNCTION public.org_client_coach_set(_client uuid, _coach uuid, _on boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c public.clients; v_co public.coaches; v_admin boolean := public.has_role(auth.uid(), 'admin');
BEGIN
  SELECT * INTO c FROM public.clients WHERE id = _client;
  IF NOT FOUND THEN RAISE EXCEPTION 'Client not found' USING ERRCODE = '22023'; END IF;
  SELECT * INTO v_co FROM public.coaches WHERE id = _coach;
  IF NOT FOUND THEN RAISE EXCEPTION 'Coach not found' USING ERRCODE = '22023'; END IF;
  IF v_co.org_id <> c.org_id THEN RAISE EXCEPTION 'That coach is in another business' USING ERRCODE = '22023'; END IF;
  IF NOT v_admin AND NOT public.has_org_permission(c.org_id, 'clients.manage') THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF _on THEN
    IF c.assigned_coach_id = _coach THEN RETURN; END IF;
    IF v_co.status <> 'Active' OR coalesce(v_co.archived, false) THEN RAISE EXCEPTION 'That coach isn''t active' USING ERRCODE = '22023'; END IF;
    INSERT INTO public.client_coaches (client_id, coach_id, added_by) VALUES (_client, _coach, auth.uid()) ON CONFLICT DO NOTHING;
    PERFORM public._org_audit(c.org_id, 'client.coach_added', 'client', _client, 'Additional coach added', jsonb_build_object('coach', _coach));
  ELSE
    DELETE FROM public.client_coaches WHERE client_id = _client AND coach_id = _coach;
    PERFORM public._org_audit(c.org_id, 'client.coach_removed', 'client', _client, 'Additional coach removed', jsonb_build_object('coach', _coach));
  END IF;
END $$;

/** The signed-in coach's business and what they may do in it (for the app's shell). */
CREATE OR REPLACE FUNCTION public.my_business()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT CASE WHEN o.id IS NULL THEN NULL ELSE jsonb_build_object(
    'org_id', o.id, 'name', o.name, 'kind', o.kind, 'is_test', o.is_test, 'plan_key', o.plan_key,
    'role', m.role, 'coach_id', co.id,
    'members', (SELECT count(*) FROM public.organization_members x WHERE x.org_id = o.id AND x.status = 'active'),
    'permissions', (SELECT jsonb_object_agg(k, public.has_org_permission_for(auth.uid(), o.id, k))
                      FROM unnest(ARRAY['clients.view_all', 'clients.manage', 'clients.invite', 'members.manage',
                                        'templates.manage', 'settings.manage']) k),
    'onboarded_at', co.onboarded_at)
  END
  FROM (SELECT public.coach_org_id(auth.uid()) AS id) x0
  LEFT JOIN public.organizations o ON o.id = x0.id
  LEFT JOIN public.organization_members m ON m.org_id = o.id AND m.user_id = auth.uid()
  LEFT JOIN public.coaches co ON co.user_id = auth.uid() AND co.org_id = o.id AND co.status = 'Active' AND NOT coalesce(co.archived, false)
$$;

-- ─────────────────────── 9. Grants ───────────────────────
REVOKE ALL ON FUNCTION public.coach_org_id(uuid), public.is_jf_coach(uuid), public.is_jf_coach_role(uuid),
  public.has_org_permission_for(uuid, uuid, text), public.org_ids_with_all_clients(uuid), public._coach_reaches(uuid, uuid),
  public.feature_enabled(uuid, text), public.is_synthetic_user(uuid), public.synthetic_user_ids(),
  public._sees_synthetic(uuid), public._crosses_synthetic_line(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.coach_org_id(uuid), public.is_jf_coach(uuid), public.is_jf_coach_role(uuid),
  public.org_ids_with_all_clients(uuid), public._coach_reaches(uuid, uuid), public.feature_enabled(uuid, text),
  public.is_synthetic_user(uuid), public.synthetic_user_ids(), public._sees_synthetic(uuid),
  public._crosses_synthetic_line(uuid, uuid), public.has_org_permission_for(uuid, uuid, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.feature_on(text), public.my_features(), public.has_org_permission(uuid, text),
  public.my_business(), public.admin_feature_grant(text, uuid, uuid, text, boolean, timestamptz, text),
  public.admin_feature_revoke(uuid), public.admin_business_create(text, uuid, boolean),
  public.org_member_set(uuid, uuid, text, jsonb), public.org_transfer_client(uuid, uuid, boolean),
  public.org_client_coach_set(uuid, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.feature_on(text), public.my_features(), public.has_org_permission(uuid, text),
  public.my_business(), public.admin_feature_grant(text, uuid, uuid, text, boolean, timestamptz, text),
  public.admin_feature_revoke(uuid), public.admin_business_create(text, uuid, boolean),
  public.org_member_set(uuid, uuid, text, jsonb), public.org_transfer_client(uuid, uuid, boolean),
  public.org_client_coach_set(uuid, uuid, boolean) TO authenticated, service_role;
GRANT SELECT ON public.platform_features TO authenticated;
GRANT SELECT ON public.platform_feature_grants, public.test_accounts, public.client_coaches, public.organizations TO authenticated;
GRANT ALL ON public.platform_features, public.platform_feature_grants, public.test_accounts, public.client_coaches TO service_role;

-- The likes automation is retired (the virtual accounts become test accounts).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'virtual-accounts-tick';
  END IF;
END $$;
