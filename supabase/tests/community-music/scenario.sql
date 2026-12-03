-- Run with ON_ERROR_STOP on a disposable local test database, never production.
INSERT INTO auth.users(id) VALUES
 ('00000000-0000-0000-0000-000000000001'), ('00000000-0000-0000-0000-000000000002'),
 ('00000000-0000-0000-0000-000000000003'), ('00000000-0000-0000-0000-000000000004');
INSERT INTO public.music_test_accounts(id,is_admin,crew) VALUES
 ('00000000-0000-0000-0000-000000000001',true,true),
 ('00000000-0000-0000-0000-000000000002',false,true),
 ('00000000-0000-0000-0000-000000000003',false,true),
 ('00000000-0000-0000-0000-000000000004',false,false);
INSERT INTO public.community_posts(id,author_user_id,visibility) VALUES
 ('10000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','private'),
 ('10000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000002','community'),
 ('10000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000003','community');
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
INSERT INTO public.community_music_tracks(id,slug,title,artist,asset_key,duration,preview_start,intensity,sha256)
VALUES ('20000000-0000-0000-0000-000000000001','test-track','Test track','Test artist','originals/test.m4a',80,10,3,repeat('a',64));
DO $$
BEGIN
  BEGIN
    UPDATE public.community_music_tracks SET status='approved', rights_in_app=true, rights_social_posts=true, license_name='CC0',license_evidence='source evidence';
    RAISE EXCEPTION 'ASSERT unuploaded track approved';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
INSERT INTO storage.objects(bucket_id,name) VALUES ('community-music','originals/test.m4a');
DO $$
BEGIN
  BEGIN
    UPDATE public.community_music_tracks SET status='approved';
    RAISE EXCEPTION 'ASSERT unlicensed track approved';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
UPDATE public.community_music_tracks SET status='approved', rights_in_app=true, rights_social_posts=true,license_name='CC0',license_evidence='source evidence';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.community_music_tracks WHERE status='approved' AND approved_by=auth.uid()) THEN
    RAISE EXCEPTION 'ASSERT approval attribution missing';
  END IF;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',false);
DO $$
DECLARE cat jsonb;
BEGIN
  cat := public.community_music_catalog();
  IF jsonb_array_length(cat) <> 1 OR cat->0 ? 'license_evidence' THEN RAISE EXCEPTION 'ASSERT catalog projection'; END IF;
  IF EXISTS (SELECT 1 FROM public.community_music_tracks) THEN RAISE EXCEPTION 'ASSERT athlete saw raw catalog'; END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id='community-music') THEN RAISE EXCEPTION 'ASSERT approved music not readable'; END IF;
  BEGIN
    INSERT INTO storage.objects(bucket_id,name) VALUES ('community-music','unauthorized.m4a');
    RAISE EXCEPTION 'ASSERT athlete uploaded catalog music';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF (public.community_music_get_preferences()->>'auto_attach')::boolean THEN RAISE EXCEPTION 'ASSERT automatic attachment defaults on'; END IF;
  PERFORM public.community_music_set_preferences(_auto_attach=>true,_muted=>false,_genres=>ARRAY['phonk']);
  PERFORM public.community_music_save('20000000-0000-0000-0000-000000000001',true);
  IF NOT (public.community_music_catalog()->0->>'saved')::boolean THEN RAISE EXCEPTION 'ASSERT save failed'; END IF;
  PERFORM public.community_music_set_post('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',12,0.4,0.8);
  PERFORM public.community_music_set_post('10000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000001',10,0.5,1);
  BEGIN
    PERFORM public.community_music_set_post('10000000-0000-0000-0000-000000000003','20000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'ASSERT athlete modified another post';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.community_music_set_post('10000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000001',99,0.5,1);
    RAISE EXCEPTION 'ASSERT invalid clip start accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM public.community_music_set_post('10000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000001',0,2,1);
    RAISE EXCEPTION 'ASSERT invalid volume accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM public.community_music_admin_usage();
    RAISE EXCEPTION 'ASSERT athlete saw catalog analytics';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000003',false);
DO $$
DECLARE items jsonb;
BEGIN
  IF (public.community_music_catalog()->0->>'saved')::boolean THEN RAISE EXCEPTION 'ASSERT saved state leaked'; END IF;
  IF (public.community_music_get_preferences()->>'auto_attach')::boolean THEN RAISE EXCEPTION 'ASSERT preferences leaked'; END IF;
  items := public.community_music_for_posts(ARRAY['10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002']::uuid[]);
  IF jsonb_array_length(items) <> 1 OR items->0->>'post_id' <> '10000000-0000-0000-0000-000000000002' THEN RAISE EXCEPTION 'ASSERT private post music leaked'; END IF;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000004',false);
DO $$
BEGIN
  BEGIN
    PERFORM public.community_music_catalog();
    RAISE EXCEPTION 'ASSERT nonmember read catalog';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id='community-music') THEN RAISE EXCEPTION 'ASSERT nonmember read music asset'; END IF;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
DO $$
BEGIN
  IF (public.community_music_admin_usage()->0->>'posts')::int <> 2 OR (public.community_music_admin_usage()->0->>'saves')::int <> 1 THEN RAISE EXCEPTION 'ASSERT usage counts'; END IF;
END $$;
UPDATE public.community_music_tracks SET status='revoked';
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',false);
DO $$
BEGIN
  IF public.community_music_catalog() <> '[]'::jsonb THEN RAISE EXCEPTION 'ASSERT revoked catalog entry visible'; END IF;
  IF public.community_music_for_posts(ARRAY['10000000-0000-0000-0000-000000000002']::uuid[]) <> '[]'::jsonb THEN RAISE EXCEPTION 'ASSERT revoked post music visible'; END IF;
  IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id='community-music') THEN RAISE EXCEPTION 'ASSERT revoked asset readable'; END IF;
  BEGIN
    PERFORM public.community_music_set_post('10000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'ASSERT revoked track attached';
  EXCEPTION WHEN check_violation THEN NULL; END;
  PERFORM public.community_music_set_post('10000000-0000-0000-0000-000000000002',NULL);
END $$;
RESET ROLE;
SELECT 'ok: music catalog, approvals, permissions, visibility, preferences, clip controls, usage and revocation' AS result;
