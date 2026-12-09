-- "Mark all read" for the coach's inbox: clears MY unread dots on every coach
-- chat I can see in one call. It only moves my own read marker
-- (conversation_staff_reads). It never stamps messages.read_by_admin_at, so a
-- client's "Seen" receipt is only ever shown for a chat that was actually opened,
-- and it never changes a conversation's workflow status (Needs reply stays).
CREATE OR REPLACE FUNCTION public.staff_mark_all_read()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  me uuid := auth.uid();
  is_admin boolean;
  n integer;
BEGIN
  IF me IS NULL THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  is_admin := public.has_role(me, 'admin');
  IF NOT is_admin AND NOT public.has_role(me, 'coach') THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  WITH unread AS (
    SELECT st.client_id
      FROM public.staff_inbox_state() st
     WHERE st.unread
  ), up AS (
    INSERT INTO public.conversation_staff_reads (client_id, user_id, last_read_at, manual_unread, updated_at)
    SELECT u.client_id, me, now(), false, now() FROM unread u
    ON CONFLICT (client_id, user_id)
    DO UPDATE SET last_read_at = now(), manual_unread = false, updated_at = now()
    RETURNING 1
  )
  SELECT count(*)::int INTO n FROM up;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.staff_mark_all_read() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_mark_all_read() TO authenticated;
