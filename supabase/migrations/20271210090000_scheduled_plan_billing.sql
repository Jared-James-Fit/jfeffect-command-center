-- Stripe remains authoritative. Store the requested terms and reconciliation state on the existing plan change.
ALTER TABLE public.plan_changes
  ADD COLUMN IF NOT EXISTS billing_schedule jsonb,
  ADD COLUMN IF NOT EXISTS billing_notice text;

-- A webhook and the plan tick can both deliver the same confirmation.
CREATE UNIQUE INDEX IF NOT EXISTS messages_plan_change_confirmation
  ON public.messages ((attachments->0->>'key'))
  WHERE is_automated AND attachments->0->>'kind' = 'plan_change' AND attachments->0->>'key' LIKE 'scheduled-plan:%';

-- Deliver outstanding billing notices through the same protected job even after a change closes.
DO $$
DECLARE
  tick record;
BEGIN
  SELECT jobid, command INTO tick FROM cron.job WHERE jobname = 'plan-changes-tick';
  IF FOUND AND position('billing_notice IS NOT NULL' in tick.command) = 0 THEN
    PERFORM cron.alter_job(tick.jobid, command := replace(
      tick.command, 'WHERE status IN', 'WHERE billing_notice IS NOT NULL OR status IN'));
  END IF;
END $$;
