# Printed Approval Mark Implementation Plan

**Goal:** On every printed form that has an approval signature block (PR1, PR2, Planning PR2, PO), an approver who has approved shows a clear "APPROVED" mark (tick + text) in their block, so a reader can tell at a glance which steps are approved and which are still pending.
**Root cause:** Every print renderer only draws a status line when `action.action !== 'approved'`, so an approved step is rendered identically to "just a name and date" (`app/pr1/[id]/print/page.tsx:40`, `app/pr2/[id]/print/page.tsx:51`, `app/planning/pr2/[id]/print/page.tsx:36`, `app/po/[id]/print/page.tsx:38` and `:95`). The status label and colour exist only for rejected / revision-requested.
**Approach:** Add one shared presentational component plus a tiny pure helper next to the existing `lib/print-approval-signatures.ts`, and call it from the five existing signature renderers in place of the `!== 'approved'` gate. No DB, RLS, route, or data-fetch change.
**Tech stack:** Next.js 13.5.1, React 18.2.0, TypeScript, date-fns (`package.json`). Tests: `node --test scripts/<name>.cjs` (project convention, see Audit finding 8).
**Source:** Client UAT message: "When printing out pr/po/any form. can we add a mark if the approver already approved the request from the previous approver? like a tick mark or star or something to identify that its already been approved." Expected result: a visible mark on printed forms identifying an approver block as already approved. Reproduced on staging 2026-12-07 with PR1-2026-0001 and PR2-2026-0002 (both fully approved, no mark in either block).

## Open questions (resolve before implementing)

| # | Question | Why it matters | Recommended answer |
| --- | --- | --- | --- |
| 1 | Mark style: tick only, or tick + the word "APPROVED"? | Client said "tick mark or star or something". Many office printers are black and white, so colour alone is not enough, and the Arial glyph `✓` is not guaranteed on every OS. | Inline-SVG tick **plus** the word "APPROVED", green (`#166534`, already the project's approved colour at `app/pr1/[id]/print/page.tsx:36`) with bold text so it survives greyscale. |
| 2 | "Prepared By" blocks (PR1 `prepared_by_*`, PR2/PO step 1 "Prepared By"): mark them too? | A preparer is not an approver; the client asked about "the approver already approved". But PO step 1 and PR2 phase-1 step 1 are real `approved` actions in `approval_actions`. | Mark only blocks rendered from an `approval_actions` row with `action = 'approved'` (so PO/PR2 "Prepared By" steps get it, PR1's `prepared_by_*` snapshot block and GRN do not). Confirm with client if they want preparers unmarked. |
| 3 | GRN print: its "Checked By / Noted By / Inspected By" cells have no workflow data (`docs/grn-po-print-fixes-implementation-plan.md:75`). Include? | "any form" in the request. There is nothing to mark without an approval record. | Out of scope; the only real GRN approval line already reads "All QA items approved" (`app/grn/[id]/print/page.tsx:426`). Tell the client GRN signatures are manual. |
| 4 | PO "Received By" (supplier representative, step 4) when the supplier acknowledged via a receipt: mark? | That cell shows `receipt.acknowledged_by_name`, not an approval. | No mark for the receipt branch; mark only the `step4Action` branch when it is `approved` (same rule as Q2). |

---

## Live database/system validation: 2026-12-07

Read-only against **Procurement Staging** (`egxnyeprlsynptdydmky`, confirmed via `list_projects`). No data changed.

- `approval_actions` columns: `id, instance_id, step_order, action, actor_id, actor_name_snapshot, actor_position_snapshot, actor_department_snapshot, remarks, acted_at, created_at` (information_schema query). `action` values in use: PR1 `approved` x6, PR2 `approved` x2; no rejected, revision_requested, or PO rows on staging.
- Workflows and steps (`approval_workflows` + `approval_steps`): `PR1_APPROVAL` 2 steps (Reviewed and Noted By / Approved By), `PR2_FINAL` 2 steps (Certified By / Approved By), `PR2_PHASE1` 3 steps, `PR2_PHASE2` 3 steps, `PO_APPROVAL` 4 steps (Prepared / Reviewed / Approved / Received By), `RFQ_APPROVAL` 2 steps.
- RLS on `approval_actions`: two policies only, authenticated INSERT and authenticated SELECT (`pg_policy`). The print pages only read this table, so the plan adds no write path and needs no policy change.
- Instances available to reproduce: PR1 `PR1-2026-0001` and PR2 `PR2-2026-0002`, both `status = approved`, `current_step = 2`.
- **UNVERIFIED:** PO print rendering with real data. Staging has no PO approval instance, so the PO page was verified by code reading only. A PO with approvals must be created on staging (by the user, per the revision workflow) before the manual check in Phase 3.

## Audit findings

1. **Single cause, five copies.** The "hide label when approved" gate is duplicated in: `app/pr1/[id]/print/page.tsx:21-55` (`PR1ApproverSignatureBody`), `app/pr2/[id]/print/page.tsx:36-74` (`SignatureCell`), `app/planning/pr2/[id]/print/page.tsx:21-51` (`PR2ApproverSignatureBody`), `app/po/[id]/print/page.tsx:36-49` (`POApproverSignatureCell`) and `app/po/[id]/print/page.tsx:93-106` (step 4 branch of `POReceivedSignatureCell`).
2. **Shared helper already exists:** `lib/print-approval-signatures.ts` exports `latestActionForStep` and `labelForApprovalAction`; all four print pages above import it. This is the right home for the new helper.
3. **Per-form support table:**

| Print page | Approval source | Shows mark today? | Change |
| --- | --- | --- | --- |
| `app/pr1/[id]/print/page.tsx` | `PR1_APPROVAL` steps 1-2 (`reviewedAction`, `approvedAction`, lines 183-184) | No | Add mark |
| `app/pr2/[id]/print/page.tsx` | all steps of `detail.phase1_steps` (`buildSignatureSlots`, line 23) | No | Add mark |
| `app/planning/pr2/[id]/print/page.tsx` | first/final of `phase1_actions` (lines 104-105) | No | Add mark |
| `app/po/[id]/print/page.tsx` | steps 1-3 cells + step 4 branch (lines 180-183, 465-468) | No | Add mark |
| `app/grn/[id]/print/page.tsx` | no approval workflow (signature cells are static "For manual signature", lines 395-409) | n/a | None (Open question 3) |

4. **No second source of truth.** No "approved" marker, badge, or stamp exists on any print page (grep for `Approved|action.action` across `app/**/print/page.tsx`); the only "approved" strings are the "Approved By" titles and the GRN QA line.
5. **Entry points to printing** (`DetailPrintButton` at `app/approvals/po/[id]/page.tsx:210`, `app/approvals/[id]/page.tsx:213`, plus detail pages) just link to the `/print` routes with `target="_blank"`, so fixing the print routes covers every print path.
6. **Auto-print behaviour:** each print page calls `window.print()` 300 ms after data loads (e.g. `app/pr1/[id]/print/page.tsx:151-155`). Automated checks must stub `window.print` before load (done during the repro with `Page.addScriptToEvaluateOnNewDocument`).
7. **Print colour fidelity:** `print-color-adjust: exact` is set per page (`app/pr1/[id]/print/page.tsx:191`, `app/po/[id]/print/page.tsx:190`, `app/grn/[id]/print/page.tsx:70`), so a green mark prints in colour when the printer supports it; text is still required for greyscale (Open question 1).
8. **Tooling.** `package.json` scripts: `dev`, `build`, `start`, `lint` (`next lint`), `typecheck` (`tsc --noEmit`); no test script. The `lib/*.test.ts` files fail under plain `node --test` (ERR_MODULE_NOT_FOUND on extensionless import, verified 2026-12-07) and are not the working convention. The convention that works is `node --test scripts/<name>.cjs` (cited in `docs/rfq-per-item-supplier-invite-implementation-plan.md:57`); the nearest harness is `scripts/test-rfq-approver-readonly.cjs`, which compiles TS/TSX with `typescript` `transpileModule` and runs it in `vm`.
9. **Prior decisions:** `docs/grn-po-print-fixes-implementation-plan.md:75` records that GRN has no approval data for its signature cells. No prior decision about an approved marker was found in `docs/`.

---

## Scope and constraints

### In scope
- New pure helper `approvalMarkFor(action)` in `lib/print-approval-signatures.ts`.
- New component `components/print/ApprovalStatusMark.tsx` rendering the tick + status text for any `ApprovalAction` (approved gets the new mark; rejected / revision_requested keep today's wording and colours).
- Replace the five `!== 'approved'` gates listed in Audit finding 1.
- Tests under `scripts/`.

### Out of scope: do not change
- GRN print page, RFQ, any approval-queue/detail screens, DB schema, RLS, migrations, `fetch*` data loaders, workflow definitions, who may print, page layout or column widths, the "Pending" rendering, existing rejected / revision-requested labels.
- `main` branch, production project `emddvbocupvufzvhcacz`. Work only on `staging` with the staging Supabase project.

### Non-negotiable safety constraints
- Display-only: the mark is derived from the existing `approval_actions.action` value already fetched; no new queries, no client-supplied scope.
- The mark must appear only for an `approved` action row; never inferred from document status.

### Contract

Helper: `approvalMarkFor(action: ApprovalAction): { text: string; color: string; showTick: boolean }`.

| Case | Actor | Input | Required outcome |
| --- | --- | --- | --- |
| Approved step | Any printer | action row `approved` | Tick icon + "APPROVED" above name/position/date, colour `#166534` |
| Rejected step | Any printer | `rejected` | Unchanged: "Rejected", `#b91c1c`, no tick |
| Revision requested | Any printer | `revision_requested` | Unchanged: "Revision Requested", `#b45309`, no tick |
| Pending step | Any printer | no action row | Unchanged: italic "Pending", no mark |
| Multiple rows for a step | Any printer | resubmission (approved after rejected) | `latestActionForStep` already picks the latest by `acted_at` (`lib/print-approval-signatures.ts:4-12`); mark follows that row |
| Direct DB write by non-staff role | n/a | n/a | Not applicable: no write path added; marks are read-only rendering of existing rows |
| Historic data | Any printer | old approved rows | Mark appears (derived from existing rows; no backfill) |
| Every creation path | n/a | n/a | Not applicable: nothing is stored |

## Files

| File | Change | Responsibility |
| --- | --- | --- |
| `lib/print-approval-signatures.ts` | Modify | Add `approvalMarkFor` |
| `components/print/ApprovalStatusMark.tsx` | Create | Shared mark/label component (inline SVG tick) |
| `app/pr1/[id]/print/page.tsx` | Modify | Use component in `PR1ApproverSignatureBody` |
| `app/pr2/[id]/print/page.tsx` | Modify | Use component in `SignatureCell` |
| `app/planning/pr2/[id]/print/page.tsx` | Modify | Use component in `PR2ApproverSignatureBody` |
| `app/po/[id]/print/page.tsx` | Modify | Use component in `POApproverSignatureCell` and the step 4 branch |
| `scripts/test-print-approval-mark.cjs` | Create | Helper test + source assertions that the gates are gone |

## Phase 0: Failing tests first

### Task 0.1: approval mark helper and wiring test
**File:** `scripts/test-print-approval-mark.cjs`
- [ ] Copy the `compile()` / `vm` pattern from `scripts/test-rfq-approver-readonly.cjs:11-28`.
- [ ] Assert `approvalMarkFor('approved')` returns `{ text: 'APPROVED', color: '#166534', showTick: true }`; `'rejected'` returns `{ text: 'Rejected', color: '#b91c1c', showTick: false }`; `'revision_requested'` returns `{ text: 'Revision Requested', color: '#b45309', showTick: false }`.
- [ ] Assert via `fs.readFileSync` that none of the four print pages still contains `action.action !== 'approved'` or `step4Action.action !== 'approved'`, and each imports `ApprovalStatusMark`.
- [ ] Render `ApprovalStatusMark` with `react-dom/server` `renderToStaticMarkup` and assert the markup contains `APPROVED` and an `<svg` for approved, and does not contain `<svg` for rejected.
- [ ] Run: `node --test scripts/test-print-approval-mark.cjs`
- [ ] Expected: FAIL (helper and component do not exist yet; gates still present).

## Phase 1: Helper and component

### Task 1.1: Helper
**Files:** `lib/print-approval-signatures.ts`
- [ ] Add below `labelForApprovalAction`:
```ts
export function approvalMarkFor(action: ApprovalAction): {
  text: string;
  color: string;
  showTick: boolean;
} {
  switch (action) {
    case 'approved':
      return { text: 'APPROVED', color: '#166534', showTick: true };
    case 'rejected':
      return { text: labelForApprovalAction(action), color: '#b91c1c', showTick: false };
    case 'revision_requested':
      return { text: labelForApprovalAction(action), color: '#b45309', showTick: false };
  }
}
```
- [ ] Run: `node --test scripts/test-print-approval-mark.cjs` → helper assertions pass; wiring assertions still fail.

### Task 1.2: Component
**Files:** `components/print/ApprovalStatusMark.tsx`
- [ ] Create a component taking `{ action: ApprovalAction; fontSize?: number }`, rendering a bold line in the mark colour; when `showTick`, an inline 10x10 SVG check path (stroke = currentColor, stroke-width 2) before the text. Inline SVG avoids font-glyph risk (Open question 1). Use `marginBottom: 2` to match the existing label spacing.
- [ ] Run: `npx tsc --noEmit` (project `typecheck` script: `npm run typecheck`) → Expected: no new errors.

**Phase constraints:** no page files touched yet.

## Phase 2: Wire the five renderers

### Task 2.1: Replace gates
**Files:** the four print pages in the Files table.
- [ ] In each renderer, delete the `action.action !== 'approved' && (...)` block and render `<ApprovalStatusMark action={action.action} />` unconditionally above the name (for the PO step 4 branch use `step4Action.action`). Keep the PO `fontSize: 8` by passing `fontSize={8}`.
- [ ] Remove the now-unused `statusColor`/`statusLabel` locals and the unused `labelForApprovalAction` import where no longer referenced (the PR1/Planning PR2 pages compute them only for the gated block).
- [ ] Run: `node --test scripts/test-print-approval-mark.cjs` → Expected: PASS.
- [ ] Run: `npm run typecheck` and `npm run lint` → Expected: clean.

**Phase constraints:** do not change cell widths, borders, the Pending branch, or the receipt branch of `POReceivedSignatureCell`.

## Phase 3: Regression verification and rollout

- Commands: `node --test scripts/test-print-approval-mark.cjs`, `node --test scripts/test-rfq-approver-readonly.cjs`, `npm run typecheck`, `npm run lint`, `npm run build`.
- Manual check on the staging dev server (`.worktrees/staging`, port 3001, verify bundles reference `egxnyeprlsynptdydmky`): with Print Preview open, confirm for each row below. Stub or cancel the auto print dialog.

| Form | Record | Expected |
| --- | --- | --- |
| PR1 | `PR1-2026-0001` | "Reviewed and Noted By" and "Approved By" both show tick + APPROVED; "For Warehouse Use" unchanged |
| PR2 | `PR2-2026-0002` | "Certified By" and "Approved By" both show tick + APPROVED |
| Planning PR2 | a raw-material PR2 with phase-1 approvals (UNVERIFIED: none identified on staging) | first/final blocks show the mark |
| PO | a PO with at least steps 1-3 approved (must be created on staging) | Prepared / Reviewed / Approved show the mark; Received By shows the mark only if step 4 was an approved action, not for a supplier receipt |
| Any pending step | PR1 not yet approved | "Pending", no mark |
| Rejected / revision requested | a request rejected on staging | unchanged red/amber label, no tick |
| Greyscale | print preview in black and white | "APPROVED" text still readable |

- Data checks after deploy: none (no data change).

## Rollback

1. Revert the commit (display-only; no migration or data written).
2. No data written during rollout.

## Commit

Branch: `staging` (worktree `.worktrees/staging`). Do not push or merge to `main`.
```
git add lib/print-approval-signatures.ts components/print/ApprovalStatusMark.tsx "app/pr1/[id]/print/page.tsx" "app/pr2/[id]/print/page.tsx" "app/planning/pr2/[id]/print/page.tsx" "app/po/[id]/print/page.tsx" scripts/test-print-approval-mark.cjs
```
Message: `feat(print): show approved mark on PR1/PR2/PO approval blocks`

## Self-review

1. **Contradictions:** none. Scope says approval-derived blocks only; Out of scope excludes GRN and Prepared By snapshots consistently with Open questions 2-4.
2. **Goal reachability:** existing rows (historic approvals) render the mark because it derives from stored `approval_actions` rows; future approvals through any path (PR1, PR2 phase 1/final, PO) write the same rows, so no per-path change. PR2 uses `phase1_steps/actions` only (`app/pr2/[id]/print/page.tsx:136-142`); PR2 `PR2_FINAL` actions (Certified By / Approved By, seen in the live PR2 repro) rendered through the same `SignatureCell`, so covered. Planning PR2 phase 2 actions, if any are shown there, are UNVERIFIED and not displayed by that page today.
3. **Bypass:** no write path, no new data exposure; the same fetched rows are displayed.
4. **Existence:** re-grepped the cited files and line numbers; `approvalMarkFor`, `ApprovalStatusMark`, `components/print/` and `scripts/test-print-approval-mark.cjs` do not exist yet and are created by this plan. `react-dom` and `typescript` exist in `node_modules` (checked).
5. **Consistency:** Files table (7 rows) equals the phase file lists and the `git add` list.
6. **Duplication:** replaces five copies of the gate with one component; no second marker introduced.
7. **Placeholders:** none remain. The Planning PR2 and PO manual rows are explicitly marked UNVERIFIED data prerequisites, not placeholders.

Audit-checklist sections not applicable: B writers/creation paths (display-only, nothing written), D authorization beyond confirming the two read/insert policies (no new access), and DB-stored templates in A (print pages are TSX, not DB templates).
