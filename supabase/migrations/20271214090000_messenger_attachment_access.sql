-- Use the same access boundary as the inbox: a member can reply to their own
-- existing coach conversation. A plan change does not revoke that access.
CREATE OR REPLACE FUNCTION public.can_reply_to_coach_chat(_client_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.clients c
    WHERE c.id = _client_id AND c.user_id = (SELECT auth.uid())
      AND (
        c.service_tier = 'coaching' OR EXISTS (
          SELECT 1 FROM public.messages m
          WHERE m.client_id = c.id AND m.is_internal_note = false
            AND m.deleted_at IS NULL AND m.delivery_status IN ('sent', 'sending')
        )
      )
  );
$$;
REVOKE ALL ON FUNCTION public.can_reply_to_coach_chat(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_reply_to_coach_chat(uuid) TO authenticated;

ALTER POLICY "Client send own messages" ON public.messages
  WITH CHECK (
    sender_role = 'client' AND is_internal_note = false AND priority IS NULL
    AND sender_id = (SELECT auth.uid()) AND public.can_reply_to_coach_chat(client_id)
  );

-- Assigned coaches can use the same files as in their authorized chat.
CREATE POLICY "Assigned coaches read messenger files" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'message-attachments'
    AND (storage.foldername(name))[1] IN (SELECT id::text FROM public.coached_client_ids() AS client(id))
  );
CREATE POLICY "Assigned coaches upload messenger files" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'message-attachments'
    AND (storage.foldername(name))[1] IN (SELECT id::text FROM public.coached_client_ids() AS client(id))
  );

-- The group prefix is governed only by the same access checks as group message
-- rows, including accepted DMs and Crew membership. Keep legacy client paths.
ALTER POLICY "Admin manage message-attachments" ON storage.objects
  USING (
    bucket_id = 'message-attachments' AND public.has_role((SELECT auth.uid()), 'admin'::public.app_role)
    AND (storage.foldername(name))[1] IS DISTINCT FROM 'group'
  )
  WITH CHECK (
    bucket_id = 'message-attachments' AND public.has_role((SELECT auth.uid()), 'admin'::public.app_role)
    AND (storage.foldername(name))[1] IS DISTINCT FROM 'group'
  );

ALTER POLICY "view-only logins read admin buckets" ON storage.objects
  USING (
    bucket_id = ANY (ARRAY[
      'agreements', 'broadcast-media', 'client-action-files', 'form-uploads', 'lift-videos',
      'media-resource-library', 'member-resources', 'message-attachments', 'nutrition-plans',
      'nutrition-submissions', 'progress-media', 'resource-library'
    ]) AND public.is_admin_viewer()
    AND (bucket_id <> 'message-attachments' OR (
      (storage.foldername(name))[1] IS DISTINCT FROM 'group'
      AND (storage.foldername(name))[1] IS DISTINCT FROM 'support'
    ))
  );

CREATE POLICY "Participants read group messenger files" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'message-attachments'
    AND CASE WHEN name ~ '^group/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+$'
      THEN public.chat_can_see((storage.foldername(name))[2]::uuid, (SELECT auth.uid()))
      ELSE false END
  );

CREATE POLICY "Participants upload group messenger files" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'message-attachments'
    AND CASE WHEN name ~ '^group/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+$'
      THEN public.chat_can_post((storage.foldername(name))[2]::uuid, (SELECT auth.uid()), '[{}]'::jsonb)
      ELSE false END
  );
