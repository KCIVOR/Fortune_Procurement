-- Keep the existing origin snapshot trustworthy at creation, before the app audit.
-- UPDATE identity is already frozen by guard_pr2_warehouse_preparer.
CREATE FUNCTION public.guard_pr2_preparer_origin_identity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_position text; v_warehouse boolean;
BEGIN
  SELECT r.name = 'warehouse', pos.title INTO v_warehouse, v_position
  FROM public.profiles p JOIN public.roles r ON r.id = p.role_id
  LEFT JOIN public.positions pos ON pos.id = p.position_id WHERE p.id = auth.uid();
  IF v_warehouse AND (NEW.pr1_id IS NULL OR NEW.prepared_by_position_snapshot IS DISTINCT FROM v_position) THEN
    RAISE EXCEPTION 'Warehouse preparer origin must match the authenticated account.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_pr2_preparer_origin_identity() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER guard_pr2_preparer_origin_identity BEFORE INSERT ON public.pr2_requests
  FOR EACH ROW EXECUTE FUNCTION public.guard_pr2_preparer_origin_identity();
