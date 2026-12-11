// Item 6: middleware blocks direct PR print URLs until the Director approves the related RFQ.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { NextRequest, NextResponse } = require('next/server');

const root = path.resolve(__dirname, '..');
function load(rel, mocks = {}) {
  const filename = path.join(root, rel);
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    fileName: filename,
  });
  const testModule = { exports: {} };
  const req = (r) => (r in mocks ? mocks[r] : require(r));
  vm.runInThisContext(`(function (require, module, exports) {\n${outputText}\n})`, { filename })(req, testModule, testModule.exports);
  return testModule.exports;
}

const ID = '123e4567-e89b-12d3-a456-426614174000';
const NATIVE = '223e4567-e89b-12d3-a456-426614174000';
const routeAccess = load('config/route-access.ts');
const printEligibility = load('lib/print-eligibility.ts');

let tables;
function freshTables({ approved }) {
  return {
    pr1_requests: [{ id: ID }],
    pr2_requests: [{ id: ID, pr1_id: ID, rfq_id: 'rfq1' }, { id: NATIVE, pr1_id: null, rfq_id: 'rfq2' }],
    pr2_requests_archive: [],
    rfq_batches: [
      { id: 'rfq1', status: 'closed', pr1_id: ID, pr2_id: ID },
      { id: 'rfq2', status: 'closed', pr1_id: null, pr2_id: NATIVE },
    ],
    approval_instances: ['rfq1', 'rfq2'].map((r, i) => ({
      id: 'i' + i, workflow_id: 'wf', document_type: 'RFQ', document_id: r,
      status: approved ? 'approved' : 'active', started_at: '2026-12-01T00:00:00Z',
    })),
    approval_steps: [{ workflow_id: 'wf', step_order: 2, role_required: 'approver', position_required: 'Director' }],
    approval_actions: approved
      ? ['i0', 'i1'].map(i => ({ instance_id: i, step_order: 2, action: 'approved', actor_position_snapshot: 'Director', acted_at: '2026-12-02T00:00:00Z' }))
      : [],
  };
}

const middlewareClientMock = {
  createMiddlewareSupabaseClient(request) {
    const role = request.headers.get('x-test-role');
    const position = request.headers.get('x-test-position') || null;
    const response = NextResponse.next();
    response.cookies.set('sb-session', 'refreshed');
    const supabase = {
      auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }), signOut: async () => ({}) },
      from(table) {
        const filters = [];
        const run = () => {
          if (table === 'profiles') return { data: [{ active: true, roles: { name: role }, positions: position ? { title: position } : null }], error: null };
          return { data: (tables[table] || []).filter(r => filters.every(([c, v]) => r[c] === v)), error: null };
        };
        const q = {
          select() { return q; },
          eq(c, v) { if (table !== 'profiles') filters.push([c, v]); return q; },
          limit() { return q; },
          maybeSingle: async () => ({ data: run().data[0] ?? null, error: null }),
          then(res, rej) { return Promise.resolve(run()).then(res, rej); },
        };
        return q;
      },
    };
    return { supabase, response };
  },
};

const middleware = load('middleware.ts', {
  '@/config/route-access': routeAccess,
  '@/lib/supabase/middleware': middlewareClientMock,
  '@/lib/print-eligibility': printEligibility,
  '@/types/auth': {},
});

const run = (pathname, role, position) => middleware.middleware(new NextRequest(`http://localhost${pathname}`, {
  headers: { 'x-test-role': role, ...(position ? { 'x-test-position': position } : {}) },
}));

test('unapproved PR print URLs redirect to a page the role can open, with print=blocked', async () => {
  tables = freshTables({ approved: false });
  const cases = [
    [`/pr1/${ID}/print`, 'employee', null, `/pr1/${ID}?print=blocked`],
    [`/pr1/${ID}/print`, 'approver', 'Department Head', `/pr1/${ID}?print=blocked`],
    [`/pr2/${ID}/print`, 'procurement', null, `/pr2/${ID}?print=blocked`],
    [`/pr2/${ID}/print`, 'approver', 'Director', `/pr2/${ID}?print=blocked`],
    [`/pr2/${ID}/print`, 'approver', 'Finance Director', '/approvals/pr2?print=blocked'],
    [`/planning/pr2/${NATIVE}/print`, 'employee', null, `/planning/pr2/${NATIVE}?print=blocked`],
    [`/planning/pr2/${NATIVE}/print`, 'procurement', null, `/pr2/${NATIVE}?print=blocked`],
  ];
  for (const [p, role, pos, dest] of cases) {
    const res = await run(p, role, pos);
    assert.equal(res.status, 307, `${role} ${p}`);
    assert.ok((res.headers.get('location') || '').endsWith(dest), `${role} ${p} -> ${res.headers.get('location')}`);
    assert.match(res.headers.get('set-cookie') || '', /sb-session=refreshed/, 'refreshed session cookie kept');
    assert.match(res.headers.get('cache-control') || '', /no-store/);
  }
});

test('Director-approved RFQ lets the same print URLs through, uncached', async () => {
  tables = freshTables({ approved: true });
  for (const [p, role, pos] of [
    [`/pr1/${ID}/print`, 'employee', null],
    [`/pr2/${ID}/print`, 'procurement', null],
    [`/pr2/${ID}/print`, 'approver', 'Director'],
    [`/planning/pr2/${NATIVE}/print`, 'employee', null],
  ]) {
    const res = await run(p, role, pos);
    assert.equal(res.status, 200, `${role} ${p}`);
    assert.equal(res.headers.get('location'), null);
    assert.match(res.headers.get('cache-control') || '', /no-store/);
  }
});

test('existing role denial still wins and other prints are untouched', async () => {
  tables = freshTables({ approved: true });
  const supplier = await run(`/pr2/${ID}/print`, 'supplier', null);
  assert.match(supplier.headers.get('location') || '', /\/dashboard\?access=denied/);
  tables = freshTables({ approved: false });
  const po = await run(`/po/${ID}/print`, 'procurement', null);
  assert.equal(po.status, 200);
  const grn = await run(`/grn/${ID}/print`, 'warehouse', null);
  assert.equal(grn.status, 200);
  const detail = await run(`/pr1/${ID}`, 'employee', null);
  assert.equal(detail.status, 200, 'ordinary PR viewing is not gated');
});
