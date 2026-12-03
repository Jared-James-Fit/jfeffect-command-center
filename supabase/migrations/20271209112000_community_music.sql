-- Catalog music is intentionally separate from existing community voice memos.
-- No track is seeded/approved by this migration. Upload and rights review come first.
CREATE TABLE public.community_music_tracks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  artist text NOT NULL CHECK (length(btrim(artist)) BETWEEN 1 AND 120),
  asset_key text NOT NULL UNIQUE CHECK (asset_key ~ '^[a-zA-Z0-9/_-]+[.]m4a$'),
  duration double precision NOT NULL CHECK (duration > 1 AND duration <= 600),
  preview_start double precision NOT NULL DEFAULT 0 CHECK (preview_start >= 0 AND preview_start <= duration - 1),
  genres text[] NOT NULL DEFAULT '{}',
  moods text[] NOT NULL DEFAULT '{}',
  categories text[] NOT NULL DEFAULT '{}',
  intensity integer NOT NULL CHECK (intensity BETWEEN 1 AND 5),
  bpm integer CHECK (bpm BETWEEN 30 AND 300),
  musical_key text,
  description text,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  license_name text,
  license_evidence text,
  rights_in_app boolean NOT NULL DEFAULT false,
  rights_social_posts boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','revoked')),
  approved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'approved' OR (
    rights_in_app AND rights_social_posts
    AND nullif(btrim(license_name), '') IS NOT NULL
    AND nullif(btrim(license_evidence), '') IS NOT NULL
    AND approved_at IS NOT NULL
  )),
  CHECK (genres <@ ARRAY['phonk','trap','drill','hip_hop','boom_bap','cinematic','lofi','house','techno','synthwave','hardstyle','edm','pop','rnb','rock','ambient','other']::text[]),
  CHECK (moods <@ ARRAY['aggressive','hype','dark','epic','focused','confident','uplifting','playful','nostalgic','chill','calm','emotional']::text[]),
  CHECK (categories <@ ARRAY['pr_attempt','competition','heavy_day','volume','cardio','warm_up','recovery','rehab','rest_day','lifestyle','cinematic_edit','transformation']::text[])
);
CREATE TABLE public.community_music_saved (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  track_id uuid NOT NULL REFERENCES public.community_music_tracks(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, track_id)
);
CREATE INDEX community_music_saved_track_idx ON public.community_music_saved(track_id);
CREATE TABLE public.community_music_preferences (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  auto_attach boolean NOT NULL DEFAULT false,
  muted boolean NOT NULL DEFAULT true,
  genres text[] NOT NULL DEFAULT '{}',
  moods text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (genres <@ ARRAY['phonk','trap','drill','hip_hop','boom_bap','cinematic','lofi','house','techno','synthwave','hardstyle','edm','pop','rnb','rock','ambient','other']::text[] AND cardinality(genres) <= 17),
  CHECK (moods <@ ARRAY['aggressive','hype','dark','epic','focused','confident','uplifting','playful','nostalgic','chill','calm','emotional']::text[] AND cardinality(moods) <= 12)
);
CREATE TABLE public.community_post_music (
  post_id uuid PRIMARY KEY REFERENCES public.community_posts(id) ON DELETE CASCADE,
  track_id uuid NOT NULL REFERENCES public.community_music_tracks(id) ON DELETE RESTRICT,
  start_seconds double precision NOT NULL DEFAULT 0 CHECK (start_seconds >= 0 AND start_seconds <= 600),
  volume double precision NOT NULL DEFAULT 0.5 CHECK (volume BETWEEN 0 AND 1),
  original_volume double precision NOT NULL DEFAULT 1 CHECK (original_volume BETWEEN 0 AND 1),
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','cleo')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX community_post_music_track_idx ON public.community_post_music(track_id);
ALTER TABLE public.community_music_tracks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_music_saved ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_music_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_post_music ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.community_music_tracks, public.community_music_saved,
  public.community_music_preferences, public.community_post_music FROM PUBLIC, anon, authenticated;
-- Admin catalog management only; athlete state and associations are RPC-only.
GRANT SELECT, INSERT, UPDATE ON public.community_music_tracks TO authenticated;
GRANT ALL ON public.community_music_tracks, public.community_music_saved,
  public.community_music_preferences, public.community_post_music TO service_role;
CREATE POLICY community_music_catalog_admin ON public.community_music_tracks
  FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

INSERT INTO storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
VALUES ('community-music','community-music',false,15728640,ARRAY['audio/mp4','audio/x-m4a','audio/aac'])
ON CONFLICT (id) DO NOTHING;

CREATE FUNCTION public.community_music_asset_allowed(_asset_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
  SELECT auth.uid() IS NOT NULL AND (
    public.has_role(auth.uid(), 'admin') OR
    (public.can_view_community() AND EXISTS (
      SELECT 1 FROM public.community_music_tracks t
      WHERE t.asset_key = _asset_key AND t.status = 'approved'
        AND t.rights_in_app AND t.rights_social_posts
    ))
  )
$$;
REVOKE ALL ON FUNCTION public.community_music_asset_allowed(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.community_music_asset_allowed(text) TO authenticated;
CREATE POLICY community_music_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'community-music' AND public.community_music_asset_allowed(name));
CREATE POLICY community_music_admin_upload ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'community-music' AND public.has_role(auth.uid(), 'admin'));
-- Assets are immutable: use a new object key for a new recording.
CREATE POLICY community_music_admin_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'community-music' AND public.has_role(auth.uid(), 'admin')
    AND NOT EXISTS (SELECT 1 FROM public.community_music_tracks t WHERE t.asset_key = name AND t.status = 'approved'));

CREATE FUNCTION public.community_music_track_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.asset_key, NEW.sha256, NEW.duration) IS DISTINCT FROM (OLD.asset_key, OLD.sha256, OLD.duration)
        AND EXISTS (SELECT 1 FROM public.community_post_music m WHERE m.track_id = OLD.id) THEN
      RAISE EXCEPTION 'Create a new catalog entry to replace an attached recording' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.status = 'approved' THEN
    IF NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'community-music' AND o.name = NEW.asset_key) THEN
      RAISE EXCEPTION 'Upload the verified recording before approval' USING ERRCODE = '23514';
    END IF;
    -- Changing evidence/recording details requires an explicit review transition.
    IF TG_OP = 'UPDATE' AND OLD.status = 'approved' AND
      (NEW.asset_key,NEW.sha256,NEW.duration,NEW.license_name,NEW.license_evidence)
      IS DISTINCT FROM (OLD.asset_key,OLD.sha256,OLD.duration,OLD.license_name,OLD.license_evidence) THEN
      RAISE EXCEPTION 'Return the recording to draft before changing its approved provenance' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'approved' THEN
      IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
        RAISE EXCEPTION 'Catalog approval requires an administrator' USING ERRCODE = '42501';
      END IF;
      NEW.approved_by := auth.uid();
      NEW.approved_at := now();
    ELSE
      NEW.approved_by := OLD.approved_by;
      NEW.approved_at := OLD.approved_at;
    END IF;
  ELSE
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.community_music_track_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER community_music_track_guard BEFORE INSERT OR UPDATE ON public.community_music_tracks
  FOR EACH ROW EXECUTE FUNCTION public.community_music_track_guard();

CREATE FUNCTION public.community_post_music_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
DECLARE t public.community_music_tracks%ROWTYPE;
BEGIN
  SELECT * INTO t FROM public.community_music_tracks
    WHERE id = NEW.track_id AND status = 'approved' AND rights_in_app AND rights_social_posts FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Music is unavailable' USING ERRCODE = '23514'; END IF;
  IF NEW.start_seconds > t.duration - 1 THEN RAISE EXCEPTION 'Clip start exceeds track duration' USING ERRCODE = '23514'; END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.community_post_music_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER community_post_music_guard BEFORE INSERT OR UPDATE ON public.community_post_music
  FOR EACH ROW EXECUTE FUNCTION public.community_post_music_guard();

CREATE FUNCTION public.community_music_track_json(t public.community_music_tracks, _saved boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path TO pg_catalog, public AS $$
 SELECT jsonb_build_object('id',t.id,'title',t.title,'artist',t.artist,'asset_key',t.asset_key,
    'duration',t.duration,'preview_start',t.preview_start,'genres',t.genres,'moods',t.moods,
    'categories',t.categories,'intensity',t.intensity,'saved',_saved)
$$;
REVOKE ALL ON FUNCTION public.community_music_track_json(public.community_music_tracks,boolean) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.community_music_catalog()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
DECLARE v_me uuid := public.community_main_account(auth.uid());
BEGIN
  IF auth.uid() IS NULL OR NOT public.can_view_community() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  RETURN coalesce((SELECT jsonb_agg(public.community_music_track_json(t, s.track_id IS NOT NULL) ORDER BY t.title,t.id)
    FROM public.community_music_tracks t LEFT JOIN public.community_music_saved s ON s.track_id=t.id AND s.user_id=v_me
    WHERE t.status='approved' AND t.rights_in_app AND t.rights_social_posts), '[]'::jsonb);
END
$$;

CREATE FUNCTION public.community_music_save(_track_id uuid, _on boolean DEFAULT true)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
DECLARE v_me uuid := public.community_main_account(auth.uid());
BEGIN
  IF auth.uid() IS NULL OR NOT public.can_view_community() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  IF _on IS TRUE THEN
    IF NOT EXISTS (SELECT 1 FROM public.community_music_tracks WHERE id=_track_id AND status='approved') THEN
      RAISE EXCEPTION 'Music is unavailable' USING ERRCODE = '23514';
    END IF;
    INSERT INTO public.community_music_saved(user_id,track_id) VALUES(v_me,_track_id) ON CONFLICT DO NOTHING;
    RETURN true;
  END IF;
  DELETE FROM public.community_music_saved WHERE user_id=v_me AND track_id=_track_id;
  RETURN false;
END
$$;

CREATE FUNCTION public.community_music_get_preferences()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
DECLARE v_me uuid := public.community_main_account(auth.uid());
BEGIN
  IF auth.uid() IS NULL OR NOT public.can_view_community() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  RETURN coalesce((SELECT to_jsonb(p) - 'user_id' - 'updated_at' FROM public.community_music_preferences p WHERE p.user_id=v_me),
    '{"enabled":true,"auto_attach":false,"muted":true,"genres":[],"moods":[]}'::jsonb);
END
$$;

CREATE FUNCTION public.community_music_set_preferences(_enabled boolean DEFAULT NULL, _auto_attach boolean DEFAULT NULL,
  _muted boolean DEFAULT NULL, _genres text[] DEFAULT NULL, _moods text[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
DECLARE v_me uuid := public.community_main_account(auth.uid());
DECLARE p public.community_music_preferences%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.can_view_community() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  INSERT INTO public.community_music_preferences(user_id,enabled,auto_attach,muted,genres,moods)
  VALUES(v_me,coalesce(_enabled,true),coalesce(_auto_attach,false),coalesce(_muted,true),coalesce(_genres,'{}'),coalesce(_moods,'{}'))
  ON CONFLICT (user_id) DO UPDATE SET enabled=coalesce(_enabled,community_music_preferences.enabled),
    auto_attach=coalesce(_auto_attach,community_music_preferences.auto_attach), muted=coalesce(_muted,community_music_preferences.muted),
    genres=coalesce(_genres,community_music_preferences.genres), moods=coalesce(_moods,community_music_preferences.moods), updated_at=now()
  RETURNING * INTO p;
  RETURN to_jsonb(p) - 'user_id' - 'updated_at';
END
$$;

CREATE FUNCTION public.community_music_for_posts(_post_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
DECLARE v_me uuid := public.community_main_account(auth.uid());
BEGIN
  IF auth.uid() IS NULL OR NOT public.can_view_community() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  IF cardinality(_post_ids) > 100 THEN RAISE EXCEPTION 'Too many post IDs' USING ERRCODE = '22023'; END IF;
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('post_id',m.post_id,'track',public.community_music_track_json(t,s.track_id IS NOT NULL),
    'start',m.start_seconds,'volume',m.volume,'original_volume',m.original_volume))
    FROM public.community_post_music m JOIN public.community_music_tracks t ON t.id=m.track_id
    LEFT JOIN public.community_music_saved s ON s.track_id=t.id AND s.user_id=v_me
    WHERE m.post_id=ANY(_post_ids) AND t.status='approved' AND public.community_saveable(m.post_id)), '[]'::jsonb);
END
$$;

CREATE FUNCTION public.community_music_set_post(_post_id uuid, _track_id uuid DEFAULT NULL, _start double precision DEFAULT 0,
  _volume double precision DEFAULT 0.5, _original_volume double precision DEFAULT 1)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
DECLARE v_me uuid := public.community_main_account(auth.uid());
BEGIN
  IF auth.uid() IS NULL OR NOT public.can_view_community() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  PERFORM 1 FROM public.community_posts p WHERE p.id=_post_id AND
    (p.author_user_id=auth.uid() OR public.community_main_account(p.author_user_id)=v_me) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  IF _track_id IS NULL THEN
    DELETE FROM public.community_post_music WHERE post_id=_post_id;
    RETURN NULL;
  END IF;
  INSERT INTO public.community_post_music(post_id,track_id,start_seconds,volume,original_volume,source)
  VALUES(_post_id,_track_id,_start,_volume,_original_volume,'manual')
  ON CONFLICT (post_id) DO UPDATE SET track_id=excluded.track_id,start_seconds=excluded.start_seconds,
    volume=excluded.volume,original_volume=excluded.original_volume,source='manual';
  RETURN public.community_music_for_posts(ARRAY[_post_id])->0;
END
$$;

CREATE FUNCTION public.community_music_admin_usage()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('track_id',t.id,'posts',coalesce(p.n,0),'cleo_posts',coalesce(p.cleo_n,0),'saves',coalesce(s.n,0)) ORDER BY coalesce(p.n,0) DESC,t.title)
    FROM public.community_music_tracks t
    LEFT JOIN (SELECT track_id,count(*) n,count(*) FILTER(WHERE source='cleo') cleo_n FROM public.community_post_music GROUP BY track_id) p ON p.track_id=t.id
    LEFT JOIN (SELECT track_id,count(*) n FROM public.community_music_saved GROUP BY track_id) s ON s.track_id=t.id), '[]'::jsonb);
END
$$;

REVOKE ALL ON FUNCTION public.community_music_catalog(), public.community_music_save(uuid,boolean),
  public.community_music_get_preferences(), public.community_music_set_preferences(boolean,boolean,boolean,text[],text[]),
  public.community_music_for_posts(uuid[]), public.community_music_set_post(uuid,uuid,double precision,double precision,double precision),
  public.community_music_admin_usage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.community_music_catalog(), public.community_music_save(uuid,boolean),
  public.community_music_get_preferences(), public.community_music_set_preferences(boolean,boolean,boolean,text[],text[]),
  public.community_music_for_posts(uuid[]), public.community_music_set_post(uuid,uuid,double precision,double precision,double precision),
  public.community_music_admin_usage() TO authenticated;
