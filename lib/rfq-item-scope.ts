/**
 * Per-item supplier invitation scope for RFQs.
 *
 * A supplier row is either scoped to ALL items of the RFQ (the historic
 * behaviour, and the default) or to a SELECTED subset. `selected` with no
 * items covers nothing (fails closed).
 *
 * Pure helpers only — shared by the matrix, the issue pre-check and the
 * supplier-facing reads. The database enforces the same rule in RLS.
 */

export type RfqItemScope = 'all' | 'selected';

export interface ScopedSupplierLike {
  id: string;
  item_scope?: RfqItemScope | null;
  /** External vendors have no portal and are entered by Procurement: they cover every item. */
  is_external?: boolean;
  status?: string;
}

/** rfq_suppliers.id -> item ids (pr1_item_id or pr2_item_id) the supplier is scoped to. */
export type SupplierItemIdMap = Record<string, string[]>;

export function supplierCoversItem(
  supplier: ScopedSupplierLike,
  itemId: string,
  scopedItemIds: SupplierItemIdMap,
): boolean {
  if (supplier.is_external) return true;
  if (supplier.item_scope !== 'selected') return true;
  return (scopedItemIds[supplier.id] ?? []).includes(itemId);
}

/** Items that no live (non-declined) supplier on the RFQ covers. */
export function findUncoveredItems<T extends { id: string }>(
  items: T[],
  suppliers: ScopedSupplierLike[],
  scopedItemIds: SupplierItemIdMap,
): T[] {
  const live = suppliers.filter(s => s.status !== 'declined');
  return items.filter(item => !live.some(s => supplierCoversItem(s, item.id, scopedItemIds)));
}

/** Keeps only the items a single supplier row is scoped to. */
export function filterItemsForSupplier<T extends { id: string }>(
  items: T[],
  scope: RfqItemScope | null | undefined,
  scopedItemIds: string[],
): T[] {
  if (scope !== 'selected') return items;
  const allowed = new Set(scopedItemIds);
  return items.filter(item => allowed.has(item.id));
}
