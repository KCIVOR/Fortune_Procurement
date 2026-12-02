/*
  Per-item supplier invitation for RFQs.

  Problem
    An invitation is a single rfq_suppliers row (rfq_id + supplier_id) with no item link, so
    every assigned supplier can read every item of the request (is_supplier_assigned_to_pr1/pr2)
    and quote any of them.

  Change
    1. rfq_suppliers.item_scope ('all' | 'selected'), default 'all' -> every existing row keeps
       today's behaviour; no backfill.
    2. rfq_supplier_items: the items a 'selected' supplier is invited for. Written only through
       set_rfq_supplier_item_scope() (no INSERT/UPDATE/DELETE policy).
    3. Helper functions + replaced supplier read policies so an invited-for-item-1-only supplier
       cannot read the other items, their attachments, warehouse lines or storage objects.
    4. Supplier quote INSERT/UPDATE checks require the item to be in scope.
    5. Guard trigger: a supplier cannot widen their own item_scope (they can UPDATE their own
       rfq_suppliers row).
    6. set_rfq_supplier_item_scope(): Procurement-only, atomic edit of a supplier's items.
       Removing an item deletes that supplier's quote on it (attachments + substitute decision
       cascade) and any award on it; adding items to a submitted supplier returns it to 'invited'.

  Not changed: can_read_pr1, can_read_pr2_raw_material, can_read_warehouse_validation,
  is_supplier_assigned_to_pr1/pr2 (item gating is layered on at the policy that returns item
  rows). Header tables (pr1_requests / pr2_requests) stay readable to assigned suppliers.

  Idempotent: IF NOT EXISTS / CREATE OR REPLACE / DROP POLICY IF EXISTS.
*/

-- ─── 1. Scope column ──────────────────────────────────────────────────────────

ALTER TABLE public.rfq_suppliers
  ADD COLUMN IF NOT EXISTS item_scope text NOT NULL DEFAULT 'all'
  CHECK (item_scope IN ('all', 'selected'));

-- ─── 2. Scoped items ──────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.rfq_supplier_items (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_supplier_id uuid        NOT NULL REFERENCES public.rfq_suppliers(id) ON DELETE CASCADE,
  pr1_item_id     uuid        REFERENCES public.pr1_items(id) ON DELETE CASCADE,
  pr2_item_id     uuid        REFERENCES public.pr2_items(id) ON DELETE CASCADE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rfq_supplier_items_one_ref CHECK (num_nonnulls(pr1_item_id, pr2_item_id) = 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS rfq_supplier_items_unique
  ON public.rfq_supplier_items (rfq_supplier_id, pr1_item_id, pr2_item_id) NULLS NOT DISTINCT;

ALTER TABLE public.rfq_supplier_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.rfq_supplier_items FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.rfq_supplier_items FROM authenticated;
GRANT SELECT ON public.rfq_supplier_items TO authenticated;

DROP POLICY IF EXISTS "Procurement can view rfq_supplier_items" ON public.rfq_supplier_items;
CREATE POLICY "Procurement can view rfq_supplier_items"
  ON public.rfq_supplier_items FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p JOIN public.roles r ON r.id = p.role_id
      WHERE p.id = auth.uid() AND r.name = 'procurement'
    )
  );

DROP POLICY IF EXISTS "Directors can view rfq_supplier_items" ON public.rfq_supplier_items;
CREATE POLICY "Directors can view rfq_supplier_items"
  ON public.rfq_supplier_items FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.profiles p
      JOIN public.roles r ON r.id = p.role_id
      JOIN public.positions pos ON pos.id = p.position_id
      WHERE p.id = auth.uid()
        AND r.name = 'approver'
        AND pos.title = ANY (ARRAY['Director', 'Finance Director'])
    )
  );

DROP POLICY IF EXISTS "Requestors can view rfq_supplier_items for their own PRs" ON public.rfq_supplier_items;
CREATE POLICY "Requestors can view rfq_supplier_items for their own PRs"
  ON public.rfq_supplier_items FOR SELECT TO authenticated
  USING (public.is_own_rfq_supplier(rfq_supplier_id));

DROP POLICY IF EXISTS "Suppliers can view own rfq_supplier_items" ON public.rfq_supplier_items;
CREATE POLICY "Suppliers can view own rfq_supplier_items"
  ON public.rfq_supplier_items FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.rfq_suppliers rs
      WHERE rs.id = rfq_supplier_items.rfq_supplier_id
        AND rs.supplier_id = auth.uid()
    )
  );

-- ─── 3. Helper functions ──────────────────────────────────────────────────────

-- Does this rfq_suppliers row cover the item? Either id may be passed (a PR1-based RFQ
-- stores pr1_item_id rows; a PR2-native RFQ stores pr2_item_id rows).
CREATE OR REPLACE FUNCTION public.rfq_supplier_covers_item(
  p_rfq_supplier_id uuid,
  p_pr1_item_id     uuid,
  p_pr2_item_id     uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.rfq_suppliers rs
    WHERE rs.id = p_rfq_supplier_id
      AND (
        rs.item_scope = 'all'
        OR EXISTS (
          SELECT 1
          FROM public.rfq_supplier_items rsi
          WHERE rsi.rfq_supplier_id = rs.id
            AND (
              (p_pr1_item_id IS NOT NULL AND rsi.pr1_item_id = p_pr1_item_id)
              OR (p_pr2_item_id IS NOT NULL AND rsi.pr2_item_id = p_pr2_item_id)
            )
        )
      )
  );
$$;

-- Can the calling supplier see this PR1 item (assigned to an RFQ of the PR1 that covers it)?
CREATE OR REPLACE FUNCTION public.supplier_can_read_pr1_item(p_pr1_id uuid, p_item_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_role('supplier')
    AND EXISTS (
      SELECT 1
      FROM public.rfq_batches rb
      JOIN public.rfq_suppliers rs ON rs.rfq_id = rb.id
      WHERE rb.pr1_id = p_pr1_id
        AND rs.supplier_id = auth.uid()
        AND public.rfq_supplier_covers_item(rs.id, p_item_id, NULL)
    );
$$;

-- Can the calling supplier see this PR2 item? A PR2 item maps to its PR1 item (pr1_item_id)
-- for PR1-based RFQs, or is itself the scoped id for PR2-native RFQs.
CREATE OR REPLACE FUNCTION public.supplier_can_read_pr2_item(p_pr2_id uuid, p_item_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_role('supplier')
    AND EXISTS (
      SELECT 1
      FROM public.rfq_batches rb
      JOIN public.rfq_suppliers rs ON rs.rfq_id = rb.id
      WHERE rb.pr2_id = p_pr2_id
        AND rs.supplier_id = auth.uid()
        AND public.rfq_supplier_covers_item(
              rs.id,
              (SELECT pi.pr1_item_id FROM public.pr2_items pi WHERE pi.id = p_item_id),
              p_item_id
            )
    );
$$;

-- Warehouse validation line -> its PR1 item.
CREATE OR REPLACE FUNCTION public.supplier_can_read_validation_item(p_validation_id uuid, p_pr1_item_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.warehouse_validations wv
    WHERE wv.id = p_validation_id
      AND public.supplier_can_read_pr1_item(wv.pr1_id, p_pr1_item_id)
  );
$$;

-- Storage object paths are pr1/<pr1_id>/<pr1_item_id>/<file> and pr2/<pr2_id>/<pr2_item_id>/<file>.
-- CASE guarantees the uuid cast only runs on well-formed segments.
CREATE OR REPLACE FUNCTION public.supplier_can_read_pr1_item_path(p_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN split_part(p_name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND split_part(p_name, '/', 3) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN public.supplier_can_read_pr1_item(split_part(p_name, '/', 2)::uuid, split_part(p_name, '/', 3)::uuid)
    ELSE false
  END;
$$;

CREATE OR REPLACE FUNCTION public.supplier_can_read_pr2_item_path(p_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN split_part(p_name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND split_part(p_name, '/', 3) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN public.supplier_can_read_pr2_item(split_part(p_name, '/', 2)::uuid, split_part(p_name, '/', 3)::uuid)
    ELSE false
  END;
$$;

GRANT EXECUTE ON FUNCTION public.rfq_supplier_covers_item(uuid, uuid, uuid)  TO authenticated;
GRANT EXECUTE ON FUNCTION public.supplier_can_read_pr1_item(uuid, uuid)       TO authenticated;
GRANT EXECUTE ON FUNCTION public.supplier_can_read_pr2_item(uuid, uuid)       TO authenticated;
GRANT EXECUTE ON FUNCTION public.supplier_can_read_validation_item(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.supplier_can_read_pr1_item_path(text)        TO authenticated;
GRANT EXECUTE ON FUNCTION public.supplier_can_read_pr2_item_path(text)        TO authenticated;

-- ─── 4. Guard: a supplier cannot widen their own scope ────────────────────────

CREATE OR REPLACE FUNCTION public.guard_rfq_supplier_item_scope()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.item_scope IS DISTINCT FROM OLD.item_scope
     AND auth.uid() IS NOT NULL
     AND NOT public.is_role('procurement') THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_rfq_supplier_item_scope ON public.rfq_suppliers;
CREATE TRIGGER trg_guard_rfq_supplier_item_scope
  BEFORE UPDATE ON public.rfq_suppliers
  FOR EACH ROW EXECUTE FUNCTION public.guard_rfq_supplier_item_scope();

-- ─── 5. RPC: Procurement edits a supplier's items atomically ──────────────────

CREATE OR REPLACE FUNCTION public.set_rfq_supplier_item_scope(
  p_rfq_supplier_id uuid,
  p_scope           text,
  p_item_ids        uuid[] DEFAULT '{}'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rs        public.rfq_suppliers%ROWTYPE;
  v_rfq       public.rfq_batches%ROWTYPE;
  v_new       uuid[];
  v_universe  uuid[];
  v_old       uuid[];
  v_target    uuid[];
  v_removed   uuid[];
  v_added     uuid[];
  v_valid     int;
BEGIN
  IF NOT public.is_role('procurement') THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_rs FROM public.rfq_suppliers WHERE id = p_rfq_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_rs.is_external THEN
    RAISE EXCEPTION 'invalid_items';
  END IF;

  SELECT * INTO v_rfq FROM public.rfq_batches WHERE id = v_rs.rfq_id;
  IF NOT FOUND OR v_rfq.status NOT IN ('draft', 'open') THEN
    RAISE EXCEPTION 'rfq_not_editable';
  END IF;

  IF p_scope IS NULL OR p_scope NOT IN ('all', 'selected') THEN
    RAISE EXCEPTION 'invalid_items';
  END IF;

  v_new := ARRAY(SELECT DISTINCT unnest(COALESCE(p_item_ids, '{}'::uuid[])));

  IF v_rfq.pr1_id IS NOT NULL THEN
    v_universe := ARRAY(SELECT id FROM public.pr1_items WHERE pr1_id = v_rfq.pr1_id);
  ELSE
    v_universe := ARRAY(SELECT id FROM public.pr2_items WHERE pr2_id = v_rfq.pr2_id);
  END IF;

  IF p_scope = 'selected' THEN
    IF cardinality(v_new) = 0 THEN
      RAISE EXCEPTION 'invalid_items';
    END IF;
    SELECT count(*) INTO v_valid FROM unnest(v_new) AS x(id) WHERE x.id = ANY (v_universe);
    IF v_valid <> cardinality(v_new) THEN
      RAISE EXCEPTION 'invalid_items';
    END IF;
  END IF;

  IF v_rs.item_scope = 'all' THEN
    v_old := v_universe;
  ELSE
    v_old := ARRAY(
      SELECT COALESCE(pr1_item_id, pr2_item_id)
      FROM public.rfq_supplier_items
      WHERE rfq_supplier_id = p_rfq_supplier_id
    );
  END IF;

  IF p_scope = 'all' THEN
    v_target := v_universe;
  ELSE
    v_target := v_new;
  END IF;

  v_removed := ARRAY(SELECT unnest(v_old) EXCEPT SELECT unnest(v_target));
  v_added   := ARRAY(SELECT unnest(v_target) EXCEPT SELECT unnest(v_old));

  -- A removed item whose quote already fed a PR2 line cannot be dropped.
  IF cardinality(v_removed) > 0 AND EXISTS (
    SELECT 1
    FROM public.rfq_item_quotes q
    JOIN public.pr2_items pi ON pi.rfq_item_quote_id = q.id
    WHERE q.rfq_supplier_id = p_rfq_supplier_id
      AND (q.pr1_item_id = ANY (v_removed) OR q.pr2_item_id = ANY (v_removed))
  ) THEN
    RAISE EXCEPTION 'item_in_use';
  END IF;

  IF cardinality(v_removed) > 0 THEN
    DELETE FROM public.supplier_item_selections
    WHERE rfq_id = v_rs.rfq_id
      AND selected_rfq_supplier_id = p_rfq_supplier_id
      AND (pr1_item_id = ANY (v_removed) OR pr2_item_id = ANY (v_removed));

    -- rfq_quote_attachments and substitute_decisions cascade from the quote.
    DELETE FROM public.rfq_item_quotes
    WHERE rfq_supplier_id = p_rfq_supplier_id
      AND (pr1_item_id = ANY (v_removed) OR pr2_item_id = ANY (v_removed));
  END IF;

  DELETE FROM public.rfq_supplier_items WHERE rfq_supplier_id = p_rfq_supplier_id;
  IF p_scope = 'selected' THEN
    IF v_rfq.pr1_id IS NOT NULL THEN
      INSERT INTO public.rfq_supplier_items (rfq_supplier_id, pr1_item_id)
      SELECT p_rfq_supplier_id, x.id FROM unnest(v_new) AS x(id);
    ELSE
      INSERT INTO public.rfq_supplier_items (rfq_supplier_id, pr2_item_id)
      SELECT p_rfq_supplier_id, x.id FROM unnest(v_new) AS x(id);
    END IF;
  END IF;

  UPDATE public.rfq_suppliers
  SET item_scope   = p_scope,
      status       = CASE WHEN cardinality(v_added) > 0 AND status = 'submitted' THEN 'invited' ELSE status END,
      responded_at = CASE WHEN cardinality(v_added) > 0 AND status = 'submitted' THEN NULL ELSE responded_at END
  WHERE id = p_rfq_supplier_id;

  INSERT INTO public.audit_logs (actor_id, action, document_type, document_id, payload)
  VALUES (
    auth.uid(),
    'RFQ_SUPPLIER_ITEMS_UPDATED',
    'RFQ',
    v_rs.rfq_id,
    jsonb_build_object(
      'rfq_supplier_id', p_rfq_supplier_id,
      'scope',           p_scope,
      'item_count',      cardinality(v_target),
      'added_count',     cardinality(v_added),
      'removed_count',   cardinality(v_removed)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_rfq_supplier_item_scope(uuid, text, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_rfq_supplier_item_scope(uuid, text, uuid[]) TO authenticated;

-- ─── 6. Supplier item-read policies (live definition + scope condition) ───────

DROP POLICY IF EXISTS "Scoped users can read PR1 items" ON public.pr1_items;
CREATE POLICY "Scoped users can read PR1 items"
  ON public.pr1_items FOR SELECT TO authenticated
  USING (
    public.can_read_pr1(pr1_id)
    AND (NOT public.is_role('supplier') OR public.supplier_can_read_pr1_item(pr1_id, id))
  );

DROP POLICY IF EXISTS "pr1_attachments_select" ON public.pr1_attachments;
CREATE POLICY "pr1_attachments_select"
  ON public.pr1_attachments FOR SELECT TO authenticated
  USING (
    public.can_read_pr1(pr1_id)
    AND (NOT public.is_role('supplier') OR public.supplier_can_read_pr1_item(pr1_id, pr1_item_id))
  );

DROP POLICY IF EXISTS "Scoped users can read validation items" ON public.warehouse_validation_items;
CREATE POLICY "Scoped users can read validation items"
  ON public.warehouse_validation_items FOR SELECT TO authenticated
  USING (
    public.can_read_warehouse_validation(validation_id)
    AND (NOT public.is_role('supplier') OR public.supplier_can_read_validation_item(validation_id, pr1_item_id))
  );

DROP POLICY IF EXISTS "Suppliers can read assigned pr2_items" ON public.pr2_items;
CREATE POLICY "Suppliers can read assigned pr2_items"
  ON public.pr2_items FOR SELECT TO authenticated
  USING (public.supplier_can_read_pr2_item(pr2_id, id));

DROP POLICY IF EXISTS "pr2_item_attachments_select" ON public.pr2_item_attachments;
CREATE POLICY "pr2_item_attachments_select"
  ON public.pr2_item_attachments FOR SELECT TO authenticated
  USING (
    public.can_read_pr2_raw_material(pr2_id)
    AND (NOT public.is_role('supplier') OR public.supplier_can_read_pr2_item(pr2_id, pr2_item_id))
  );

DROP POLICY IF EXISTS "pr1_attachments_storage_download" ON storage.objects;
CREATE POLICY "pr1_attachments_storage_download"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'pr1-attachments'
    AND split_part(name, '/', 1) = 'pr1'
    AND public.can_read_pr1((split_part(name, '/', 2))::uuid)
    AND (NOT public.is_role('supplier') OR public.supplier_can_read_pr1_item_path(name))
  );

DROP POLICY IF EXISTS "pr2_item_attachments_storage_download" ON storage.objects;
CREATE POLICY "pr2_item_attachments_storage_download"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'pr2-item-attachments'
    AND split_part(name, '/', 1) = 'pr2'
    AND public.can_read_pr2_raw_material((split_part(name, '/', 2))::uuid)
    AND (NOT public.is_role('supplier') OR public.supplier_can_read_pr2_item_path(name))
  );

-- ─── 7. Supplier quote writes must target an item in scope ────────────────────

DROP POLICY IF EXISTS "Suppliers can insert own quotes" ON public.rfq_item_quotes;
CREATE POLICY "Suppliers can insert own quotes"
  ON public.rfq_item_quotes FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.rfq_suppliers rs
      WHERE rs.id = rfq_item_quotes.rfq_supplier_id
        AND rs.supplier_id = auth.uid()
    )
    AND public.rfq_supplier_covers_item(
          rfq_item_quotes.rfq_supplier_id,
          rfq_item_quotes.pr1_item_id,
          rfq_item_quotes.pr2_item_id
        )
  );

DROP POLICY IF EXISTS "Suppliers can update own quotes" ON public.rfq_item_quotes;
CREATE POLICY "Suppliers can update own quotes"
  ON public.rfq_item_quotes FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.rfq_suppliers rs
      WHERE rs.id = rfq_item_quotes.rfq_supplier_id
        AND rs.supplier_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.rfq_suppliers rs
      WHERE rs.id = rfq_item_quotes.rfq_supplier_id
        AND rs.supplier_id = auth.uid()
    )
    AND public.rfq_supplier_covers_item(
          rfq_item_quotes.rfq_supplier_id,
          rfq_item_quotes.pr1_item_id,
          rfq_item_quotes.pr2_item_id
        )
  );
