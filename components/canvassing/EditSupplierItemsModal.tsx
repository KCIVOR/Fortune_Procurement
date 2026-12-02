'use client';

import { useEffect, useState } from 'react';
import { Loader2, TriangleAlert, X } from 'lucide-react';

export interface EditSupplierItemsModalProps {
  open: boolean;
  busy: boolean;
  error: string;
  supplierName: string;
  items: { id: string; item_code: string; description: string }[];
  /** Current scope of the supplier. */
  initialScope: 'all' | 'selected';
  /** Item ids the supplier is currently invited for (every item when scope is 'all'). */
  initialItemIds: string[];
  /** Items this supplier already quoted on; unticking one deletes that quote. */
  quotedItemIds: string[];
  /** The supplier already submitted; adding items sends them back to "Awaiting Response". */
  supplierSubmitted: boolean;
  onSave: (scope: 'all' | 'selected', itemIds: string[]) => void;
  onClose: () => void;
}

export default function EditSupplierItemsModal({
  open,
  busy,
  error,
  supplierName,
  items,
  initialScope,
  initialItemIds,
  quotedItemIds,
  supplierSubmitted,
  onSave,
  onClose,
}: EditSupplierItemsModalProps) {
  const [mode, setMode] = useState<'all' | 'selected'>(initialScope);
  const [ids, setIds] = useState<Set<string>>(new Set(initialItemIds));

  useEffect(() => {
    if (open) {
      setMode(initialScope);
      setIds(new Set(initialItemIds));
    }
    // Reset only when the modal opens for a supplier, not on every parent re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, supplierName]);

  if (!open) return null;

  const effectiveIds = mode === 'all' ? new Set(items.map(i => i.id)) : ids;
  const removedWithQuote = quotedItemIds.filter(id => !effectiveIds.has(id));
  const wasAll = initialScope === 'all';
  const previous = new Set(wasAll ? items.map(i => i.id) : initialItemIds);
  const addedCount = Array.from(effectiveIds).filter(id => !previous.has(id)).length;
  const unchanged =
    mode === initialScope &&
    (mode === 'all' ||
      (ids.size === initialItemIds.length && initialItemIds.every(id => ids.has(id))));
  const invalid = mode === 'selected' && ids.size === 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-supplier-items-title"
    >
      <div className="bg-white w-full max-w-lg rounded-md border border-pq-neutral-200 shadow-lg overflow-hidden flex flex-col max-h-[90dvh]">
        <header className="px-5 py-4 border-b border-pq-neutral-200 flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 id="edit-supplier-items-title" className="text-sm font-semibold text-pq-neutral-900">
              Edit items — {supplierName}
            </h2>
            <p className="text-xs text-pq-neutral-500 mt-0.5">
              The supplier only sees the items they are invited for.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="shrink-0 p-1.5 text-pq-neutral-400 hover:text-pq-neutral-900 hover:bg-pq-neutral-100 rounded-md transition"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="px-5 py-4 overflow-y-auto space-y-3">
          <div className="flex flex-col sm:flex-row gap-3 sm:gap-6">
            <label className="flex items-center gap-2 text-sm text-pq-neutral-700 cursor-pointer">
              <input
                type="radio"
                name="edit-item-scope"
                checked={mode === 'all'}
                onChange={() => setMode('all')}
                disabled={busy}
              />
              All items
            </label>
            <label className="flex items-center gap-2 text-sm text-pq-neutral-700 cursor-pointer">
              <input
                type="radio"
                name="edit-item-scope"
                checked={mode === 'selected'}
                onChange={() => setMode('selected')}
                disabled={busy}
              />
              Only specific items
            </label>
          </div>

          {mode === 'selected' && (
            <ul className="max-h-60 overflow-y-auto divide-y divide-pq-neutral-200 rounded-md border border-pq-neutral-200">
              {items.map(item => (
                <li key={item.id}>
                  <label className="flex items-start gap-2 px-3 py-2 text-sm text-pq-neutral-700 cursor-pointer hover:bg-pq-neutral-50">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={ids.has(item.id)}
                      onChange={e => {
                        const next = new Set(ids);
                        e.target.checked ? next.add(item.id) : next.delete(item.id);
                        setIds(next);
                      }}
                      disabled={busy}
                    />
                    <span className="min-w-0">
                      <span className="font-medium">{item.item_code || 'No code'}</span>
                      <span className="text-pq-neutral-500"> — {item.description}</span>
                      {quotedItemIds.includes(item.id) && (
                        <span className="ml-1 text-[10px] font-semibold text-pq-success-600">quoted</span>
                      )}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}

          {invalid && <p className="text-xs text-pq-danger-600">Select at least one item.</p>}

          {removedWithQuote.length > 0 && (
            <div className="flex items-start gap-2 bg-pq-warning-100 border border-pq-warning-100 rounded-md px-3 py-2">
              <TriangleAlert className="w-4 h-4 text-pq-warning-600 shrink-0 mt-0.5" />
              <p className="text-xs text-pq-warning-600">
                {removedWithQuote.length} item{removedWithQuote.length > 1 ? 's' : ''} you are removing already
                {removedWithQuote.length > 1 ? ' have' : ' has'} a quote from this supplier. Saving permanently
                deletes {removedWithQuote.length > 1 ? 'those quotes' : 'that quote'}, its attachments, and any award on
                {removedWithQuote.length > 1 ? ' them' : ' it'}.
              </p>
            </div>
          )}

          {supplierSubmitted && addedCount > 0 && (
            <p className="text-xs text-pq-neutral-500">
              This supplier already submitted. Adding items sends them back to &ldquo;Awaiting Response&rdquo; and
              notifies them; their existing quotes are kept.
            </p>
          )}

          {error && <p className="text-xs text-pq-danger-600">{error}</p>}
        </div>

        <footer className="px-5 py-3 border-t border-pq-neutral-200 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="px-4 py-2 text-sm text-pq-neutral-500 hover:text-pq-neutral-900 transition"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onSave(mode, mode === 'selected' ? Array.from(ids) : [])}
            disabled={busy || invalid || unchanged}
            className="px-5 py-2 bg-pq-primary-600 hover:bg-pq-neutral-900 text-white text-sm font-semibold rounded-md transition disabled:opacity-50 flex items-center gap-2"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            Save items
          </button>
        </footer>
      </div>
    </div>
  );
}
