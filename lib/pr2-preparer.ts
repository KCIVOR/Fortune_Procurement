import type { PR2Request } from '@/types/pr2';

export function normalizePreparerName(value: string | null | undefined): string {
  const name = value?.trim() ?? '';
  if (!name) throw new Error('Prepared by name is required.');
  return name;
}

/** Planning-native requests have no PR1. Warehouse snapshots are saved on creation. */
export function hasWarehousePreparer(pr2: Pick<PR2Request, 'pr1_id' | 'prepared_by_id' | 'prepared_by_name_snapshot'>): boolean {
  return !!pr2.pr1_id && !!pr2.prepared_by_id && !!pr2.prepared_by_name_snapshot?.trim();
}
