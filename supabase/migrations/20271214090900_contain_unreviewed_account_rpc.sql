-- Restrict the unreviewed onboarding RPCs to their existing privileged callers.
REVOKE ALL ON FUNCTION public.prepare_account(text, jsonb, uuid),
  public.account_onboarding(uuid), public.complete_account_onboarding(text)
  FROM PUBLIC, anon, authenticated;
