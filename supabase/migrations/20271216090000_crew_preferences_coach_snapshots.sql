-- Crew preferences and Coach Snapshots: private preferences, explicitly public coach fields, and recipient-scoped inquiries.
-- No client assignment, subscription, private workout data or league scoring is changed.
CREATE TABLE IF NOT EXISTS public.crew_content_preferences (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  interests text[] NOT NULL DEFAULT '{}',
  content_types text[] NOT NULL DEFAULT '{}',
  confirmed_at timestamptz,
  remind_after timestamptz,
  learn_after timestamptz NOT NULL DEFAULT now(),
  enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS public.crew_coach_snapshots (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  locations text[] NOT NULL DEFAULT '{}',
  CHECK (cardinality(locations)<=10),
  specialties text[] NOT NULL DEFAULT '{}',
  services text[] NOT NULL DEFAULT '{}',
  introduction text NOT NULL DEFAULT '',
  credentials text NOT NULL DEFAULT '',
  accepting boolean NOT NULL DEFAULT false,
  published boolean NOT NULL DEFAULT false,
  setup_completed_at timestamptz,
  setup_remind_after timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.crew_coach_inquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  applicant_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  coach_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  coach_profile_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  group_id uuid REFERENCES public.chat_groups(id) ON DELETE CASCADE,
  client_id uuid REFERENCES public.clients(id) ON DELETE CASCADE,
  message_id uuid NOT NULL,
  service text NOT NULL,
  location text,
  created_at timestamptz NOT NULL DEFAULT now(),
  follow_up_at timestamptz,
  closed_at timestamptz,
  CHECK ((group_id IS NOT NULL) <> (client_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS crew_inquiry_one_open ON public.crew_coach_inquiries(applicant_user_id,coach_profile_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS crew_inquiry_coach ON public.crew_coach_inquiries(coach_user_id,created_at DESC);
ALTER TABLE public.crew_content_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crew_coach_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crew_coach_inquiries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crew_content_preferences, public.crew_coach_snapshots, public.crew_coach_inquiries FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.crew_topic_keys() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=public AS $$ SELECT ARRAY['powerlifting','bodybuilding','crossfit','weightlifting','strength','fitness','hyrox','strongman','calisthenics','functional','hybrid','running','cycling','swimming','triathlon','athletic','mobility','pilates','yoga','glutes','nutrition','fat_loss','adaptive','combat','other_endurance']::text[] $$;
CREATE OR REPLACE FUNCTION public.crew_content_keys() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=public AS $$ SELECT ARRAY['pr','education','technique','competition','transformation','motivation','lifestyle','nutrition_tips']::text[] $$;
CREATE OR REPLACE FUNCTION public.crew_service_keys() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=public AS $$ SELECT ARRAY['online','personal','hybrid','nutrition','program','prep','technique','handling']::text[] $$;
CREATE OR REPLACE FUNCTION public.crew_clean_keys(_input text[],_allowed text[],_max integer) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=public AS $$
 SELECT coalesce(array_agg(k ORDER BY first_position),'{}') FROM (
   SELECT k,min(n) AS first_position FROM unnest(coalesce(_input,'{}')) WITH ORDINALITY t(k,n)
   WHERE k=ANY(_allowed) GROUP BY k ORDER BY min(n) LIMIT _max
 ) s
$$;

-- Extend the existing public training picker, rather than introduce a competing taxonomy.
ALTER TABLE public.community_profiles DROP CONSTRAINT IF EXISTS community_profiles_disciplines_check;
ALTER TABLE public.community_profiles ADD CONSTRAINT community_profiles_disciplines_check CHECK (
 cardinality(disciplines)<=3 AND disciplines <@ ARRAY['powerlifting','bodybuilding','crossfit','weightlifting','strength','fitness','hyrox','strongman','calisthenics','functional','hybrid','running','cycling','swimming','triathlon','athletic','mobility','pilates','yoga','glutes','nutrition','fat_loss','adaptive','combat','other_endurance']::text[]);

CREATE OR REPLACE FUNCTION public.community_set_training(_disciplines text[], _home_gym text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me uuid := public.community_main_account(auth.uid());
  v_disc text[] := coalesce((SELECT array_agg(DISTINCT d) FROM unnest(coalesce(_disciplines, '{}')) d WHERE d IS NOT NULL), '{}');
  v_gym text := nullif(regexp_replace(btrim(coalesce(_home_gym, '')), '\s+', ' ', 'g'), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.can_view_community() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  IF cardinality(v_disc) > 3 THEN RAISE EXCEPTION 'Pick up to 3' USING ERRCODE = '22023'; END IF;
  IF NOT v_disc <@ ARRAY['powerlifting','bodybuilding','crossfit','weightlifting','strength','fitness','hyrox','strongman','calisthenics','functional','hybrid','running','cycling','swimming','triathlon','athletic','mobility','pilates','yoga','glutes','nutrition','fat_loss','adaptive','combat','other_endurance']::text[] THEN
    RAISE EXCEPTION 'Unknown training type' USING ERRCODE = '22023';
  END IF;
  IF v_gym IS NOT NULL AND char_length(v_gym) NOT BETWEEN 2 AND 60 THEN
    RAISE EXCEPTION 'Keep your gym under 60 characters' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.community_profiles (user_id, disciplines, home_gym) VALUES (v_me, v_disc, v_gym)
  ON CONFLICT (user_id) DO UPDATE SET disciplines = EXCLUDED.disciplines, home_gym = EXCLUDED.home_gym, updated_at = now();
END;
$$;

CREATE OR REPLACE FUNCTION public.crew_get_preferences() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE v_me uuid:=public.community_main_account(auth.uid());
BEGIN
 IF auth.uid() IS NULL OR NOT public.can_view_community() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE='42501'; END IF;
 RETURN coalesce((SELECT jsonb_build_object('interests',interests,'content_types',content_types,'confirmed_at',confirmed_at,'remind_after',remind_after,'enabled',enabled) FROM public.crew_content_preferences WHERE user_id=v_me),
 jsonb_build_object('interests',coalesce((SELECT disciplines FROM public.community_profiles WHERE user_id=v_me),'{}'::text[]),'content_types','[]'::jsonb,'confirmed_at',NULL,'remind_after',NULL,'enabled',false));
END; $$;
CREATE OR REPLACE FUNCTION public.crew_save_preferences(_interests text[],_content_types text[],_action text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_me uuid:=public.community_main_account(auth.uid());
BEGIN
 IF auth.uid() IS NULL OR NOT public.can_view_community() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE='42501'; END IF;
 IF _action='later' THEN
  INSERT INTO public.crew_content_preferences(user_id,remind_after) VALUES(v_me,now()+interval '14 days')
  ON CONFLICT(user_id) DO UPDATE SET remind_after=excluded.remind_after;
 ELSIF _action='reset' THEN
  INSERT INTO public.crew_content_preferences(user_id,confirmed_at,learn_after,enabled) VALUES(v_me,now(),now(),false)
  ON CONFLICT(user_id) DO UPDATE SET interests='{}',content_types='{}',confirmed_at=now(),remind_after=NULL,learn_after=now(),enabled=false;
 ELSIF _action='save' THEN
  INSERT INTO public.crew_content_preferences(user_id,interests,content_types,confirmed_at,enabled)
  VALUES(v_me,public.crew_clean_keys(_interests,public.crew_topic_keys(),25),public.crew_clean_keys(_content_types,public.crew_content_keys(),8),now(),true)
  ON CONFLICT(user_id) DO UPDATE SET interests=excluded.interests,content_types=excluded.content_types,confirmed_at=now(),remind_after=NULL,enabled=true;
 ELSE RAISE EXCEPTION 'Invalid preference action'; END IF;
 RETURN public.crew_get_preferences();
END; $$;

-- Resolve the real, active staff account behind a linked public Crew identity.
CREATE OR REPLACE FUNCTION public.crew_snapshot_staff(_user_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 WITH ids AS (
  SELECT public.community_main_account(_user_id) AS id
  UNION SELECT cp.user_id FROM public.community_profiles cp WHERE cp.same_person_as=public.community_main_account(_user_id)
 )
 SELECT ids.id FROM ids WHERE NOT public.is_virtual_account(ids.id) AND (
  public.has_role(ids.id,'admin') OR
  (public.has_role(ids.id,'coach') AND EXISTS(SELECT 1 FROM public.coaches c WHERE c.user_id=ids.id AND c.archived=false AND c.status='Active'))
 ) ORDER BY public.has_role(ids.id,'admin') DESC,ids.id LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.crew_get_coach_snapshot(_user_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE uid uuid:=auth.uid(); v_me uuid:=public.community_main_account(uid); v_them uuid:=public.community_main_account(_user_id);
 v_staff uuid:=public.crew_snapshot_staff(v_them); v_row public.crew_coach_snapshots; v_author jsonb;
BEGIN
 IF uid IS NULL OR NOT public.can_view_community() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE='42501'; END IF;
 IF v_staff IS NULL OR public.chat_has_blocked(v_me,v_them) OR public.chat_has_blocked(v_them,v_me) OR public.chat_has_blocked(uid,v_staff) OR public.chat_has_blocked(v_staff,uid) THEN RETURN NULL; END IF;
 SELECT * INTO v_row FROM public.crew_coach_snapshots WHERE user_id=v_them;
 v_author:=public.community_author(v_them);
 RETURN jsonb_build_object('user_id',v_them,'name',v_author->>'name','avatar_url',v_author->>'avatar_url','is_me',v_me=v_them,
  'locations',CASE WHEN v_me=v_them OR v_row.published THEN coalesce(v_row.locations,'{}') ELSE '{}'::text[] END,
  'specialties',CASE WHEN v_me=v_them OR v_row.published THEN coalesce(v_row.specialties,'{}') ELSE '{}'::text[] END,
  'services',CASE WHEN v_me=v_them OR v_row.published THEN coalesce(v_row.services,'{}') ELSE '{}'::text[] END,
  'introduction',CASE WHEN v_me=v_them OR v_row.published THEN coalesce(v_row.introduction,'') ELSE '' END,
  'credentials',CASE WHEN v_me=v_them OR v_row.published THEN coalesce(v_row.credentials,'') ELSE '' END,
  'accepting',coalesce((v_me=v_them OR v_row.published) AND v_row.accepting,false),'published',coalesce(v_row.published,false),
  'setup_completed_at',CASE WHEN v_me=v_them THEN v_row.setup_completed_at END,
  'setup_remind_after',CASE WHEN v_me=v_them THEN v_row.setup_remind_after END);
END; $$;
CREATE OR REPLACE FUNCTION public.crew_save_coach_snapshot(_locations text[],_specialties text[],_services text[],_introduction text,_credentials text,_accepting boolean,_published boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE uid uuid:=auth.uid(); v_me uuid:=public.community_main_account(uid); v_services text[]:=public.crew_clean_keys(_services,public.crew_service_keys(),8); v_locations text[];
BEGIN
 IF uid IS NULL OR NOT public.can_view_community() OR public.crew_snapshot_staff(v_me) IS NULL THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE='42501'; END IF;
 IF cardinality(coalesce(_locations,'{}'))>10 OR EXISTS(SELECT 1 FROM unnest(coalesce(_locations,'{}')) AS t(place) WHERE length(place)>80)
    OR length(coalesce(_introduction,''))>240 OR length(coalesce(_credentials,''))>500 THEN RAISE EXCEPTION 'Keep your Snapshot brief'; END IF;
 SELECT coalesce(array_agg(place ORDER BY n),'{}') INTO v_locations FROM (
   SELECT DISTINCT ON (lower(place)) place,n FROM (
     SELECT btrim(regexp_replace(value,'[[:space:]]+',' ','g')) AS place,n
     FROM unnest(coalesce(_locations,'{}')) WITH ORDINALITY t(value,n)
   ) cleaned WHERE place<>'' ORDER BY lower(place),n
 ) unique_places;
 IF coalesce(_published,false) AND (cardinality(public.crew_clean_keys(_specialties,public.crew_topic_keys(),3))=0 OR cardinality(v_services)=0) THEN
   RAISE EXCEPTION 'Choose your specialties and services first';
 END IF;
 INSERT INTO public.crew_coach_snapshots(user_id,locations,specialties,services,introduction,credentials,accepting,published,setup_completed_at,setup_remind_after)
 VALUES(v_me,v_locations,public.crew_clean_keys(_specialties,public.crew_topic_keys(),3),v_services,btrim(coalesce(_introduction,'')),btrim(coalesce(_credentials,'')),coalesce(_accepting,false) AND cardinality(v_services)>0,coalesce(_published,false),CASE WHEN _published THEN now() END,CASE WHEN NOT coalesce(_published,false) THEN now()+interval '14 days' END)
 ON CONFLICT(user_id) DO UPDATE SET locations=excluded.locations,specialties=excluded.specialties,services=excluded.services,introduction=excluded.introduction,credentials=excluded.credentials,accepting=excluded.accepting,published=excluded.published,setup_completed_at=coalesce(crew_coach_snapshots.setup_completed_at,excluded.setup_completed_at),setup_remind_after=excluded.setup_remind_after,updated_at=now();
END; $$;

-- The message and queue item are created in one transaction. Never assign a client or send to a different coach.
CREATE OR REPLACE FUNCTION public.crew_send_coach_inquiry(_coach uuid,_service text,_note text,_location text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE uid uuid:=auth.uid(); v_me uuid:=public.community_main_account(uid); v_profile uuid:=public.community_main_account(_coach);
 v_staff uuid:=public.crew_snapshot_staff(v_profile); v_snapshot public.crew_coach_snapshots; v_existing public.crew_coach_inquiries;
 v_client uuid; v_group public.chat_groups; v_msg uuid; v_id uuid; v_label text; v_body text;
BEGIN
 IF uid IS NULL OR NOT public.can_view_community() OR NOT(public.chat_community_ok(uid) OR public.is_coach_or_admin(uid)) OR v_staff IS NULL OR v_me=v_profile THEN RAISE EXCEPTION 'Coaching inquiry unavailable' USING ERRCODE='42501'; END IF;
 IF public.chat_has_blocked(v_me,v_profile) OR public.chat_has_blocked(v_profile,v_me) OR public.chat_has_blocked(uid,v_staff) OR public.chat_has_blocked(v_staff,uid) THEN RAISE EXCEPTION 'This conversation is unavailable'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(v_me::text||':'||v_profile::text,0));
 SELECT * INTO v_snapshot FROM public.crew_coach_snapshots WHERE user_id=v_profile;
 IF NOT FOUND OR NOT v_snapshot.published OR NOT v_snapshot.accepting THEN RAISE EXCEPTION 'This coach is not accepting inquiries'; END IF;
 IF _service IS NULL OR NOT (_service='unsure' OR _service=ANY(v_snapshot.services)) THEN RAISE EXCEPTION 'Choose an offered service'; END IF;
 IF length(coalesce(_note,''))>400 THEN RAISE EXCEPTION 'Keep your note under 400 characters'; END IF;
 IF _location IS NOT NULL AND (_service NOT IN ('personal','hybrid','handling') OR NOT (_location=ANY(v_snapshot.locations))) THEN RAISE EXCEPTION 'Choose an available location'; END IF;
 SELECT * INTO v_existing FROM public.crew_coach_inquiries i WHERE public.community_main_account(i.applicant_user_id)=v_me AND i.coach_profile_id=v_profile AND i.closed_at IS NULL ORDER BY i.created_at DESC LIMIT 1;
 IF FOUND THEN
   -- Do not reveal a private thread id from a different signed-in account.
   IF v_existing.applicant_user_id<>uid THEN RAISE EXCEPTION 'You already have an inquiry on your linked account'; END IF;
   RETURN jsonb_build_object('id',v_existing.id,'group_id',v_existing.group_id,'client_id',v_existing.client_id,'message_id',v_existing.message_id,'repeated',true);
 END IF;
 v_label:=CASE _service WHEN 'online' THEN 'Online coaching' WHEN 'personal' THEN 'Personal training' WHEN 'hybrid' THEN 'Hybrid coaching' WHEN 'nutrition' THEN 'Nutrition coaching' WHEN 'program' THEN 'Program design' WHEN 'prep' THEN 'Competition preparation' WHEN 'technique' THEN 'Technique consultations' WHEN 'handling' THEN 'Meet-day handling' ELSE 'Not sure yet' END;
 v_body:='Coaching inquiry · '||v_label||CASE WHEN _location IS NOT NULL THEN E'\nLocation: '||_location ELSE '' END||CASE WHEN btrim(coalesce(_note,''))<>'' THEN E'\n\n'||btrim(_note) ELSE '' END;
 -- Existing assigned-client coaching chat is canonical if and only if this is the same coach.
 SELECT c.id INTO v_client FROM public.clients c JOIN public.coaches co ON co.id=c.assigned_coach_id
 WHERE c.user_id=uid AND co.user_id=v_staff AND co.archived=false AND co.status='Active'
 AND coalesce(c.archived,false)=false AND c.archived_at IS NULL AND coalesce(c.portal_access_disabled,false)=false
 ORDER BY c.created_at DESC LIMIT 1;
 IF v_client IS NOT NULL THEN
  INSERT INTO public.messages(client_id,sender_id,sender_role,body,attachments,message_type,read_by_client_at)
  VALUES(v_client,uid,'client',v_body,'[]'::jsonb,'General',now()) RETURNING id INTO v_msg;
 ELSE
  v_group:=public.chat_direct_open(uid,v_staff);
  IF NOT public.chat_can_see(v_group.id,uid) OR NOT public.chat_can_see(v_group.id,v_staff) OR EXISTS(SELECT 1 FROM public.chat_direct_closed WHERE group_id=v_group.id) THEN RAISE EXCEPTION 'This conversation is unavailable'; END IF;
  INSERT INTO public.group_messages(group_id,sender_id,sender_role,body,attachments)
  VALUES(v_group.id,uid,'member',v_body,'[]'::jsonb) RETURNING id INTO v_msg;
 END IF;
 INSERT INTO public.crew_coach_inquiries(applicant_user_id,coach_user_id,coach_profile_id,group_id,client_id,message_id,service,location)
 VALUES(uid,v_staff,v_profile,v_group.id,v_client,v_msg,_service,_location) RETURNING id INTO v_id;
 RETURN jsonb_build_object('id',v_id,'group_id',v_group.id,'client_id',v_client,'message_id',v_msg,'repeated',false);
END; $$;

-- One queue item per inquiry; reading a chat never marks it answered.
CREATE OR REPLACE FUNCTION public.crew_list_coach_inquiries() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE uid uuid:=auth.uid();
BEGIN
 IF uid IS NULL OR NOT public.is_coach_or_admin(uid) OR public.crew_snapshot_staff(uid) IS DISTINCT FROM uid THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE='42501'; END IF;
 RETURN coalesce((
 SELECT jsonb_agg(jsonb_build_object('id',i.id,'person',public.community_author(i.applicant_user_id)->>'name','applicant_user_id',i.applicant_user_id,'group_id',i.group_id,'client_id',i.client_id,'service',i.service,'location',i.location,'created_at',i.created_at,'pending_at',greatest(i.created_at,l.applicant_at),'follow_up_at',i.follow_up_at,
 'status',CASE WHEN i.closed_at IS NOT NULL THEN 'closed' WHEN greatest(i.created_at,l.applicant_at)>coalesce(l.coach_at,'-infinity'::timestamptz) THEN 'needs_reply' WHEN i.follow_up_at<=now() THEN 'follow_up' ELSE 'waiting' END) ORDER BY i.created_at DESC)
 FROM (SELECT * FROM public.crew_coach_inquiries WHERE coach_user_id=uid ORDER BY created_at DESC LIMIT 250) i
 LEFT JOIN LATERAL (
 SELECT max(m.at) FILTER(WHERE m.sender=i.applicant_user_id) AS applicant_at,max(m.at) FILTER(WHERE m.sender=uid) AS coach_at
 FROM (
 SELECT gm.created_at AS at,gm.sender_id AS sender FROM public.group_messages gm WHERE gm.group_id=i.group_id AND gm.deleted_at IS NULL
 UNION ALL
 SELECT msg.created_at,msg.sender_id FROM public.messages msg WHERE msg.client_id=i.client_id AND NOT coalesce(msg.is_internal_note,false)
 ) m WHERE m.at>=i.created_at
 ) l ON true
 WHERE (i.group_id IS NULL OR public.chat_can_see(i.group_id,uid))
 AND (i.client_id IS NULL OR public.has_role(uid,'admin') OR public.is_assigned_coach_for_client(i.client_id))
 ),'[]'::jsonb);
END; $$;
CREATE OR REPLACE FUNCTION public.crew_update_coach_inquiry(_id uuid,_action text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_coach_or_admin(auth.uid()) OR public.crew_snapshot_staff(auth.uid()) IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE='42501'; END IF;
 IF _action NOT IN ('close','follow_up','clear_follow_up') THEN RAISE EXCEPTION 'Invalid action'; END IF;
 UPDATE public.crew_coach_inquiries SET
 closed_at=CASE WHEN _action='close' THEN now() ELSE closed_at END,
 follow_up_at=CASE WHEN _action='follow_up' THEN now()+interval '24 hours' WHEN _action IN ('clear_follow_up','close') THEN NULL ELSE follow_up_at END
 WHERE id=_id AND coach_user_id=auth.uid() AND closed_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Inquiry unavailable'; END IF;
END; $$;

-- Only use public post metadata and public declared training specialties; never inspect private programs.
CREATE OR REPLACE FUNCTION public.crew_post_topics(_caption text,_film jsonb,_series text,_disciplines text[],_kind text) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=public AS $$
 SELECT public.crew_clean_keys(
  ARRAY(SELECT k FROM (VALUES
    ('powerlifting', 'powerlift|competition[ -](squat|bench|deadlift)|\ysbd\y'),
    ('bodybuilding', 'bodybuild|hypertrophy|physique|cable fly|lateral raise|contest prep'),
    ('crossfit', 'crossfit|cross fit|\yamrap\y|\yemom\y|\ywod\y'),
    ('weightlifting', 'olympic weightlift|clean[ -]and[ -]jerk|clean[ -]&[ -]jerk|clean and jerk|\ysnatch(es|ing)?\y|power clean'),
    ('strength', 'strength train|barbell|deadlift|bench press|squat'),
    ('fitness', 'general fitness|full body workout|gym routine'),
    ('hyrox', 'hyrox|skierg|ski erg|sled push|wall ball'),
    ('strongman', 'strongman|atlas stone|log press|yoke carry'),
    ('calisthenics', 'calisthenics|muscle[ -]up|planche|front lever'),
    ('functional', 'functional fitness|functional training|circuit training'),
    ('hybrid', 'hybrid train|hybrid athlete'),
    ('running', 'running|marathon|half marathon|5k run|10k run|running pace'),
    ('cycling', 'cycling|bike ride|road bike'),
    ('swimming', 'swim|pool laps'),
    ('triathlon', 'triathlon|ironman race'),
    ('athletic', 'athletic performance|sprint drill|speed training|plyometric'),
    ('mobility', 'mobility|flexibility|range of motion'),
    ('pilates', 'pilates|reformer'),
    ('yoga', '\yyoga\y'),
    ('glutes', 'glute|hip thrust'),
    ('nutrition', 'nutrition|macro[s ]|protein intake|meal prep'),
    ('fat_loss', 'fat loss|weight loss|cutting phase|calorie deficit'),
    ('adaptive', 'adaptive fitness|adaptive athlete|para powerlift'),
    ('combat', 'boxing|mma|jiu jitsu|wrestling|kickboxing'),
    ('other_endurance', 'endurance train|rowing race|ultramarathon'),
    ('pr', 'personal record|personal best|\ypr\y|new best|milestone'),
    ('education', 'education|lesson|explain|tips|guide'),
    ('technique', 'technique|form check|how to|cue'),
    ('competition', 'competition|meet day|championship|race day'),
    ('transformation', 'transformation|before and after|progress photo'),
    ('motivation', 'motivation|mindset|discipline'),
    ('lifestyle', 'lifestyle|day in the life|behind the scenes'),
    ('nutrition_tips', 'nutrition|meal prep|macro|protein')
  ) AS rules(k,pattern) WHERE lower(left(coalesce(_caption,'')||' '||coalesce(_film::text,'')||' '||coalesce(_series,''),8000)) ~ pattern)
  || CASE WHEN _kind='workout' THEN coalesce(_disciplines,'{}') ELSE '{}'::text[] END
  || CASE WHEN _series IN ('lesson','tuesday_tips','try_it_thursday') THEN ARRAY['education'] ELSE '{}'::text[] END,
 public.crew_topic_keys()||public.crew_content_keys(),33)
$$;

REVOKE ALL ON FUNCTION public.crew_snapshot_staff(uuid),public.crew_topic_keys(),public.crew_content_keys(),public.crew_service_keys(),public.crew_clean_keys(text[],text[],integer),public.crew_post_topics(text,jsonb,text,text[],text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.crew_get_preferences(),public.crew_save_preferences(text[],text[],text),public.crew_get_coach_snapshot(uuid),public.crew_save_coach_snapshot(text[],text[],text[],text,text,boolean,boolean),public.crew_send_coach_inquiry(uuid,text,text,text),public.crew_list_coach_inquiries(),public.crew_update_coach_inquiry(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.crew_get_preferences(),public.crew_save_preferences(text[],text[],text),public.crew_get_coach_snapshot(uuid),public.crew_save_coach_snapshot(text[],text[],text[],text,text,boolean,boolean),public.crew_send_coach_inquiry(uuid,text,text,text),public.crew_list_coach_inquiries(),public.crew_update_coach_inquiry(uuid,text) TO authenticated;

-- Reuse the current feed's authorization and pagination; add only a bounded score boost.

CREATE OR REPLACE FUNCTION public.community_feed_ranked(
  _limit integer DEFAULT 5,
  _cursor jsonb DEFAULT NULL,
  _seen_before timestamptz DEFAULT NULL,
  _following boolean DEFAULT false
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid();
  v_me uuid := public.community_main_account(auth.uid());
  v_staff boolean := public.community_is_staff(auth.uid());
  lim int := least(greatest(coalesce(_limit, 5), 1), 30);
  v_seen timestamptz := least(coalesce(nullif(_cursor->>'seen_before', '')::timestamptz, _seen_before, now()), now());
  v_phase text := CASE WHEN _cursor->>'phase' = 'rest' THEN 'rest' ELSE 'fresh' END;
  v_score numeric := nullif(_cursor->>'score', '')::numeric;
  v_at timestamptz := nullif(_cursor->>'at', '')::timestamptz;
  v_id uuid := coalesce(nullif(_cursor->>'id', '')::uuid, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid);
  v_following boolean := coalesce(_following, false);
  v_interest text[] := '{}';
  v_learned text[] := '{}';
  v_learn_after timestamptz;
  v_rows jsonb;
  v_fresh_total int;
  v_rest boolean;
  v_n int;
  v_last jsonb;
  v_next jsonb;
BEGIN
  IF NOT public.can_view_community() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;

  IF NOT v_following THEN
    IF _cursor ? 'crew_interests' THEN
      v_interest := public.crew_clean_keys(ARRAY(SELECT jsonb_array_elements_text(_cursor->'crew_interests')),public.crew_topic_keys()||public.crew_content_keys(),33);
      v_learned := public.crew_clean_keys(ARRAY(SELECT jsonb_array_elements_text(coalesce(_cursor->'crew_learned','[]'::jsonb))),public.crew_topic_keys()||public.crew_content_keys(),8);
    ELSE
      SELECT interests||content_types,learn_after INTO v_interest,v_learn_after FROM public.crew_content_preferences WHERE user_id=v_me AND enabled;
      v_interest:=coalesce(v_interest,'{}');
      IF v_learn_after IS NOT NULL THEN
        SELECT coalesce(array_agg(t.topic),'{}') INTO v_learned FROM (
          SELECT topic FROM (
            SELECT r.post_id FROM public.community_reactions r
            WHERE r.user_id=v_me AND r.created_at BETWEEN greatest(v_learn_after,v_seen-interval '30 days') AND v_seen
            ORDER BY r.created_at DESC LIMIT 40
          ) r JOIN public.community_posts p ON p.id=r.post_id AND p.visibility='community' AND p.archived_at IS NULL
          LEFT JOIN public.community_profiles cp ON cp.user_id=p.author_user_id
          CROSS JOIN LATERAL unnest(public.crew_post_topics(p.caption,p.film,p.series,cp.disciplines,p.kind)) topic
          GROUP BY topic HAVING count(*)>=2 ORDER BY count(*) DESC,topic LIMIT 8
        ) t;
      END IF;
    END IF;
  END IF;
  WITH blocked AS (SELECT public.community_blocked_authors() AS id),
  followed AS (SELECT public.community_followed_authors() AS id),
  fans AS (SELECT f.follower_id AS id FROM public.community_follows f WHERE f.followee_id = v_me),
  seen_reposts AS (
    SELECT r.user_id, r.post_id, r.created_at
      FROM public.community_reposts r
      JOIN public.community_posts rp ON rp.id = r.post_id
      LEFT JOIN public.community_profiles cp ON cp.user_id = r.user_id
     WHERE (v_staff OR r.user_id NOT IN (SELECT id FROM blocked))
       AND (r.user_id = v_me OR v_staff OR NOT coalesce(cp.is_private, false) OR r.user_id IN (SELECT id FROM followed))
       AND NOT public.chat_has_blocked(rp.author_user_id, r.user_id)
       AND NOT public.chat_has_blocked(r.user_id, rp.author_user_id)
       AND public.community_is_member(r.user_id)
  ),
  bumped AS (SELECT sr.post_id, max(sr.created_at) AS at FROM seen_reposts sr GROUP BY sr.post_id),
  -- Following only: posts someone you follow is a collaborator on (the app's `collaborators`)
  followed_collabs AS (
    SELECT DISTINCT m.post_id
      FROM public.community_post_mentions m
     WHERE v_following
       AND m.removed_at IS NULL
       AND m.user_id IN (SELECT id FROM followed)
       AND m.user_id = ANY (public.community_post_collab_ids(m.post_id))
  ),
  cand AS (
    SELECT p.id, p.author_user_id, p.series, greatest(p.created_at, coalesce(b.at, p.created_at)) AS at,
           CASE WHEN NOT v_following AND (cardinality(v_interest)>0 OR cardinality(v_learned)>0) THEN public.crew_post_topics(p.caption,p.film,p.series,cp.disciplines,p.kind) ELSE '{}'::text[] END AS topics
      FROM public.community_posts p
      LEFT JOIN bumped b ON b.post_id = p.id
      LEFT JOIN public.community_profiles cp ON cp.user_id=p.author_user_id
     WHERE (p.visibility = 'community'
            OR (p.visibility = 'coach' AND p.author_user_id <> uid AND public.community_post_visible(p.visibility, p.author_user_id, p.client_id))
            OR (p.visibility = 'followers' AND (p.author_user_id = uid OR v_staff OR p.author_user_id IN (SELECT id FROM followed)))
            OR (p.visibility = 'close_friends' AND (p.author_user_id = uid OR v_staff
                                                    OR p.author_user_id IN (SELECT public.community_close_friend_authors()))))
       AND p.archived_at IS NULL
       AND NOT p.story_only
       AND NOT coalesce(p.auto_shared, false)
       AND (v_staff OR p.author_user_id NOT IN (SELECT id FROM blocked))
       AND NOT EXISTS (SELECT 1 FROM public.community_reports rr
                        WHERE rr.reporter_id = uid AND rr.target_kind = 'post' AND rr.target_id = p.id)
       -- Following: people's own posts (no automated ones), yours, someone you follow's, a collab
       -- with them, or reposted by you or them
       AND (NOT v_following
            OR (p.series IS NULL AND p.series_data -> 'birthday' IS NULL
                AND (p.author_user_id IN (uid, v_me)
                     OR p.author_user_id IN (SELECT id FROM followed)
                     OR p.id IN (SELECT post_id FROM followed_collabs)
                     OR p.id IN (SELECT sr.post_id FROM seen_reposts sr
                                  WHERE sr.user_id = v_me OR sr.user_id IN (SELECT id FROM followed)))))
  ),
  marked AS (
    SELECT c.*,
           CASE WHEN c.author_user_id IN (uid, v_me) THEN c.at > v_seen - interval '12 hours'
                ELSE c.at > v_seen - interval '7 days'
                     AND NOT EXISTS (SELECT 1 FROM public.community_post_views v
                                      WHERE v.post_id = c.id AND v.viewer_user_id = v_me AND v.viewed_at < v_seen)
           END AS fresh
      FROM cand c
  ),
  scored AS (
    SELECT m.id, m.at, m.fresh, m.author_user_id,
           CASE WHEN m.fresh THEN round((
               - greatest(extract(epoch FROM (v_seen - m.at)), 0) / 86400.0
               + CASE WHEN m.author_user_id IN (uid, v_me) THEN 3 ELSE 0 END
               + CASE WHEN m.series IS NULL THEN 1 ELSE 0 END
               + CASE WHEN m.series IS NULL AND m.author_user_id NOT IN (uid, v_me)
                           AND (m.author_user_id IN (SELECT id FROM followed) OR m.author_user_id IN (SELECT id FROM fans)) THEN 1 ELSE 0 END
               + CASE WHEN m.series IN ('wednesday_wins', 'sunday_recap') THEN 0.5 WHEN m.series = 'daily_visual' THEN 0.25 ELSE 0 END
               + CASE WHEN m.topics && v_interest THEN 0.65 ELSE 0 END
               + CASE WHEN m.topics && v_learned THEN 0.25 ELSE 0 END
               + 0.4 * ln(1
                   + (SELECT count(DISTINCT r.user_id) FROM public.community_reactions r
                       WHERE r.post_id = m.id AND r.created_at < v_seen AND r.user_id NOT IN (uid, v_me))
                   + 2 * (SELECT count(*) FROM public.community_comments cm
                           WHERE cm.post_id = m.id AND cm.hidden_at IS NULL AND cm.created_at < v_seen AND cm.author_user_id NOT IN (uid, v_me)))
             )::numeric, 4) END AS score
      FROM marked m
  ),
  phase AS (
    SELECT CASE WHEN v_phase = 'fresh' AND _cursor IS NULL AND NOT EXISTS (SELECT 1 FROM scored WHERE fresh) THEN 'rest' ELSE v_phase END AS ph
  ),
  pick AS (
    SELECT s.*, ph.ph FROM scored s CROSS JOIN phase ph
     WHERE CASE WHEN ph.ph = 'fresh' THEN s.fresh AND (v_score IS NULL OR (s.score, s.id) < (v_score, v_id))
                ELSE NOT s.fresh AND (v_at IS NULL OR (s.at, s.id) < (v_at, v_id)) END
     ORDER BY CASE WHEN ph.ph = 'fresh' THEN s.score END DESC NULLS LAST,
              CASE WHEN ph.ph = 'rest' THEN s.at END DESC NULLS LAST,
              s.id DESC
     LIMIT lim + 1
  )
  SELECT (SELECT count(*) FROM scored WHERE fresh),
         EXISTS (SELECT 1 FROM scored WHERE NOT fresh),
         (SELECT jsonb_agg(jsonb_build_object('id', k.id, 'at', k.at, 'fresh', k.fresh, 'score', k.score, 'author', k.author_user_id, 'phase', k.ph)
                           ORDER BY CASE WHEN k.ph = 'fresh' THEN k.score END DESC NULLS LAST,
                                    CASE WHEN k.ph = 'rest' THEN k.at END DESC NULLS LAST, k.id DESC)
            FROM pick k)
    INTO v_fresh_total, v_rest, v_rows;

  v_n := coalesce(jsonb_array_length(v_rows), 0);
  IF v_n > lim THEN
    v_last := v_rows->(lim - 1);
    v_next := CASE WHEN v_last->>'phase' = 'fresh'
                   THEN jsonb_build_object('phase', 'fresh', 'seen_before', v_seen, 'score', v_last->'score', 'id', v_last->'id')
                   ELSE jsonb_build_object('phase', 'rest', 'seen_before', v_seen, 'at', v_last->'at', 'id', v_last->'id') END;
  ELSIF coalesce(v_rows->0->>'phase', v_phase) = 'fresh' AND v_rest THEN
    v_next := jsonb_build_object('phase', 'rest', 'seen_before', v_seen);
  END IF;

  IF v_next IS NOT NULL AND NOT v_following THEN v_next:=v_next||jsonb_build_object('crew_interests',v_interest,'crew_learned',v_learned); END IF;
  RETURN jsonb_build_object(
    'posts', coalesce((
      SELECT jsonb_agg(public.community_post_json((e->>'id')::uuid, uid)
                       || jsonb_build_object(
                            'feed_at', e->'at',
                            'fresh', e->'fresh',
                            'reposted_by', (SELECT jsonb_agg(public.community_author(x.user_id)
                                                             || jsonb_build_object('note', x.note, 'at', x.created_at, 'is_me', x.user_id = v_me)
                                                             ORDER BY x.rk, x.created_at DESC)
                                              FROM (SELECT r.user_id, r.note, r.created_at,
                                                           CASE WHEN r.user_id IN (SELECT public.community_followed_authors()) THEN 0 WHEN r.user_id = v_me THEN 1 ELSE 2 END AS rk
                                                      FROM public.community_reposts r
                                                      LEFT JOIN public.community_profiles cp ON cp.user_id = r.user_id
                                                     WHERE r.post_id = (e->>'id')::uuid
                                                       AND (v_staff OR r.user_id NOT IN (SELECT public.community_blocked_authors()))
                                                       AND (r.user_id = v_me OR v_staff OR NOT coalesce(cp.is_private, false) OR r.user_id IN (SELECT public.community_followed_authors()))
                                                       AND NOT public.chat_has_blocked((e->>'author')::uuid, r.user_id)
                                                       AND NOT public.chat_has_blocked(r.user_id, (e->>'author')::uuid)
                                                       AND public.community_is_member(r.user_id)
                                                     ORDER BY rk, r.created_at DESC LIMIT 3) x),
                            'reposters_count', (SELECT count(*) FROM public.community_reposts r
                                                  LEFT JOIN public.community_profiles cp ON cp.user_id = r.user_id
                                                 WHERE r.post_id = (e->>'id')::uuid
                                                   AND (v_staff OR r.user_id NOT IN (SELECT public.community_blocked_authors()))
                                                   AND (r.user_id = v_me OR v_staff OR NOT coalesce(cp.is_private, false) OR r.user_id IN (SELECT public.community_followed_authors()))
                                                   AND NOT public.chat_has_blocked((e->>'author')::uuid, r.user_id)
                                                   AND NOT public.chat_has_blocked(r.user_id, (e->>'author')::uuid)
                                                   AND public.community_is_member(r.user_id)))
                       ORDER BY t.n)
        FROM jsonb_array_elements(coalesce(v_rows, '[]'::jsonb)) WITH ORDINALITY t(e, n)
       WHERE t.n <= lim), '[]'::jsonb),
    'has_more', v_next IS NOT NULL,
    'cursor', v_next,
    'seen_before', v_seen,
    'fresh_total', CASE WHEN _cursor IS NULL THEN v_fresh_total END);
END;
$$;
