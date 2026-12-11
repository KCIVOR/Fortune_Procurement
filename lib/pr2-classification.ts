import type { PR2Request } from '@/types/pr2';

type PR2RequestTypeSource = Pick<PR2Request, 'request_type' | 'pr1_id'>;

/**
 * Prefer pr2.request_type (Phase 1 column) over a PR1 join. Falls back to
 * pr1?.request_type only for rows generated before the column existed, then
 * to 'goods'.
 */
export function resolvePR2RequestType(
  pr2: PR2RequestTypeSource,
  pr1?: { request_type: 'goods' | 'services' } | null
): 'goods' | 'services' | 'raw_material' {
  return pr2.request_type ?? pr1?.request_type ?? 'goods';
}

export function isRawMaterialPR2(pr2: PR2RequestTypeSource): boolean {
  return resolvePR2RequestType(pr2) === 'raw_material';
}

/**
 * True for a PR2 that originates directly (no pr1_id) — Raw Material or
 * Services created by Planning (Final_Workflow.md §5.1 step 1b, Services
 * Workflow Alignment Phase 4). Used everywhere the RFQ/canvassing layer needs
 * to branch on "no PR1 to key off of" rather than a specific request type.
 */
export function isPr2NativeDirectRequest(pr2: PR2RequestTypeSource): boolean {
  const type = resolvePR2RequestType(pr2);
  return !pr2.pr1_id && (type === 'raw_material' || type === 'services');
}

type PR2PrioritySource = Pick<PR2Request, 'priority' | 'pr1_id'>;

/**
 * Prefer pr2.priority (set at creation for warehouse-generated PR2s, or
 * chosen directly for Planning-native PR2s) over a PR1 join. Falls back to
 * pr1?.priority only for rows generated before priority was copied at
 * creation, then to 'normal'.
 */
export function resolvePR2Priority(
  pr2: PR2PrioritySource,
  pr1?: { priority: 'normal' | 'medium' | 'high' } | null
): 'normal' | 'medium' | 'high' {
  return (pr2.priority as 'normal' | 'medium' | 'high' | undefined) ?? pr1?.priority ?? 'normal';
}

/**
 * Display priority by origin, matching where priority is edited
 * (app/pr2/[id]/page.tsx): a PR1-linked PR2 follows its live PR1 (the PR2 copy
 * is only set once at generation and goes stale after updatePR1Priority); a
 * PR2-native request (Raw Materials / Planning-direct) has no PR1, so its own
 * priority is the source. If a linked PR1 is not readable for this user, the
 * PR2 copy is kept, which is the previous behaviour.
 */
export function resolvePR2PriorityByOrigin(
  pr2: { pr1_id?: string | null; priority?: string | null },
  pr1Priority: string | null | undefined,
): 'normal' | 'medium' | 'high' {
  const value = (pr2.pr1_id ? pr1Priority ?? pr2.priority : pr2.priority) ?? 'normal';
  return value as 'normal' | 'medium' | 'high';
}

/**
 * PR2 ids whose displayed priority (resolvePR2PriorityByOrigin) equals
 * `priority`, for list priority filters. Matches the display rule exactly:
 * PR2-native rows by their own priority; PR1-linked rows by their live PR1
 * priority; linked rows whose PR1 this user cannot read, by their PR2 copy.
 * Takes the caller's client so this module stays import-free.
 */
export async function fetchPr2IdsByDisplayPriority(db: any, priority: string): Promise<string[]> {
  const [nativeRes, pr1Res, linkedCopyRes] = await Promise.all([
    db.from('pr2_requests').select('id').is('pr1_id', null).eq('priority', priority),
    db.from('pr1_requests').select('id').eq('priority', priority),
    db.from('pr2_requests').select('id, pr1_id').not('pr1_id', 'is', null).eq('priority', priority),
  ]);
  const ids = new Set<string>(((nativeRes.data ?? []) as any[]).map(r => r.id));

  const pr1Ids = ((pr1Res.data ?? []) as any[]).map(r => r.id);
  if (pr1Ids.length > 0) {
    const { data } = await db.from('pr2_requests').select('id').in('pr1_id', pr1Ids);
    for (const r of (data ?? []) as any[]) ids.add(r.id);
  }

  const copyRows = (linkedCopyRes.data ?? []) as { id: string; pr1_id: string }[];
  if (copyRows.length > 0) {
    const linkedPr1Ids = Array.from(new Set(copyRows.map(r => r.pr1_id)));
    const { data: readable } = await db.from('pr1_requests').select('id').in('id', linkedPr1Ids);
    const readableIds = new Set(((readable ?? []) as any[]).map(r => r.id));
    for (const r of copyRows) if (!readableIds.has(r.pr1_id)) ids.add(r.id);
  }
  return Array.from(ids);
}

/**
 * Raw Material and Services PR2s (Planning-native) print on their own
 * simpler template — the Goods/Services canvass-slip template renders
 * Supplier/RFQ/pricing columns that don't apply to them.
 */
export function getPr2PrintUrl(
  pr2Id: string,
  requestType: 'goods' | 'services' | 'raw_material' | undefined | null
): string {
  return requestType === 'raw_material' || requestType === 'services'
    ? `/planning/pr2/${pr2Id}/print`
    : `/pr2/${pr2Id}/print`;
}
