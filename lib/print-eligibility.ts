/**
 * Item 6 — PR1/PR2 printed copies are available only after the Director
 * approves the related RFQ (canvassing). Shared by middleware (direct print
 * URLs), the PR detail Print buttons and the print pages themselves.
 *
 * Portable on purpose: no browser singleton, React or Node-only imports, so it
 * runs in the Next.js middleware runtime with the caller's own session client.
 * Every read stays under the caller's RLS. Anything missing, conflicting or
 * unreadable is a denial — only `allowed: true` authorizes printing.
 *
 * PR1s resolved from warehouse stock never get an RFQ and so are never
 * printable (confirmed rule, 2026-12-11).
 */

export type PrintDocumentKind = 'PR1' | 'PR2';

export type PrintDenialReason =
  | 'not_found'
  | 'no_rfq'
  | 'not_approved'
  | 'ambiguous'
  | 'read_error';

export type PrintEligibility =
  | { allowed: true; rfqId: string; instanceId: string }
  | { allowed: false; reason: PrintDenialReason };

export const PRINT_BLOCKED_MESSAGE =
  'Printing is available after Director approval of the related RFQ.';

export const PRINT_CHECK_FAILED_MESSAGE =
  'Could not confirm print approval. Please try again.';

/** Query flag a blocked direct print request carries back to the page it lands on. */
export const PRINT_BLOCKED_QUERY_KEY = 'print';
export const PRINT_BLOCKED_QUERY_VALUE = 'blocked';

export function printDenialMessage(reason: PrintDenialReason): string {
  return reason === 'read_error' ? PRINT_CHECK_FAILED_MESSAGE : PRINT_BLOCKED_MESSAGE;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

export interface PrPrintRoute {
  kind: PrintDocumentKind;
  id: string;
  /** Pages to send a blocked request back to, best first (caller filters by role). */
  fallbackPaths: string[];
}

/** Recognizes only the three PR print routes; everything else (PO, GRN…) returns null. */
export function parsePrPrintPath(pathname: string): PrPrintRoute | null {
  const path = pathname.split('?')[0].replace(/\/+$/, '');
  let m = new RegExp(`^/pr1/(${UUID})/print$`, 'i').exec(path);
  if (m) return { kind: 'PR1', id: m[1], fallbackPaths: [`/pr1/${m[1]}`] };
  m = new RegExp(`^/pr2/(${UUID})/print$`, 'i').exec(path);
  if (m) return { kind: 'PR2', id: m[1], fallbackPaths: [`/pr2/${m[1]}`, '/approvals/pr2'] };
  m = new RegExp(`^/planning/pr2/(${UUID})/print$`, 'i').exec(path);
  if (m) return { kind: 'PR2', id: m[1], fallbackPaths: [`/planning/pr2/${m[1]}`, `/pr2/${m[1]}`] };
  return null;
}

// ── Pure decision ────────────────────────────────────────────────────────────

export interface RfqApprovalSnapshot {
  rfq: { id: string; status: string };
  /** All RFQ approval instances for this RFQ. */
  instances: { id: string; workflow_id: string; status: string; started_at: string | null; created_at?: string | null }[];
  /** Steps of the latest instance's workflow. */
  steps: { step_order: number; role_required: string | null; position_required: string | null }[];
  /** Actions recorded on the latest instance. */
  actions: { step_order: number; action: string; actor_position_snapshot: string | null; acted_at: string }[];
}

const time = (v: string | null | undefined) => (v ? new Date(v).getTime() : 0);

/** Latest RFQ approval instance, or 'ambiguous' when the newest two tie on time. */
export function pickLatestInstance<T extends { started_at: string | null; created_at?: string | null }>(
  instances: T[],
): T | null | 'ambiguous' {
  if (instances.length === 0) return null;
  const key = (i: T) => [time(i.started_at), time(i.created_at)] as const;
  const sorted = [...instances].sort((a, b) => {
    const [as, ac] = key(a);
    const [bs, bc] = key(b);
    return bs - as || bc - ac;
  });
  if (sorted.length > 1) {
    const [a0, a1] = key(sorted[0]);
    const [b0, b1] = key(sorted[1]);
    if (a0 === b0 && a1 === b1) return 'ambiguous';
  }
  return sorted[0];
}

/**
 * The approval rule itself. A PR2 "approved" status or any Department Head /
 * Operations Manager / Finance Director action is deliberately insufficient.
 */
export function decideRfqDirectorApproval(snapshot: RfqApprovalSnapshot): PrintEligibility {
  if (snapshot.rfq.status !== 'closed') return { allowed: false, reason: 'not_approved' };
  const latest = pickLatestInstance(snapshot.instances);
  if (latest === 'ambiguous') return { allowed: false, reason: 'ambiguous' };
  if (!latest || latest.status !== 'approved') return { allowed: false, reason: 'not_approved' };

  const directorSteps = snapshot.steps.filter(
    s => s.role_required === 'approver' && s.position_required === 'Director',
  );
  if (directorSteps.length !== 1) return { allowed: false, reason: 'not_approved' };
  const stepOrder = directorSteps[0].step_order;

  const stepActions = snapshot.actions
    .filter(a => a.step_order === stepOrder)
    .sort((a, b) => time(b.acted_at) - time(a.acted_at));
  const last = stepActions[0];
  if (!last || last.action !== 'approved' || last.actor_position_snapshot !== 'Director') {
    return { allowed: false, reason: 'not_approved' };
  }
  return { allowed: true, rfqId: snapshot.rfq.id, instanceId: latest.id };
}

// ── Reader (caller's authenticated Supabase client) ─────────────────────────

/** Minimal shape of a Supabase client; the real browser/middleware clients satisfy it. */
type Db = { from: (table: string) => any };

class ReadError extends Error {}

async function rows<T>(q: PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const { data, error } = await q;
  if (error) throw new ReadError('read failed');
  return data ?? [];
}

async function one<T>(q: PromiseLike<{ data: T | null; error: unknown }>): Promise<T | null> {
  const { data, error } = await q;
  if (error) throw new ReadError('read failed');
  return data ?? null;
}

type RfqRow = { id: string; status: string; pr1_id: string | null; pr2_id: string | null };
const RFQ_FIELDS = 'id, status, pr1_id, pr2_id';

/** Resolve the single RFQ that belongs to this document, by ID links only. */
async function resolveRfq(db: Db, kind: PrintDocumentKind, id: string): Promise<RfqRow | PrintDenialReason> {
  if (kind === 'PR1') {
    const pr1 = await one<{ id: string }>(db.from('pr1_requests').select('id').eq('id', id).maybeSingle());
    if (!pr1) return 'not_found';
    const found = await rows<RfqRow>(db.from('rfq_batches').select(RFQ_FIELDS).eq('pr1_id', id).limit(2));
    if (found.length === 0) return 'no_rfq';
    if (found.length > 1) return 'ambiguous';
    return found[0];
  }

  type Pr2Row = { id: string; pr1_id: string | null; rfq_id: string | null };
  let pr2 = await one<Pr2Row>(db.from('pr2_requests').select('id, pr1_id, rfq_id').eq('id', id).maybeSingle());
  // Same ID only — never substitute a different live PR2 for an archived URL.
  if (!pr2) pr2 = await one<Pr2Row>(db.from('pr2_requests_archive').select('id, pr1_id, rfq_id').eq('id', id).maybeSingle());
  if (!pr2) return 'not_found';

  const candidates = new Map<string, RfqRow>();
  if (pr2.rfq_id) {
    const r = await one<RfqRow>(db.from('rfq_batches').select(RFQ_FIELDS).eq('id', pr2.rfq_id).maybeSingle());
    if (r) candidates.set(r.id, r);
  }
  for (const r of await rows<RfqRow>(db.from('rfq_batches').select(RFQ_FIELDS).eq('pr2_id', id).limit(3))) {
    candidates.set(r.id, r);
  }
  if (pr2.pr1_id) {
    for (const r of await rows<RfqRow>(db.from('rfq_batches').select(RFQ_FIELDS).eq('pr1_id', pr2.pr1_id).limit(3))) {
      candidates.set(r.id, r);
    }
  }
  if (candidates.size === 0) return 'no_rfq';
  if (candidates.size > 1) return 'ambiguous';
  const rfq = Array.from(candidates.values())[0];
  if (rfq.pr2_id && rfq.pr2_id !== id) return 'ambiguous';
  if (pr2.pr1_id && rfq.pr1_id && rfq.pr1_id !== pr2.pr1_id) return 'ambiguous';
  if (!pr2.pr1_id && rfq.pr1_id) return 'ambiguous';
  return rfq;
}

export async function fetchPrintEligibility(
  db: Db,
  kind: PrintDocumentKind,
  id: string,
): Promise<PrintEligibility> {
  try {
    const rfq = await resolveRfq(db, kind, id);
    if (typeof rfq === 'string') return { allowed: false, reason: rfq };

    const instances = await rows<RfqApprovalSnapshot['instances'][number]>(
      db.from('approval_instances')
        .select('id, workflow_id, status, started_at, created_at')
        .eq('document_type', 'RFQ')
        .eq('document_id', rfq.id),
    );
    const latest = pickLatestInstance(instances);
    if (latest === 'ambiguous') return { allowed: false, reason: 'ambiguous' };
    if (!latest || latest.status !== 'approved' || rfq.status !== 'closed') {
      return { allowed: false, reason: 'not_approved' };
    }

    const [steps, actions] = await Promise.all([
      rows<RfqApprovalSnapshot['steps'][number]>(
        db.from('approval_steps')
          .select('step_order, role_required, position_required')
          .eq('workflow_id', latest.workflow_id),
      ),
      rows<RfqApprovalSnapshot['actions'][number]>(
        db.from('approval_actions')
          .select('step_order, action, actor_position_snapshot, acted_at')
          .eq('instance_id', latest.id),
      ),
    ]);

    return decideRfqDirectorApproval({ rfq, instances, steps, actions });
  } catch {
    return { allowed: false, reason: 'read_error' };
  }
}
