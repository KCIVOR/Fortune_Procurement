-- Only the warehouse-declared preparer snapshot. No backfill, RLS or workflow change.
CREATE FUNCTION public.pr2_warehouse_preparer_origin(p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.audit_logs a WHERE a.document_type = 'PR2'
    AND a.document_id = p_id AND a.action = 'PR2_CREATED_FROM_WAREHOUSE')
  OR EXISTS (SELECT 1 FROM public.pr2_requests r WHERE r.id = p_id
    AND r.pr1_id IS NOT NULL AND r.prepared_by_position_snapshot IN ('Warehouse Staff','Warehouse Manager'))
  OR EXISTS (SELECT 1 FROM public.pr2_requests_archive r WHERE r.id = p_id
    AND r.pr1_id IS NOT NULL AND r.prepared_by_position_snapshot IN ('Warehouse Staff','Warehouse Manager'));
$$;
REVOKE ALL ON FUNCTION public.pr2_warehouse_preparer_origin(uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.guard_pr2_warehouse_preparer()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_warehouse boolean; v_submitted boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Archive inserts copy an existing immutable identity, including legacy blanks.
    IF TG_TABLE_NAME = 'pr2_requests_archive' THEN
      IF public.pr2_warehouse_preparer_origin(NEW.id) AND EXISTS (
        SELECT 1 FROM public.pr2_requests r WHERE r.id = NEW.id AND
          ROW(r.prepared_by_name_snapshot,r.prepared_by_id,r.generated_by,r.prepared_by_position_snapshot,r.prepared_at)
          IS DISTINCT FROM ROW(NEW.prepared_by_name_snapshot,NEW.prepared_by_id,NEW.generated_by,NEW.prepared_by_position_snapshot,NEW.prepared_at)) THEN
        RAISE EXCEPTION 'Archived PR2 must retain its saved preparer.' USING ERRCODE = '55000';
      END IF;
      RETURN NEW;
    END IF;
    SELECT EXISTS (SELECT 1 FROM public.profiles p JOIN public.roles r ON r.id=p.role_id
      WHERE p.id=auth.uid() AND r.name='warehouse') INTO v_warehouse;
    IF v_warehouse OR (NEW.pr1_id IS NOT NULL AND NEW.prepared_by_position_snapshot IN ('Warehouse Staff','Warehouse Manager')) THEN
      IF nullif(btrim(NEW.prepared_by_name_snapshot), '') IS NULL THEN
        RAISE EXCEPTION 'Prepared by name is required.' USING ERRCODE = '23514';
      END IF;
      IF v_warehouse AND (NEW.prepared_by_id IS DISTINCT FROM auth.uid() OR NEW.generated_by IS DISTINCT FROM auth.uid()) THEN
        RAISE EXCEPTION 'Prepared by account must remain the authenticated warehouse account.' USING ERRCODE = '23514';
      END IF;
      NEW.prepared_by_name_snapshot := btrim(NEW.prepared_by_name_snapshot);
    END IF;
    RETURN NEW;
  END IF;

  -- Evaluate OLD origin, not editable NEW classification or the actor's current role.
  v_warehouse := public.pr2_warehouse_preparer_origin(OLD.id);
  IF NOT v_warehouse THEN RETURN NEW; END IF;
  IF ROW(NEW.id,NEW.pr1_id,NEW.prepared_by_id,NEW.generated_by,NEW.prepared_by_position_snapshot,NEW.prepared_at)
    IS DISTINCT FROM ROW(OLD.id,OLD.pr1_id,OLD.prepared_by_id,OLD.generated_by,OLD.prepared_by_position_snapshot,OLD.prepared_at) THEN
    RAISE EXCEPTION 'The saved warehouse preparer account cannot be replaced.' USING ERRCODE = '55000';
  END IF;
  IF NEW.prepared_by_name_snapshot IS DISTINCT FROM OLD.prepared_by_name_snapshot THEN
    SELECT EXISTS (SELECT 1 FROM public.approval_instances i WHERE i.document_type='PR2' AND i.document_id=OLD.id)
      OR EXISTS (SELECT 1 FROM public.audit_logs a WHERE a.document_type='PR2' AND a.document_id=OLD.id AND a.action='PR2_SUBMITTED_FOR_APPROVAL') INTO v_submitted;
    IF TG_TABLE_NAME = 'pr2_requests_archive' OR OLD.status <> 'draft' OR v_submitted THEN
      RAISE EXCEPTION 'Prepared by name is locked after PR2 submission.' USING ERRCODE = '55000';
    END IF;
    IF nullif(btrim(NEW.prepared_by_name_snapshot), '') IS NULL THEN
      RAISE EXCEPTION 'Prepared by name is required.' USING ERRCODE = '23514';
    END IF;
    NEW.prepared_by_name_snapshot := btrim(NEW.prepared_by_name_snapshot);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_pr2_warehouse_preparer() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER guard_pr2_warehouse_preparer BEFORE INSERT OR UPDATE ON public.pr2_requests
  FOR EACH ROW EXECUTE FUNCTION public.guard_pr2_warehouse_preparer();
CREATE TRIGGER guard_pr2_archive_preparer BEFORE INSERT OR UPDATE ON public.pr2_requests_archive
  FOR EACH ROW EXECUTE FUNCTION public.guard_pr2_warehouse_preparer();

CREATE FUNCTION public.guard_pr2_preparer_submission()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_name text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.document_type='PR2' AND public.pr2_warehouse_preparer_origin(OLD.document_id)
      AND ROW(NEW.document_type,NEW.document_id) IS DISTINCT FROM ROW(OLD.document_type,OLD.document_id) THEN
      RAISE EXCEPTION 'Submitted PR2 preparer history cannot be detached.' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.document_type <> 'PR2' THEN RETURN NEW; END IF;
  -- The row lock serializes the first instance with a concurrent name UPDATE.
  SELECT prepared_by_name_snapshot INTO v_name FROM public.pr2_requests WHERE id=NEW.document_id FOR UPDATE;
  IF public.pr2_warehouse_preparer_origin(NEW.document_id)
    AND nullif(btrim(v_name), '') IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.approval_instances i WHERE i.document_type='PR2' AND i.document_id=NEW.document_id) THEN
    RAISE EXCEPTION 'Prepared by name is required before PR2 submission.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_pr2_preparer_submission() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER guard_pr2_preparer_submission BEFORE INSERT OR UPDATE ON public.approval_instances
  FOR EACH ROW EXECUTE FUNCTION public.guard_pr2_preparer_submission();
