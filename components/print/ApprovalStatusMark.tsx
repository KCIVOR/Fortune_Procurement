import type { ApprovalAction } from '@/types/approvals';
import { approvalMarkFor } from '@/lib/print-approval-signatures';

/**
 * Status line for a printed approval block. Approved steps get a tick + the
 * word "APPROVED" (text keeps it readable on black-and-white printers);
 * rejected / revision-requested keep their existing wording and colours.
 */
export default function ApprovalStatusMark({
  action,
  fontSize,
}: {
  action: ApprovalAction;
  fontSize?: number;
}) {
  const mark = approvalMarkFor(action);
  return (
    <div
      style={{
        fontWeight: 'bold',
        fontSize,
        color: mark.color,
        marginBottom: 2,
        display: 'flex',
        alignItems: 'center',
        gap: 3,
      }}
    >
      {mark.showTick && (
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          aria-hidden="true"
          style={{ flexShrink: 0 }}
        >
          <path
            d="M1.5 5.5 L4 8 L8.5 2"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
      <span>{mark.text}</span>
    </div>
  );
}
