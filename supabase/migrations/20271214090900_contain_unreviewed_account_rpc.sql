-- Enforce the reviewed service-only boundary for the account preparation RPC.
REVOKE ALL ON FUNCTION public.prepare_account(text, jsonb, uuid) FROM PUBLIC, anon, authenticated;
