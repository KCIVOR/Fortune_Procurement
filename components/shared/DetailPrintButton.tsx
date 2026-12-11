import React from 'react';
import Link from 'next/link';
import { Printer } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Print action for detail pages. Without `loading`/`disabled` it behaves as
 * before (PO, GRN and other callers are unchanged). PR callers pass the
 * item 6 print-approval state: while unknown or not allowed there is no link.
 */
export default function DetailPrintButton({
  href,
  label = 'Print',
  className,
  loading = false,
  disabled = false,
  disabledReason,
}: {
  href: string;
  label?: string;
  className?: string;
  loading?: boolean;
  disabled?: boolean;
  disabledReason?: string;
}) {
  if (!loading && !disabled) {
    return (
      <Link href={href} target="_blank" className={cn(className)}>
        <Printer className="w-4 h-4" />
        {label}
      </Link>
    );
  }

  return (
    <span className="inline-flex flex-col items-end gap-1">
      <button
        type="button"
        disabled
        aria-disabled="true"
        aria-busy={loading || undefined}
        title={loading ? 'Checking print approval…' : disabledReason}
        className={cn(className, 'opacity-50 cursor-not-allowed pointer-events-none')}
      >
        <Printer className="w-4 h-4" />
        {label}
      </button>
      {!loading && disabledReason && (
        <span className="text-xs text-pq-neutral-500 max-w-[16rem] text-right leading-snug">
          {disabledReason}
        </span>
      )}
    </span>
  );
}
