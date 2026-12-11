-- Restore the reviewed League expressions after a production migration
-- transcribed different expressions. Preserve signatures, grants and data.
DO $repair$
DECLARE
  spotlight constant regprocedure := 'public.get_league_week_spotlight(uuid,text)'::regprocedure;
  scoring constant regprocedure := 'public.league_month_scores_with_habits(date,timestamptz)'::regprocedure;
  definition text;
  body_hash text;
BEGIN
  SELECT md5(btrim(regexp_replace(prosrc, '\s+', ' ', 'g')))
    INTO STRICT body_hash FROM pg_proc WHERE oid = spotlight;
  IF body_hash = 'a4ac25201522fa0400e481b07dd8d0e1' THEN
    definition := pg_get_functiondef(spotlight);
    definition := replace(definition, 'ORDER BY prev_rank - c.rank DESC, rank LIMIT 3',
      'ORDER BY prev_rank - rank DESC, rank LIMIT 3');
    definition := replace(definition, 'ORDER BY t.week_points DESC, t.rank LIMIT 3',
      'ORDER BY week_points DESC, rank LIMIT 3');
    EXECUTE definition;
  END IF;
  IF (SELECT md5(btrim(regexp_replace(prosrc, '\s+', ' ', 'g')))
        FROM pg_proc WHERE oid = spotlight) <> '4569d5b221bb757f1828a89e23336403' THEN
    RAISE EXCEPTION 'Unexpected League spotlight definition';
  END IF;

  SELECT md5(btrim(regexp_replace(prosrc, '\s+', ' ', 'g')))
    INTO STRICT body_hash FROM pg_proc WHERE oid = scoring;
  IF body_hash = 'c057d62f37d09ed6ff6ece27618740ec' THEN
    definition := replace(pg_get_functiondef(scoring),
      's.community_points, s.community_points, s.water_points, s.checkin_points',
      's.community_posts, s.community_points, s.water_points, s.checkin_points');
    EXECUTE definition;
  END IF;
  IF (SELECT md5(btrim(regexp_replace(prosrc, '\s+', ' ', 'g')))
        FROM pg_proc WHERE oid = scoring) <> '17522e90057858a75a3c6cb3d9656897' THEN
    RAISE EXCEPTION 'Unexpected League scoring definition';
  END IF;
END;
$repair$;
