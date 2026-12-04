-- The installed implementation is SECURITY DEFINER. Only the server's
-- service role should be able to invoke it while its definition is repaired.
REVOKE EXECUTE ON FUNCTION public.prepare_account(text, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_account(text, jsonb, uuid) TO service_role;
