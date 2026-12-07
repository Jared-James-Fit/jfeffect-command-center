\set ON_ERROR_STOP 1
-- Extend the existing organization test fixture with the roster columns and
-- a minimal prepare_account stand-in. The actual prepare_account migration is
-- separately exercised by the account-onboarding test suite.
ALTER TABLE profiles ADD COLUMN avatar_url text;
ALTER TABLE coaches ADD COLUMN profile_picture_url text;
ALTER TABLE clients ADD COLUMN archived boolean NOT NULL DEFAULT false,
  ADD COLUMN service_tier text NOT NULL DEFAULT 'coaching',
  ADD COLUMN status text NOT NULL DEFAULT 'Active',
  ADD COLUMN email text, ADD COLUMN phone text, ADD COLUMN onboarding jsonb;
UPDATE clients SET service_tier='self_serve', status='Member' WHERE user_id IS NOT NULL;
CREATE FUNCTION public.prepare_account(_kind text,_fields jsonb,_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE cid uuid;
BEGIN
  IF _kind <> 'client' THEN RAISE EXCEPTION 'Unexpected kind'; END IF;
  SELECT id INTO cid FROM clients WHERE id=(_fields->>'id')::uuid
    OR (email IS NOT NULL AND email=_fields->>'email');
  IF cid IS NOT NULL THEN RETURN jsonb_build_object('kind','client','id',cid,'existing',true); END IF;
  cid := (_fields->>'id')::uuid;
  INSERT INTO clients(id,full_name,email,phone,assigned_coach_id,onboarding)
    VALUES(cid,_fields->>'name',_fields->>'email',_fields->>'phone',(_fields->>'coachId')::uuid,jsonb_build_object('createdBy',_actor));
  RETURN jsonb_build_object('kind','client','id',cid,'existing',false);
END $$;
REVOKE ALL ON FUNCTION public.prepare_account(text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_account(text,jsonb,uuid) TO service_role;
