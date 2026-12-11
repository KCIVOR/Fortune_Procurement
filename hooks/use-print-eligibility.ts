'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import {
  fetchPrintEligibility,
  printDenialMessage,
  type PrintDenialReason,
  type PrintDocumentKind,
} from '@/lib/print-eligibility';

export type PrintEligibilityState =
  | { status: 'loading' }
  | { status: 'allowed' }
  | { status: 'denied'; reason: PrintDenialReason };

/**
 * Item 6 — whether this PR may be printed (Director-approved related RFQ).
 * Starts as 'loading' and never reports 'allowed' for a stale user/record.
 * The middleware enforces the same rule on direct print URLs.
 */
export function usePrintEligibility(
  kind: PrintDocumentKind,
  id: string | null | undefined,
): PrintEligibilityState & { retry: () => void } {
  const { profile } = useAuth();
  const userId = profile?.id ?? null;
  const [state, setState] = useState<PrintEligibilityState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setState({ status: 'loading' });
    if (!id || !userId) return;
    let cancelled = false;
    fetchPrintEligibility(supabase, kind, id).then(result => {
      if (cancelled) return;
      setState(result.allowed ? { status: 'allowed' } : { status: 'denied', reason: result.reason });
    });
    return () => {
      cancelled = true;
    };
  }, [kind, id, userId, attempt]);

  const retry = useCallback(() => setAttempt(a => a + 1), []);
  return { ...state, retry };
}

/** DetailPrintButton props for a PR print button: no link until print is allowed. */
export function printButtonState(state: PrintEligibilityState): {
  loading: boolean;
  disabled: boolean;
  disabledReason?: string;
} {
  return {
    loading: state.status === 'loading',
    disabled: state.status === 'denied',
    disabledReason: state.status === 'denied' ? printDenialMessage(state.reason) : undefined,
  };
}
