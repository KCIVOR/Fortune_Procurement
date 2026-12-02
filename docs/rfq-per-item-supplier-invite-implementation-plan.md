# RFQ Per-Item Supplier Invitation Implementation Plan

**Goal:** When Procurement canvasses suppliers on an RFQ, they can choose, per supplier, either "all items" (today's behaviour) or only specific items, so a supplier never sees or quotes items they were not invited for.
**Root cause:** An invitation is a single `rfq_suppliers` row (`rfq_id` + `supplier_id`) with no item link (`lib/canvassing.ts:1607-1613`). Every supplier-facing read then returns the whole PR: the quotation page loads all `pr1_items`/`pr2_items` (`lib/canvassing.ts:3446-3449`, `3418-3422`), and the database lets any assigned supplier read every item of that PR (`is_supplier_assigned_to_pr1/pr2`, live policies `Scoped users can read PR1 items` = `can_read_pr1(pr1_id)`, `Suppliers can read assigned pr2_items`).
**Approach:** Add an explicit per-supplier item scope (`rfq_suppliers.item_scope` + new `rfq_supplier_items` table) written only by Procurement through one atomic RPC; filter every supplier-facing app read by it; and add the same scope check to the database policies that expose item data to suppliers so the restriction cannot be bypassed from the browser. Nothing else changes.
**Tech stack:** Next.js 13 app (`package.json`), Supabase (Postgres 17, RLS), TypeScript. No test runner script exists in `package.json`; project tests are Node `node:test` files under `scripts/*.cjs` (e.g. `scripts/test-wishlist-rls.cjs`).
**Source:** User request in session 2026-12-03. Expected result, quoted: "they want to add a new feature where for each item, they can choose which supplier to only send, so the unrelated supplier wont see the other item." Confirmed decisions: DB migration allowed if required; applies to all RFQ types; keep "invite all" next to the new per-item option; Procurement can change a supplier's items any time (quotes on removed items are removed); issuing is blocked while any item has no supplier. Hard rule (user, 2026-12-03): no unrelated code or migration changes; ask, never assume.

## Open questions (resolve before implementing)

| # | Question | Why it matters | Recommended answer |
| --- | --- | --- | --- |
| 1 | External vendors (`is_external`, entered by Procurement, never invited): should they stay as "all items", with Procurement free to enter a quote for any item as today? | They have no portal, so nothing can leak; scoping them would change `docs/external-vendor-rfq-implementation-plan.md` behaviour. | Yes. Out of scope; external rows keep `item_scope = 'all'` and the UI shows no scope control for them. |
| 2 | The PR header (PR number, department, purpose, requestor) stays readable to every assigned supplier. If the purpose text mentions other items, they can still read that. Keep? | RLS gates items, not the header. Hiding the header would break the quotation page. | Keep the header visible; only item rows, item attachments and warehouse lines are scoped. |
| 3 | Procurement adds items to a supplier who already submitted. Should that supplier return to "Awaiting Response" (status back to `invited`, new notification) so they can quote the added items? | A `submitted` supplier today cannot respond again (`app/supplier/quotations/page.tsx:234`), so new items would be unreachable. | Yes: set status back to `invited`, clear `responded_at`, keep existing quotes, notify. |
| 4 | When a supplier's items are removed, the database rows (quote, quote attachments, substitute decision) are deleted but files already uploaded to storage cannot be deleted by Procurement (storage delete policy is owner/admin only). Accept orphaned files? | The "quotes on removed items removed" decision cannot reach storage without a wider policy. | Accept orphaned files; they become unreachable because the attachment rows are gone. |
| 5 | Production data and policies could not be inspected (the Supabase plugin only sees the staging project). Confirm the plan may assume production matches the staging policies, and that the migration is applied to staging first? | Policies were rewritten across many migrations; live definitions already differ from the migration files (e.g. `can_read_pr1`). | Yes, but re-read each policy with `pg_policies` on the target project immediately before applying. |
| 6 | Staging has no PR1/PR2/RFQ data (counts below). Verification in the browser needs test data created in staging. May I seed clearly labelled test data in staging only (never production)? | Without data, the end-to-end check cannot run. | Yes, staging only, labelled `TEST ONLY — STAGING`. |

---

## Live database/system validation: 2026-12-03

Read-only `SELECT`/catalog queries against the staging project `egxnyeprlsynptdydmky` ("Procurement Staging"). No data changed. Production was not reachable and is **UNVERIFIED**.

1. **Staging holds no workflow data:** `rfq_batches` 0, `rfq_suppliers` 0, `rfq_item_quotes` 0, `pr1_requests` 0, `pr1_items` 0, `pr2_requests` 0, `pr2_items` 0; 3 supplier profiles. So no backfill is exercised on staging, and the browser check needs seeded data (open question 6).
2. **Columns:** `rfq_suppliers(id, rfq_id, supplier_id, supplier_name_snapshot, status, invited_at, responded_at, created_at, is_external)`. `status` CHECK `invited|submitted|declined`. `rfq_item_quotes` has both `pr1_item_id` and `pr2_item_id` (nullable) with CHECK `rfq_item_quotes_line_ref_chk` (at least one not null).
3. **Item identity:** a PR1 RFQ line id is `pr1_items.id`; a PR2-native RFQ line id is `pr2_items.id` (`lib/canvassing.ts:3446-3449` and `3430-3438`; quote lookups use `(pr1_item_id ?? pr2_item_id) === item.id` at `lib/canvassing.ts:1180-1186`).
4. **Item-visibility policies a supplier can currently pass for every item of an assigned PR** (all SELECT):
   - `pr1_items` "Scoped users can read PR1 items": `can_read_pr1(pr1_id)`.
   - `pr1_attachments` `pr1_attachments_select`: `can_read_pr1(pr1_id)`.
   - `warehouse_validation_items` "Scoped users can read validation items": `can_read_warehouse_validation(validation_id)`.
   - `pr2_items` "Suppliers can read assigned pr2_items": `is_supplier_assigned_to_pr2(pr2_id)`.
   - `pr2_item_attachments` `pr2_item_attachments_select`: `can_read_pr2_raw_material(pr2_id)`.
   - Storage `pr1_attachments_storage_download` (object path `pr1/<pr1_id>/<pr1_item_id>/...`, `lib/pr1.ts:1272`) and `pr2_item_attachments_storage_download` (`pr2/<pr2_id>/<pr2_item_id>/...`, `lib/pr2-planning.ts:734`): both decide on the PR id only.
   - Header tables `pr1_requests` / `pr2_requests` are also readable (`can_read_pr1(id)`, `is_supplier_assigned_to_pr2(id)`); unchanged (open question 2).
5. **Functions are SECURITY DEFINER and use `is_role()`** (`is_role` prosecdef = true). `is_supplier_assigned_to_pr1/pr2` check only "any `rfq_suppliers` row for this supplier on any RFQ of the PR".
6. **Write policies on `rfq_suppliers`:** INSERT procurement only; UPDATE procurement, plus "Suppliers can update own rfq_suppliers status" (`USING/WITH CHECK supplier_id = auth.uid()`, **no column restriction**). Therefore a supplier can update any column of their own row; a new `item_scope` column on that table needs a guard (see Phase 1).
7. **Write policies on `rfq_item_quotes`:** INSERT procurement and "Suppliers can insert own quotes"; UPDATE procurement and "Suppliers can update own quotes"; **no DELETE policy for any role**. Supplier INSERT/UPDATE checks only that the `rfq_supplier_id` belongs to the supplier, not which item. A supplier could therefore insert a quote for an unassigned item id directly.
8. **Triggers:** `rfq_item_quotes`: `trg_unselect_on_quote_change` (AFTER UPDATE, `unselect_selections_on_quote_change`, SECURITY DEFINER). `rfq_suppliers`: none. `rfq_batches`: `wic_rfq_codes`.
9. **Foreign keys onto quotes/suppliers:** `substitute_decisions.rfq_item_quote_id` and `rfq_quote_attachments.rfq_item_quote_id` are `ON DELETE CASCADE`; `pr2_items.rfq_item_quote_id` is NO ACTION; `supplier_item_selections.selected_rfq_supplier_id` and `pr2_items.selected_rfq_supplier_id` are NO ACTION; `supplier_item_selections` has a procurement DELETE policy.

## Audit findings

1. **Single creation path for invitations.** `assignSuppliers()` (`lib/canvassing.ts:1528`) is called from exactly one place, `app/rfq/[id]/page.tsx:410` (`handleAssign`). External vendors are created separately by `addExternalVendorToRfq` (`lib/canvassing.ts:1690`, row `status 'submitted'`, `is_external true`). `fetchRfqDetail` has no other writer of `rfq_suppliers`.
2. **Notifications are per `rfq_suppliers` row, not per item.** `assignSuppliers` notifies new suppliers only when the RFQ is already `open` (`lib/canvassing.ts:1642-1678`); `issueRfq` notifies every non-external supplier row and emails them (`lib/canvassing.ts:1856-1928`). Both message the same generic text and link `/supplier/quotations/<rfq_supplier_id>`. Neither lists items, so message text does not leak; the link target does, until scoped.
3. **Supplier-facing readers that must be scoped** (all return full PR item lists today):
   - `fetchSupplierQuoteDetail` (`lib/canvassing.ts:3377-3494`): items and `attachments`.
   - `fetchSupplierInbox` / `fetchSupplierInboxPaged`: `item_count` from `fetchRfqLineCountsByPr1Id` / `fetchRfqLineCountsByPr2Id` (`lib/canvassing.ts:3213`, `3333`), used for "x/y quoted" at `app/supplier/quotations/page.tsx:235-252`.
   - `submitSupplierQuotation` (`lib/canvassing.ts:3517-3700`): upserts whatever item ids the client sends (`:3635-3638`); no server check that the item is assigned.
   - `lib/compliance-dashboard.ts:64-100`: reads the supplier's own quotes then `pr1_items` for those quote item ids; unaffected because quotes only exist for assigned items.
4. **Procurement-facing readers.** `fetchRfqDetail` (`lib/canvassing.ts:881`) builds `suppliers`, `items`, `quotes`; `buildQuoteMatrix` (`lib/canvassing.ts:1172`) produces one cell per supplier x item, and an empty cell is today indistinguishable from "not yet quoted". `app/rfq/[id]/page.tsx:399` (`allItemsSelected`) and `handleIssue` (`:452`) drive close/issue. `issueRfq` has no pre-check today.
5. **Other consumers of `rfq_suppliers`/`rfq_item_quotes` that assume nothing about scope** (checked, no change needed): `lib/pr2-rfq-sync.ts:101-111,299-309` (read only winning suppliers' quotes), `lib/po.ts:404,684` (read winning supplier rows), `lib/canvassing.ts:2269` (`saveItemSelection` requires an existing quote for the supplier/line), substitute inbox readers `:2460,2779,2905`.
6. **UI surfaces.** Button "Canvass Supplier" (`app/rfq/[id]/page.tsx:760-767`) opens `AssignSuppliersModal` (`components/canvassing/AssignSuppliersModal.tsx`), which only collects `selectedIds: Set<string>` (supplier ids). The matrix is rendered by `MatrixRow` in `app/rfq/[id]/page.tsx` (`matrix.map` at `:1067`). Types: `RfqSupplier` (`types/canvassing.ts:105`), `RfqDetailView` (`:226`), `QuoteMatrixRow` (`:270`), `SupplierRfqInboxRow` (`:327`).
7. **Existing representations of "which items does this supplier cover":** none. `rfq_item_quotes` rows exist only after a supplier submits, so they cannot define the invitation. A new explicit scope is required; no competing source of truth is created.
8. **Prior decisions found.** `docs/external-vendor-rfq-implementation-plan.md` (parallel path gated on `is_external`; registered-supplier path must stay unaffected when `is_external` is false). `supabase-migration-practice` memory: file in `supabase/migrations/`, apply with MCP `apply_migration`, then `supabase migration repair`; confirm the project ref first. No prior decision about per-item invitations found.
9. **Tooling.** `package.json` scripts: `dev`, `build`, `start`, `lint` (`next lint`), `typecheck` (`tsc --noEmit`). Tests: `node --test scripts/<name>.cjs`. Nearest harness to copy: `scripts/test-wishlist-rls.cjs` (migration SQL assertions) and `scripts/test-rfq-approver-readonly.cjs` (compiles `app/rfq/[id]/page.tsx` and renders it).
10. **Per-variant support.**

| Variant | Supplier read path | Scope applies | Change needed |
| --- | --- | --- | --- |
| PR1 goods RFQ | `pr1_items`, `pr1_attachments`, `warehouse_validation_items` | Yes | App filter + policies |
| PR1 services RFQ | same as goods | Yes | same |
| PR2-native RFQ (raw material / services, `rfq_batches.pr1_id IS NULL`) | `pr2_items`, `pr2_item_attachments` | Yes | App filter + policies |
| External vendor rows | none (no portal) | No (open question 1) | none |

---

## Scope and constraints

### In scope
- New `rfq_suppliers.item_scope` column, new `rfq_supplier_items` table, helper functions, one RPC, one guard trigger, and the supplier-read policy changes listed in Phase 1.
- Canvass modal: per-supplier "All items / Selected items" choice with an item checklist; an "edit items" action for suppliers already on the RFQ.
- Matrix: cells for a supplier/item pair that is not in scope show "Not invited" instead of an empty quote cell.
- Issue-RFQ pre-check: block issuing while any item has no covering supplier (external vendors count as covering all items).
- Supplier pages: only assigned items.

### Out of scope: do not change
- PR1/PR2 creation, warehouse validation, selection/award, PO generation, GRN, and substitute decision logic.
- External vendor flow and policies.
- `can_read_pr1`, `can_read_pr2_raw_material`, `can_read_warehouse_validation`, `is_supplier_assigned_to_pr1/pr2` definitions (left untouched; item gating is layered on at the policy that returns item rows).
- The existing "Suppliers can update own rfq_suppliers status" policy (a known broad policy; only the new column is guarded).
- Any other migration, the local uncommitted edit to `20260731093000_heal_pr2_request_type.sql`, and `supabase/.temp/*`.

### Non-negotiable safety constraints
- Authorization lives in the database: the UI hiding an item is never the control. Supplier read policies and quote INSERT/UPDATE checks enforce scope.
- `item_scope` and `rfq_supplier_items` are written only by Procurement (RPC/RLS); a supplier must not be able to widen their own scope.
- Fail closed: `item_scope = 'selected'` with zero rows exposes no items.
- Existing rows keep behaviour: default `'all'`, no backfill needed.
- Forward-only migration; never edit an applied migration. Apply to staging first.

### Contract

RPC `public.set_rfq_supplier_item_scope(p_rfq_supplier_id uuid, p_scope text, p_item_ids uuid[]) returns void`, SECURITY DEFINER, `SET search_path = public`:
- Caller must be `is_role('procurement')`; else raise `not_authorized`.
- Target row must be non-external, belong to an RFQ in status `draft` or `open`; else raise `rfq_not_editable`.
- `p_scope` is `'all'` or `'selected'`; `'selected'` requires at least one id, and every id must belong to the RFQ's PR (`pr1_items.pr1_id = rfq_batches.pr1_id`, or `pr2_items.pr2_id = rfq_batches.pr2_id` when `pr1_id IS NULL`); else raise `invalid_items`.
- Computes removed items (previously covered, now not). If any removed item has a `pr2_items.rfq_item_quote_id` pointing at that supplier's quote, raise `item_in_use` (PR2 already generated from the quote).
- In one transaction: update `item_scope`; replace `rfq_supplier_items` rows; delete `supplier_item_selections` for this supplier on removed items; delete `rfq_item_quotes` for removed items (cascades `rfq_quote_attachments`, `substitute_decisions`); if items were added to a `submitted` supplier, set `status='invited'`, `responded_at=NULL` (open question 3 answer); write `audit_logs` row `RFQ_SUPPLIER_ITEMS_UPDATED`.

App function `assignSuppliers(rfqId, supplierIds, candidates, profile, itemScopeBySupplier?: Record<string, string[]>)`: a supplier id absent from the map is `'all'`; present means `'selected'` with those item ids (non-empty). After inserting `rfq_suppliers` rows it calls the RPC for scoped suppliers. Notification and email behaviour unchanged.

`issueRfq` pre-check: load RFQ items (same builder as `fetchRfqDetail`) and non-declined supplier coverage; if any item is uncovered, throw `Item(s) have no invited supplier: <item codes>`; UI shows the same message and the Issue button explains why it is disabled.

| Case | Actor | Input | Required outcome |
| --- | --- | --- | --- |
| Invite all (default) | Procurement | supplier chosen, scope "All items" | Row `item_scope='all'`; supplier sees every item; same as today |
| Invite selected | Procurement | supplier A items 1; supplier B items 2,3 | A sees only item 1, B only 2 and 3; B cannot read item 1's row, attachment, or warehouse line |
| Zero items selected | Procurement | scope "Selected", none ticked | Rejected (`invalid_items`); UI keeps Assign disabled |
| Edit items, remove one with a quote | Procurement | remove item 2 from B | B's quote, attachments, substitute decision, and any award on item 2 are deleted; B's remaining quotes intact |
| Edit items, add one after submit | Procurement | add item 4 to submitted B | B back to `invited`, notified, keeps existing quotes |
| Remove item after PR2 generated from the quote | Procurement | remove awarded item | Rejected `item_in_use` |
| Edit on closed RFQ | Procurement | any | Rejected `rfq_not_editable` |
| Unauthorized role calls RPC | Supplier | any | `not_authorized` |
| Supplier tries to widen own scope | Supplier (direct client) | `update rfq_suppliers set item_scope='all'` | Rejected by guard trigger |
| Supplier quotes an unassigned item | Supplier (direct client) | insert/update `rfq_item_quotes` for item 1 as B | Rejected by RLS check |
| Supplier reads unassigned item | Supplier (direct client) | select `pr1_items` / `pr2_items` / attachments / validation items / storage object for item 1 as B | 0 rows / not found |
| Issue with uncovered item | Procurement | issue RFQ | Blocked with the message above |
| Issue when all items covered | Procurement | issue RFQ | Issues; each supplier notified once |
| Historic RFQ row | existing supplier | none | `item_scope='all'`; behaviour identical |
| PR2-native RFQ | Procurement/Supplier | same cases using `pr2_item_id` | Same outcomes |
| External vendor | Procurement | add external vendor | No scope control; covers all items |

## Files

| File | Change | Responsibility |
| --- | --- | --- |
| `supabase/migrations/20261202192513_rfq_supplier_item_scope.sql` | New | Column, table, RLS, helper functions, RPC, guard trigger, supplier-read and quote-write policy changes |
| `types/canvassing.ts` | Edit | `RfqSupplier.item_scope`, scoped item ids on `RfqDetailView`, `QuoteMatrixRow` cell `not_invited` flag, supplier detail/inbox types unchanged in shape |
| `lib/canvassing.ts` | Edit | `assignSuppliers` scope param; new `setRfqSupplierItems` wrapper for the RPC; `fetchRfqDetail` loads scope rows; `buildQuoteMatrix` marks `not_invited`; `fetchSupplierQuoteDetail`, inbox counts, `submitSupplierQuotation` honour scope; `issueRfq` coverage pre-check |
| `components/canvassing/AssignSuppliersModal.tsx` | Edit | Per-supplier "All items / Selected items" with item checklist; new props for items and scope state |
| `components/canvassing/EditSupplierItemsModal.tsx` | New | Edit a supplier's items after invitation; warns about quote removal |
| `app/rfq/[id]/page.tsx` | Edit | Pass items/scope to modal, call new functions, show "Not invited" cell, "Edit items" action, Issue-block message |
| `scripts/test-rfq-supplier-item-scope.cjs` | New | Migration SQL assertions and `buildQuoteMatrix`/`issueRfq` logic tests |

## Phase 0: Failing tests first

### Task 0.1: Migration contract test
**File:** `scripts/test-rfq-supplier-item-scope.cjs`
- [ ] Write assertions (copying the style of `scripts/test-wishlist-rls.cjs`) that the migration file contains: `ADD COLUMN IF NOT EXISTS item_scope`, `CREATE TABLE IF NOT EXISTS public.rfq_supplier_items`, `ENABLE ROW LEVEL SECURITY`, `set_rfq_supplier_item_scope`, a guard trigger on `rfq_suppliers`, replacement of each policy listed in Phase 1 task 1.3, and no statement touching any other table.
- [ ] Run: `node --test scripts/test-rfq-supplier-item-scope.cjs`
- [ ] Expected: FAIL, migration file does not exist.

### Task 0.2: Matrix and issue logic test
**File:** `scripts/test-rfq-supplier-item-scope.cjs` (same file)
- [ ] Compile `lib/canvassing.ts` the way `scripts/test-rfq-approver-readonly.cjs` compiles pages, and assert `buildQuoteMatrix` marks a cell `not_invited` for a selected-scope supplier on an uncovered item, and does not for `item_scope='all'` or external vendors.
- [ ] Run the same command. Expected: FAIL (`not_invited` is undefined).

## Phase 1: Database migration (staging first)

### Task 1.1: Column, table, helper functions
**File:** `supabase/migrations/20261202192513_rfq_supplier_item_scope.sql`
- [ ] `ALTER TABLE public.rfq_suppliers ADD COLUMN IF NOT EXISTS item_scope text NOT NULL DEFAULT 'all' CHECK (item_scope IN ('all','selected'));`
- [ ] `CREATE TABLE IF NOT EXISTS public.rfq_supplier_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rfq_supplier_id uuid NOT NULL REFERENCES public.rfq_suppliers(id) ON DELETE CASCADE, pr1_item_id uuid, pr2_item_id uuid REFERENCES public.pr2_items(id), created_at timestamptz NOT NULL DEFAULT now(), CONSTRAINT rfq_supplier_items_one_ref CHECK (num_nonnulls(pr1_item_id, pr2_item_id) = 1));` plus a `NULLS NOT DISTINCT` unique index on `(rfq_supplier_id, pr1_item_id, pr2_item_id)`.
- [ ] RLS on: SELECT for procurement, Directors (same predicate as "Directors can view rfq_suppliers"), requestors via `is_own_rfq_supplier(rfq_supplier_id)`, suppliers on their own `rfq_suppliers` rows. No INSERT/UPDATE/DELETE policy; writes go through the RPC.
- [ ] Helpers (SECURITY DEFINER, `SET search_path = public`): `rfq_supplier_covers_item(p_rfq_supplier_id uuid, p_pr1_item_id uuid, p_pr2_item_id uuid)`, `supplier_can_read_pr1_item(p_pr1_id uuid, p_item_id uuid)`, `supplier_can_read_pr2_item(p_pr2_id uuid, p_item_id uuid)`. A supplier passes only if some `rfq_suppliers` row of theirs on an RFQ of that PR has `item_scope='all'` or a matching `rfq_supplier_items` row.

### Task 1.2: Guard and RPC
- [ ] `BEFORE UPDATE` trigger on `rfq_suppliers`: if `NEW.item_scope IS DISTINCT FROM OLD.item_scope` and `auth.uid() IS NOT NULL` and not `is_role('procurement')`, raise exception.
- [ ] Create `set_rfq_supplier_item_scope` exactly as in Contract; `GRANT EXECUTE ... TO authenticated`.

### Task 1.3: Policy changes (each = `DROP POLICY IF EXISTS` + `CREATE POLICY` with the live qual unchanged plus the scope condition)
Re-read each live qual with `pg_policies` on the target project immediately before writing the SQL. New condition appended: `AND (NOT public.is_role('supplier') OR <item check>)`.
- [ ] `pr1_items` "Scoped users can read PR1 items": item check `supplier_can_read_pr1_item(pr1_id, id)`.
- [ ] `pr1_attachments` `pr1_attachments_select`: `supplier_can_read_pr1_item(pr1_id, pr1_item_id)`.
- [ ] `warehouse_validation_items` "Scoped users can read validation items": needs the parent `pr1_id` through `warehouse_validations`; check `supplier_can_read_pr1_item(wv.pr1_id, pr1_item_id)`.
- [ ] `pr2_items` "Suppliers can read assigned pr2_items": replace `is_supplier_assigned_to_pr2(pr2_id)` with `supplier_can_read_pr2_item(pr2_id, id)`.
- [ ] `pr2_item_attachments` `pr2_item_attachments_select`: add `supplier_can_read_pr2_item(pr2_id, pr2_item_id)` for suppliers.
- [ ] `storage.objects` `pr1_attachments_storage_download` and `pr2_item_attachments_storage_download`: for suppliers also require the item id in path segment 3 (`split_part(name,'/',3)::uuid`) to pass the matching helper.
- [ ] `rfq_item_quotes` "Suppliers can insert own quotes" and "Suppliers can update own quotes": add `rfq_supplier_covers_item(rfq_supplier_id, pr1_item_id, pr2_item_id)` to `WITH CHECK` (and `USING` for update).

**Phase constraints:** no change to the functions `can_read_pr1`, `can_read_pr2_raw_material`, `can_read_warehouse_validation`, `is_supplier_assigned_to_pr1/pr2`; no other table or policy.

**Deployment order:** migration before code. Existing rows default to `'all'`, so the old code keeps working against the new schema. Apply to staging via MCP `apply_migration` after confirming the project ref with `list_projects`, then `npx supabase migration repair --status applied 20261202192513` (project practice). Production only after staging verification and the user's go-ahead.

**Verification query after applying:** `select column_name, column_default from information_schema.columns where table_name='rfq_suppliers' and column_name='item_scope';` expect `'all'::text`; `select count(*) from rfq_suppliers where item_scope <> 'all';` expect 0; `select policyname from pg_policies where tablename in ('pr1_items','pr2_items','pr1_attachments','pr2_item_attachments','warehouse_validation_items','rfq_item_quotes');` expect each replaced policy present once.

## Phase 2: Application logic

### Task 2.1: Types and data loading
**Files:** `types/canvassing.ts`, `lib/canvassing.ts`
- [ ] Add `item_scope` to `RfqSupplier`; add `supplierItemIds: Record<string, string[]>` to `RfqDetailView` loaded in `fetchRfqDetail` from `rfq_supplier_items`.
- [ ] `buildQuoteMatrix`: cell `not_invited = supplier.item_scope === 'selected' && !coveredItemIds.includes(item.id)`.
- [ ] Run: `node --test scripts/test-rfq-supplier-item-scope.cjs` → Task 0.2 passes.

### Task 2.2: Assign and edit
**Files:** `lib/canvassing.ts`
- [ ] Extend `assignSuppliers` per Contract; add `setRfqSupplierItems(rfqSupplierId, scope, itemIds)` calling the RPC (`db.rpc('set_rfq_supplier_item_scope', ...)`) and surfacing its error codes as readable messages.
- [ ] When `issueRfq` runs, run the coverage pre-check before updating status.
- [ ] Run: `npm run typecheck` → no errors.

### Task 2.3: Supplier-facing reads
**Files:** `lib/canvassing.ts`
- [ ] `fetchSupplierQuoteDetail`: after building `items`, keep only items the supplier is scoped to (explicit filter in addition to RLS).
- [ ] Inbox counts (`fetchSupplierInbox`, `fetchSupplierInboxPaged`): `item_count` = number of scoped items for that `rfq_suppliers` row.
- [ ] `submitSupplierQuotation`: reject drafts whose item id is outside the supplier's scope before upsert.
- [ ] Run: `npm run typecheck` → no errors.

**Phase constraints:** no change to selection/award, PR2 sync, PO, or substitute logic.

## Phase 3: UI

### Task 3.1: Canvass modal
**Files:** `components/canvassing/AssignSuppliersModal.tsx`, `app/rfq/[id]/page.tsx`
- [ ] For each ticked supplier show "All items" (default) or "Selected items" with a checklist of RFQ items (code, description). Assign is disabled if any "Selected" supplier has zero items ticked.
- [ ] `handleAssign` builds `itemScopeBySupplier` and passes it to `assignSuppliers`.
- [ ] Manual check: open an RFQ with 3 items, canvass 3 suppliers each with one item; expect 3 rows added with the right item chips.

### Task 3.2: Edit items, matrix cell, issue block
**Files:** `components/canvassing/EditSupplierItemsModal.tsx`, `app/rfq/[id]/page.tsx`
- [ ] "Edit items" action on each non-external supplier column (draft/open RFQ only); modal warns when unticking an item that has a quote or award.
- [ ] Matrix shows "Not invited" for `not_invited` cells and no entry action.
- [ ] Issue button disabled with the uncovered-item message when the pre-check fails.
- [ ] Manual check: untick an item with a quote; expect quote and award removed, other quotes intact.

**Phase constraints:** no change to filters, pagination, external vendor modals, or approver/requestor views.

## Phase last: Regression verification and rollout

- Focused tests: `node --test scripts/test-rfq-supplier-item-scope.cjs`, `node --test scripts/test-rfq-approver-readonly.cjs`.
- Static checks: `npm run typecheck`, `npm run lint`, `npm run build`.
- Smoke test in staging with the in-app browser (ego-browser) using seeded test data (open question 6):

| Role | Variant | Action | Expected |
| --- | --- | --- | --- |
| Procurement | PR1 goods, 3 items | Canvass supplier A item 1, B item 2, C item 3, issue | Issues; each supplier notified once |
| Supplier A | same RFQ | Open quotation | Only item 1 shown; inbox shows "0/1 quoted" |
| Supplier A (direct client query) | same RFQ | Select items 2 and 3 from `pr1_items`, attachments, validation items, and download item 2's attachment | 0 rows / denied |
| Supplier A | same RFQ | Insert a quote for item 2 | Denied |
| Procurement | same RFQ | Add item 2 to supplier A after A submitted | A back to Awaiting Response; old quote kept |
| Procurement | same RFQ | Issue with item 3 uncovered | Blocked with message |
| Procurement | PR2-native raw-material RFQ | Repeat scope + hide checks | Same outcomes |
| Procurement | External vendor | Add and enter quote | Unchanged |

- Data checks after deploy: `select item_scope, count(*) from rfq_suppliers group by 1;` expect all existing = `all`.

## Rollback

1. Revert the app commit (UI and `lib` changes); schema stays compatible because `item_scope` defaults to `all`.
2. If the database must be reverted, apply a **new** forward migration that restores the replaced policies to their previously captured definitions (captured from `pg_policies` before Task 1.3), drops the guard trigger, RPC and helper functions, then drops `rfq_supplier_items` and `item_scope`. Never edit the applied migration.
3. Data written during rollout: scope rows and removed quotes. Removed quotes are not recoverable; scope rows become unused once the table is dropped, and any supplier then sees all items again, so restore policies and confirm with Procurement before dropping.

## Commit

`git add` (identical to the Files table):
`supabase/migrations/20261202192513_rfq_supplier_item_scope.sql types/canvassing.ts lib/canvassing.ts components/canvassing/AssignSuppliersModal.tsx components/canvassing/EditSupplierItemsModal.tsx app/rfq/[id]/page.tsx scripts/test-rfq-supplier-item-scope.cjs docs/rfq-per-item-supplier-invite-implementation-plan.md`
Message: `feat(rfq): invite suppliers per item and hide uninvited items`. Do not stage `supabase/.temp/*`, `supabase/config.toml`, `supabase/.gitignore`, or the local edit to `20260731093000_heal_pr2_request_type.sql`. Work on branch `staging` as agreed.

## Self-review

1. **Contradictions:** none found. Out-of-scope leaves `is_external` rows untouched, and In-scope adds no scope control for them. The one wording conflict, "quotes on removed items removed" versus storage files that cannot be deleted, is raised as open question 4 rather than hidden.
2. **Goal reachability:** existing rows default to `'all'` (unchanged behaviour). New rows via the only creation path `assignSuppliers` (`app/rfq/[id]/page.tsx:410`) take the scope; `addExternalVendorToRfq` rows are external (open question 1). PR2-native RFQs are covered by the `pr2_*` helpers and tests.
3. **Bypass:** supplier direct reads are closed by the replaced policies on `pr1_items`, `pr1_attachments`, `warehouse_validation_items`, `pr2_items`, `pr2_item_attachments` and the two storage download policies; supplier quote writes by the `rfq_item_quotes` checks; scope widening by the guard trigger. Residual: header tables remain readable (open question 2); `rfq_quote_attachments` read policy is already limited to the supplier's own row.
4. **Existence:** re-checked by grep/query: `assignSuppliers`, `issueRfq`, `fetchSupplierQuoteDetail`, `buildQuoteMatrix`, `AssignSuppliersModal`, `MatrixRow`, `is_role`, `is_own_rfq_supplier`, `can_read_pr1`, `can_read_pr2_raw_material`, `can_read_warehouse_validation`, `warehouse_validation_items.pr1_item_id`, `pr1_attachments.pr1_item_id`, `pr2_item_attachments.pr2_item_id`, storage policy names, `rfq_item_quotes_line_ref_chk`. **UNVERIFIED:** `MatrixRow` internals (cell rendering) and `EditSupplierItemsModal.tsx` is new (does not exist yet); `Directors can view rfq_suppliers` predicate is copied from the live policy text above.
5. **Consistency:** Files table, phases, and commit list name the same 7 files (plus this plan doc in the commit list only, since it is documentation).
6. **Duplication:** no second source of truth for item coverage; `rfq_item_quotes` is unchanged and is not used to infer scope.
7. **Placeholders:** none left. The migration filename uses today's date (2026-12-03) and must be re-timestamped if implementation happens on a later day, keeping it after `20261010050255`.

Audit-checklist sections not applicable: D "which client the route uses" (all calls use the user-scoped `db` client; the RPC is SECURITY DEFINER by design); C triggers/data anomalies (no data on staging).
