'use client';

import React from 'react';
import { printDenialMessage, type PrintDenialReason } from '@/lib/print-eligibility';

/** Full-page state for a PR print page that is still checking, or may not print. */
export default function PrintEligibilityNotice({
  state,
  onRetry,
}: {
  state: { status: 'loading' } | { status: 'denied'; reason: PrintDenialReason };
  onRetry: () => void;
}) {
  if (state.status === 'loading') {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <p className="text-sm text-pq-neutral-500">Checking print approval...</p>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-center min-h-screen">
      <div role="alert" className="max-w-sm text-center space-y-3">
        <p className="text-sm text-pq-neutral-700">{printDenialMessage(state.reason)}</p>
        <div className="flex items-center justify-center gap-3">
          {state.reason === 'read_error' && (
            <button
              type="button"
              onClick={onRetry}
              className="px-3 py-1.5 text-sm font-medium rounded-md bg-pq-primary-600 hover:bg-pq-primary-700 text-white transition"
            >
              Retry
            </button>
          )}
          <button
            type="button"
            onClick={() => window.history.back()}
            className="px-3 py-1.5 text-sm font-medium rounded-md border border-pq-neutral-200 hover:border-pq-neutral-300 text-pq-neutral-700 transition"
          >
            Back
          </button>
        </div>
      </div>
    </div>
  );
}
