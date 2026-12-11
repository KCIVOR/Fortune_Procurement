'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ClipboardList, Clock, CircleCheck, Archive, Eye, FileText } from 'lucide-react';
import { format } from 'date-fns';
import PageHeader from '@/components/shared/PageHeader';
import FilterBar from '@/components/shared/FilterBar';
import type { FilterConfig } from '@/components/shared/FilterBar.types';
import { StatCard } from '@/components/shared/StatCard';
import { KPI_GRID_CLASS } from '@/components/shared/kpi-grid';
import StatusChip from '@/components/shared/StatusChip';
import PriorityChip from '@/components/shared/PriorityChip';
import { RequestTypeBadge } from '@/components/shared/RequestTypeBadge';
import PaginationControls from '@/components/shared/PaginationControls';
import EmptyState from '@/components/shared/EmptyState';
import { TableSkeleton } from '@/components/shared/structural-skeletons';
import { Button } from '@/components/ui/button';
import { fetchDirectorPR1Requests } from '@/lib/director-pr1-requests';
import type { DirectorPR1Result } from '@/lib/director-pr1-requests';
import { PR1_LIFECYCLE_FILTER_OPTIONS } from '@/lib/pr1';
import type { UserProfile } from '@/types/auth';

const PAGE_SIZE = 20;
function displayDate(value: string | null): string {
  if (!value || Number.isNaN(new Date(value).getTime())) return '—';
  return format(new Date(value), 'MMM d, yyyy');
}

/** Director-only read overview; operational and approval controls stay elsewhere. */
export default function DirectorPR1Requests({ profile }: { profile: UserProfile }) {
  const [result, setResult] = useState<DirectorPR1Result | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [requestType, setRequestType] = useState('all');
  const [priority, setPriority] = useState('all');
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(false);
    fetchDirectorPR1Requests(profile, {
      search: appliedSearch, status, request_type: requestType, priority,
      limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE,
    }).then(data => {
      if (cancelled) return;
      const lastPage = Math.max(1, Math.ceil(data.total_count / PAGE_SIZE));
      if (page > lastPage) { setPage(lastPage); return; }
      setResult(data);
    }).catch(() => {
      if (!cancelled) { setResult(null); setError(true); }
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [profile, appliedSearch, status, requestType, priority, page, retry]);

  const summary = result?.summary ?? { total: 0, active: 0, completed: 0, closed: 0 };
  const filters: FilterConfig[] = [
    { type: 'search', id: 'director-pr1-search', label: 'Search',
      placeholder: 'PR1 number, requestor, department, purpose...', value: search,
      onChange: value => setSearch(value as string) },
    { type: 'select', id: 'director-pr1-status', label: 'Status', value: status,
      onChange: value => { setStatus(value as string); setPage(1); },
      options: [{ value: 'all', label: 'All Statuses' },
        ...(result?.statusOptions ?? PR1_LIFECYCLE_FILTER_OPTIONS.map(option => option.value))
          .map(value => ({ value, label: value }))] },
    { type: 'select', id: 'director-pr1-type', label: 'Type', value: requestType,
      onChange: value => { setRequestType(value as string); setPage(1); },
      options: [{ value: 'all', label: 'All Types' }, { value: 'goods', label: 'Goods' }, { value: 'services', label: 'Services' }] },
    { type: 'select', id: 'director-pr1-priority', label: 'Priority', value: priority,
      onChange: value => { setPriority(value as string); setPage(1); },
      options: [{ value: 'all', label: 'All Priorities' }, { value: 'normal', label: 'Normal' },
        { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }] },
  ];
  const clear = () => {
    setSearch(''); setAppliedSearch(''); setStatus('all'); setRequestType('all'); setPriority('all'); setPage(1);
  };
  const hasFilters = !!appliedSearch.trim() || status !== 'all' || requestType !== 'all' || priority !== 'all';

  return (
    <>
      <PageHeader title="PR1 Requests" description="View submitted purchase requests across all departments." />
      <div className={`${KPI_GRID_CLASS} mb-6`}>
        <StatCard label="Submitted Requests" value={summary.total} isLoading={loading} accent="blue" icon={<ClipboardList className="w-5 h-5" />} />
        <StatCard label="In Progress" value={summary.active} isLoading={loading} accent="amber" icon={<Clock className="w-5 h-5" />} />
        <StatCard label="Completed" value={summary.completed} isLoading={loading} accent="green" icon={<CircleCheck className="w-5 h-5" />} />
        <StatCard label="Closed" value={summary.closed} isLoading={loading} accent="red" icon={<Archive className="w-5 h-5" />} subtext="Rejected, cancelled or resolved internally" />
      </div>
      <FilterBar filters={filters} onApply={() => { setAppliedSearch(search); setPage(1); }}
        onClear={clear} loading={loading} resultCount={result?.total_count ?? 0} resultLabel="request" className="mb-6" />
      {loading ? <TableSkeleton rows={5} cols={8} /> : error ? (
        <div role="alert" className="rounded-md border border-pq-danger-200 bg-pq-danger-50 p-4 text-sm text-pq-danger-900">
          <p>Unable to load submitted PR1 requests. Please try again.</p>
          <Button variant="outline" className="mt-3" onClick={() => setRetry(value => value + 1)}>Retry</Button>
        </div>
      ) : !result?.requests.length ? (
        <div className="rounded-md border border-pq-neutral-200 bg-pq-white">
          <EmptyState icon={FileText} title={hasFilters ? 'No matching PR1 requests' : 'No submitted PR1 requests'}
            description={hasFilters ? 'Try adjusting or clearing your filters.' : 'Purchase requests will appear here after submission.'} />
        </div>
      ) : (
        <div className="space-y-4">
          <div className="overflow-hidden rounded-md border border-pq-neutral-200 bg-pq-white">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">Submitted purchase requests</caption>
                <thead className="border-b border-pq-neutral-200 bg-pq-neutral-50">
                  <tr>{['PR1 No.', 'Requestor / Department', 'Purpose', 'Date Required', 'Submitted', 'Type / Priority', 'Status', 'View'].map(label => (
                    <th key={label} scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-pq-neutral-500">{label}</th>
                  ))}</tr>
                </thead>
                <tbody className="divide-y divide-pq-neutral-200">
                  {result.requests.map(row => (
                    <tr key={row.id} className="transition-colors hover:bg-pq-neutral-50">
                      <td className="whitespace-nowrap px-4 py-3.5 font-mono font-medium text-pq-neutral-900">{row.pr1_number}</td>
                      <td className="px-4 py-3.5"><p className="font-medium text-pq-neutral-900">{row.requisitioner_name_snapshot || '—'}</p><p className="text-xs text-pq-neutral-500">{row.department_name_snapshot || '—'}</p></td>
                      <td className="min-w-[160px] max-w-xs px-4 py-3.5 text-pq-neutral-600"><p className="line-clamp-2" title={row.purpose}>{row.purpose || '—'}</p></td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-pq-neutral-500">{displayDate(row.date_required)}</td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-pq-neutral-500">{displayDate(row.submitted_at)}</td>
                      <td className="px-4 py-3.5"><div className="flex flex-col items-start gap-1.5"><RequestTypeBadge type={row.request_type ?? 'goods'} /><PriorityChip priority={row.priority ?? 'normal'} /></div></td>
                      <td className="px-4 py-3.5"><StatusChip status={row.lifecycle_display_chip} label={row.lifecycle_display_label} size="sm" /></td>
                      <td className="px-4 py-3.5"><Link href={`/pr1/${row.id}`} aria-label={`View ${row.pr1_number}`}
                        className="inline-flex items-center gap-1.5 rounded text-xs font-medium text-pq-primary-600 transition hover:text-pq-primary-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pq-primary-500"><Eye className="w-3.5 h-3.5" />View</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <PaginationControls currentPage={page} totalPages={Math.max(1, Math.ceil(result.total_count / PAGE_SIZE))}
            pageSize={PAGE_SIZE} totalCount={result.total_count} entityLabel="requests" loading={loading} onPageChange={setPage} />
        </div>
      )}
    </>
  );
}
