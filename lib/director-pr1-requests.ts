import { supabase } from '@/lib/supabase';
import { isDirectorApprover } from '@/config/route-access';
import { fetchPR1LifecycleSummaries, PR1_LIFECYCLE_FILTER_OPTIONS } from '@/lib/pr1';
import { PR1_STATUS_LABELS } from '@/types/pr1';
import type { PR1LifecycleSummary, PR1Request } from '@/types/pr1';
import type { UserProfile } from '@/types/auth';

export type DirectorPR1Row = Pick<PR1Request,
  'id' | 'pr1_number' | 'requisitioner_name_snapshot' | 'department_name_snapshot' |
  'purpose' | 'status' | 'request_type' | 'priority' | 'submitted_at' | 'date_required'
> & PR1LifecycleSummary;

export interface DirectorPR1Options {
  search?: string;
  status?: string;
  request_type?: string;
  priority?: string;
  limit?: number;
  offset?: number;
}

export interface DirectorPR1Result {
  requests: DirectorPR1Row[];
  total_count: number;
  summary: { total: number; active: number; completed: number; closed: number };
  statusOptions: string[];
}

const SELECT = 'id,pr1_number,requisitioner_name_snapshot,department_name_snapshot,purpose,status,request_type,priority,submitted_at,date_required';
const READ_BATCH = 500;
const LIFECYCLE_BATCH = 100;

/** Read-only overview. RLS remains authoritative; no approval rights are added. */
export async function fetchDirectorPR1Requests(
  identity: Pick<UserProfile, 'role' | 'position'>,
  options: DirectorPR1Options = {},
): Promise<DirectorPR1Result> {
  if (!isDirectorApprover(identity.role, identity.position)) {
    throw new Error('Director overview requires Approver + Director.');
  }

  const rows: DirectorPR1Row[] = [];
  // Lifecycle is derived, not a stored filter column. Read bounded header batches
  // before filtering/paging, as the employee view does, without a silent row cap.
  for (let offset = 0; ; offset += READ_BATCH) {
    const { data, error } = await (supabase as any).from('pr1_requests')
      .select(SELECT)
      .not('submitted_at', 'is', null)
      .order('submitted_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + READ_BATCH - 1);
    if (error) throw error;
    const batch = (data ?? []) as DirectorPR1Row[];
    rows.push(...batch);
    if (batch.length < READ_BATCH) break;
  }

  for (let offset = 0; offset < rows.length; offset += LIFECYCLE_BATCH) {
    const batch = rows.slice(offset, offset + LIFECYCLE_BATCH);
    const summaries = await fetchPR1LifecycleSummaries(batch, { strict: true });
    for (const row of batch) {
      const summary = summaries[row.id];
      if (!summary) throw new Error('Unable to resolve PR1 lifecycle.');
      Object.assign(row, summary);
    }
  }

  const summary = { total: rows.length, active: 0, completed: 0, closed: 0 };
  for (const row of rows) {
    if (row.lifecycle_display_chip === 'completed') summary.completed++;
    else if (['rejected', 'cancelled', 'validated'].includes(row.lifecycle_display_chip)) summary.closed++;
    else summary.active++;
  }

  const search = options.search?.trim().toLocaleLowerCase() ?? '';
  const filtered = rows.filter(row =>
    (!options.request_type || options.request_type === 'all' || row.request_type === options.request_type) &&
    (!options.priority || options.priority === 'all' || (row.priority ?? 'normal') === options.priority) &&
    (!options.status || options.status === 'all' || row.lifecycle_display_label === options.status) &&
    (!search || [row.pr1_number, row.purpose, row.requisitioner_name_snapshot, row.department_name_snapshot]
      .some(value => (value ?? '').toLocaleLowerCase().includes(search))),
  );
  const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(100, Math.floor(options.limit!))) : 20;
  const offset = Number.isFinite(options.offset) ? Math.max(0, Math.floor(options.offset!)) : 0;
  const statusOptions = Array.from(new Set([
    ...PR1_LIFECYCLE_FILTER_OPTIONS.map(option => option.value),
    ...rows.map(row => row.lifecycle_display_label || PR1_STATUS_LABELS[row.status]),
  ]));
  return { requests: filtered.slice(offset, offset + limit), total_count: filtered.length, summary, statusOptions };
}
