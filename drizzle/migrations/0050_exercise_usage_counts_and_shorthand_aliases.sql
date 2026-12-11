-- How often each exercise has been programmed (counts only, no client data).
CREATE OR REPLACE FUNCTION public.exercise_usage_counts()
RETURNS TABLE (exercise_id uuid, uses integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT r.exercise_id, count(*)::integer AS uses
    FROM public.pl_exercise_rows r
   WHERE r.exercise_id IS NOT NULL
   GROUP BY r.exercise_id
$$;

REVOKE ALL ON FUNCTION public.exercise_usage_counts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.exercise_usage_counts() TO authenticated, service_role;

-- Shorthand for the competition lifts. Idempotent; only when exactly one
-- unarchived competition exercise of that lift exists under its usual name.
INSERT INTO public.exercise_aliases (alias_key, alias_name, exercise_id, source)
SELECT v.alias_key, v.alias_name, e.id, 'manual'
  FROM (VALUES
    ('squat',      'Squat',       'Competition Squat'),
    ('backsquat',  'Back Squat',  'Competition Squat'),
    ('bench',      'Bench',       'Competition Bench'),
    ('benchpress', 'Bench Press', 'Competition Bench'),
    ('deadlift',   'Deadlift',    'Competition Deadlift')
  ) AS v(alias_key, alias_name, target)
  JOIN public.exercises e
    ON e.name = v.target AND NOT e.archived AND e.is_competition_lift
 WHERE (SELECT count(*) FROM public.exercises x
         WHERE x.name = v.target AND NOT x.archived AND x.is_competition_lift) = 1
   AND NOT EXISTS (SELECT 1 FROM public.exercises c
                    WHERE NOT c.archived
                      AND public.pl_norm_exercise_name(c.name) = public.pl_norm_exercise_name(v.alias_name))
ON CONFLICT (alias_key) DO NOTHING;