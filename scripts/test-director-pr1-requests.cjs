const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const director = { role: 'approver', position: 'Director' };

function actualLifecycle(failingTable) {
  const tables = {
    pr2_requests: [{ id: 'p2', pr1_id: 'r1', status: 'approved' }],
    rfq_batches: [],
    po_requests: [{ id: 'po', pr2_id: 'p2', status: 'sent' }],
    deliveries: [{ id: 'delivery', po_id: 'po', status: 'delivered' }],
    grn_receipts: [{ delivery_id: 'delivery', status: 'closed' }],
  };
  const db = { from(table) {
    const query = { select() { return query; }, in() {
      return Promise.resolve(table === failingTable
        ? { data: null, error: new Error(`${table} unavailable`) }
        : { data: tables[table], error: null });
    } };
    return query;
  } };
  return load('lib/pr1.ts', {
    '@/lib/supabase': { supabase: db },
    '@/lib/auth-session': {},
    '@/types/pr1': { PR1_STATUS_LABELS: { approved: 'Approved' } },
    '@/lib/notifications': {},
    '@/lib/raw-material-access': {},
  });
}

test('strict lifecycle reads surface errors from every downstream table', async () => {
  for (const table of ['pr2_requests', 'rfq_batches', 'po_requests', 'deliveries', 'grn_receipts']) {
    const api = actualLifecycle(table);
    await assert.rejects(api.fetchPR1LifecycleSummaries([{ id: 'r1', status: 'approved' }], { strict: true }),
      new RegExp(`${table} unavailable`));
    await assert.doesNotReject(api.fetchPR1LifecycleSummaries([{ id: 'r1', status: 'approved' }]));
  }
});

test('strict lifecycle mode preserves the existing successful lifecycle result', async () => {
  const api = actualLifecycle();
  const rows = [{ id: 'r1', status: 'approved' }];
  const normal = await api.fetchPR1LifecycleSummaries(rows);
  const strict = await api.fetchPR1LifecycleSummaries(rows, { strict: true });
  assert.deepEqual(strict, normal);
  assert.equal(strict.r1.lifecycle_display_chip, 'completed');
});
function load(relative, mocks = {}) {
  const source = fs.readFileSync(path.join(root, relative), 'utf8');
  const mod = { exports: {} };
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
  } }).outputText;
  vm.runInNewContext(compiled, { module: mod, exports: mod.exports, require(id) {
    if (id in mocks) return mocks[id];
    if (id === '@/config/route-access') return load('config/route-access.ts');
    return require(id);
  } });
  return mod.exports;
}
const row = (i, overrides = {}) => ({
  id: String(i).padStart(5, '0'), pr1_number: `PR1-TEST-${i}`,
  requisitioner_name_snapshot: 'Requestor', department_name_snapshot: 'Operations',
  purpose: 'Office supplies', status: 'pending_approval', request_type: 'goods',
  priority: 'normal', submitted_at: '2026-12-10T01:00:00Z',
  date_required: '2026-12-31', ...overrides,
});
function setup(rows, { failure, lifecycle = {} } = {}) {
  const calls = [];
  const batches = [];
  const db = { from(table) {
    const call = { table, orders: [], predicates: [] }; calls.push(call);
    const q = {
      select(columns) { call.columns = columns; return q; },
      not(column, operator, value) { call.predicates.push([column, operator, value]); return q; },
      order(column, options) { call.orders.push([column, options]); return q; },
      range(start, end) { call.range = [start, end]; return q; },
      then(resolve, reject) {
        if (failure) return Promise.resolve({ data: null, error: failure }).then(resolve, reject);
        let data = [...rows];
        for (const [column, operator, value] of call.predicates) {
          assert.equal(operator, 'is'); assert.equal(value, null);
          data = data.filter(r => r[column] != null);
        }
        data.sort((a, b) => {
          for (const [column, options] of call.orders) {
            const compared = String(a[column]).localeCompare(String(b[column]));
            if (compared) return options.ascending ? compared : -compared;
          }
          return 0;
        });
        if (call.range) data = data.slice(call.range[0], call.range[1] + 1);
        return Promise.resolve({ data, error: null }).then(resolve, reject);
      },
    };
    return q;
  } };
  const api = load('lib/director-pr1-requests.ts', {
    '@/lib/supabase': { supabase: db },
    '@/types/pr1': { PR1_STATUS_LABELS: {
      draft: 'Draft', pending_approval: 'Pending Approval', rejected: 'Rejected',
      completed: 'Completed', revision_requested: 'Needs Revision', cancelled: 'Cancelled',
    } },
    '@/lib/pr1': {
      PR1_LIFECYCLE_FILTER_OPTIONS: [{ value: 'Pending Approval', label: 'Pending Approval' }],
      async fetchPR1LifecycleSummaries(batch) {
        batches.push(batch);
        return Object.fromEntries(batch.map(r => [r.id, lifecycle[r.id] || {
          lifecycle_display_label: r.status === 'completed' ? 'Completed (GRN Closed)' :
            r.status === 'rejected' ? 'Rejected' : r.status === 'revision_requested' ? 'Needs Revision' : 'Pending Approval',
          lifecycle_display_chip: r.status === 'completed' ? 'completed' :
            r.status === 'rejected' ? 'rejected' : 'pending',
        }]));
      },
    },
  });
  return { ...api, calls, batches };
}

test('only the exact Approver + Director combination can use this reader', async () => {
  const api = setup([row(1)]);
  for (const identity of [
    { role: 'approver', position: 'Finance Director' },
    { role: 'approver', position: 'Department Head' },
    { role: 'warehouse', position: 'Director' },
  ]) await assert.rejects(api.fetchDirectorPR1Requests(identity), /Director/);
  assert.equal(api.calls.length, 0);
  assert.equal((await api.fetchDirectorPR1Requests(director)).total_count, 1);
});

test('unsubmitted drafts are excluded, while submitted rejected/revision/completed and returned drafts remain', async () => {
  const api = setup([row(1, { submitted_at: null, status: 'draft' }),
    row(2, { status: 'rejected' }), row(3, { status: 'revision_requested' }),
    row(4, { status: 'completed' }), row(5, { status: 'draft' })]);
  const result = await api.fetchDirectorPR1Requests(director);
  assert.equal(result.total_count, 4);
  assert.ok(!result.requests.some(r => r.id === '00001'));
  assert.ok(result.requests.some(r => r.id === '00005'));
  assert.ok(api.calls.every(c => c.predicates.some(p => p[0] === 'submitted_at')));
});

test('search is literal across number, purpose, requestor and department', async () => {
  const api = setup([row(1, { requisitioner_name_snapshot: 'Maria' }),
    row(2, { department_name_snapshot: 'Planning' }), row(3, { purpose: '100% chemicals' })]);
  for (const [search, id] of [['maria', '00001'], ['planning', '00002'], ['100%', '00003'], ['PR1-TEST-2', '00002']]) {
    const result = await api.fetchDirectorPR1Requests(director, { search });
    assert.equal(result.total_count, 1); assert.equal(result.requests[0].id, id);
  }
  assert.equal((await api.fetchDirectorPR1Requests(director, { search: '%,id.neq.' })).total_count, 0);
});

test('type, priority and derived lifecycle filters combine before pagination/counting', async () => {
  const rows = Array.from({ length: 61 }, (_, i) => row(i, {
    request_type: i % 2 ? 'services' : 'goods', priority: i < 50 ? 'high' : 'normal',
  }));
  const lifecycle = Object.fromEntries(rows.map(r => [r.id, {
    lifecycle_display_label: 'Delivered', lifecycle_display_chip: 'received',
  }]));
  const api = setup(rows, { lifecycle });
  const result = await api.fetchDirectorPR1Requests(director, {
    request_type: 'goods', priority: 'high', status: 'Delivered', limit: 20, offset: 20,
  });
  assert.equal(result.total_count, 25); assert.equal(result.requests.length, 5);
  assert.equal(result.summary.total, 61);
  assert.ok(result.requests.every(r => r.request_type === 'goods' && r.priority === 'high'));
  assert.equal((await api.fetchDirectorPR1Requests(director, { status: 'Pending Approval' })).total_count, 0);
});

test('pagination is stable for tied submitted dates, with no missing or repeated records', async () => {
  const api = setup(Array.from({ length: 45 }, (_, i) => row(i)));
  const ids = [];
  for (const offset of [0, 20, 40]) {
    const result = await api.fetchDirectorPR1Requests(director, { offset, limit: 20 });
    assert.equal(result.total_count, 45); ids.push(...result.requests.map(r => r.id));
  }
  assert.equal(new Set(ids).size, 45); assert.equal(ids.length, 45);
  assert.equal(ids[0], '00044'); assert.equal(ids[44], '00000');
});

test('more than the Supabase default row cap is read in bounded batches without dropping matches', async () => {
  const api = setup(Array.from({ length: 1201 }, (_, i) => row(i)));
  const result = await api.fetchDirectorPR1Requests(director, { offset: 1200, limit: 20 });
  assert.equal(result.total_count, 1201); assert.equal(result.requests.length, 1);
  assert.ok(api.calls.length >= 3);
  assert.ok(api.calls.every(c => c.range && c.range[1] - c.range[0] < 500));
  assert.ok(api.batches.every(b => b.length <= 100));
});

test('global lifecycle summaries do not change when filtering or paging', async () => {
  const api = setup([row(1), row(2, { status: 'completed' }), row(3, { status: 'rejected' })]);
  const full = await api.fetchDirectorPR1Requests(director);
  const filtered = await api.fetchDirectorPR1Requests(director, { priority: 'high' });
  assert.deepEqual(JSON.parse(JSON.stringify(full.summary)), { total: 3, active: 1, completed: 1, closed: 1 });
  assert.deepEqual(JSON.parse(JSON.stringify(filtered.summary)), JSON.parse(JSON.stringify(full.summary)));
  assert.equal(filtered.total_count, 0);
});

test('read failures are surfaced instead of becoming an empty success', async () => {
  const api = setup([], { failure: new Error('read denied') });
  await assert.rejects(api.fetchDirectorPR1Requests(director), /read denied/);
});

test('empty results and out-of-range pages retain correct counts', async () => {
  const empty = await setup([]).fetchDirectorPR1Requests(director);
  assert.equal(empty.total_count, 0); assert.equal(empty.requests.length, 0);
  const beyond = await setup([row(1)]).fetchDirectorPR1Requests(director, { offset: 20 });
  assert.equal(beyond.total_count, 1); assert.equal(beyond.requests.length, 0);
});
