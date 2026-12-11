import { format } from 'date-fns';
import type { PR2Request } from '@/types/pr2';

/** Preparation is identity, not an approval action. React escapes all entered text. */
export default function PR2PreparerSignature({ pr2 }: {
  pr2: Pick<PR2Request, 'prepared_by_name_snapshot' | 'prepared_by_position_snapshot' | 'prepared_at'>;
}) {
  const date = pr2.prepared_at ? new Date(pr2.prepared_at) : null;
  return (
    <div>
      <div style={{ fontWeight: 'bold', marginBottom: 12 }}>Prepared By:</div>
      <div style={{ borderTop: '1px solid #000', paddingTop: 3 }}>
        <div style={{ fontWeight: 'bold', overflowWrap: 'anywhere' }}>{pr2.prepared_by_name_snapshot || '—'}</div>
        <div>{pr2.prepared_by_position_snapshot || 'Warehouse'}</div>
        {date && !Number.isNaN(date.getTime()) && <div style={{ fontSize: 8, color: '#555', marginTop: 2 }}>{format(date, 'MM/dd/yyyy hh:mm a')}</div>}
      </div>
    </div>
  );
}
