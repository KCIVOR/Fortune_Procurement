-- Reversal removes only this feature's additive enforcement. Preserve saved names.
DROP TRIGGER IF EXISTS guard_pr2_preparer_origin_identity ON public.pr2_requests;
DROP FUNCTION IF EXISTS public.guard_pr2_preparer_origin_identity();
DROP TRIGGER IF EXISTS guard_pr2_preparer_submission ON public.approval_instances;
DROP TRIGGER IF EXISTS guard_pr2_archive_preparer ON public.pr2_requests_archive;
DROP TRIGGER IF EXISTS guard_pr2_warehouse_preparer ON public.pr2_requests;
DROP FUNCTION IF EXISTS public.guard_pr2_preparer_submission();
DROP FUNCTION IF EXISTS public.guard_pr2_warehouse_preparer();
DROP FUNCTION IF EXISTS public.pr2_warehouse_preparer_origin(uuid);
