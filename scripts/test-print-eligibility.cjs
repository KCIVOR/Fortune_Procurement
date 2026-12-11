// Item 6: PR printing only after Director approval of the related RFQ.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
function load(rel) {
  const filename = path.join(root, rel);
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    fileName: filename,
  });
  const testModule = { exports: {} };
  vm.runInThisContext(`(function (require, module, exports) {\n${outputText}\n})`, { filename })(require, testModule, testModule.exports);
  return testModule.exports;
}
const pe = load('lib/print-eligibility.ts');

// ── In-memory Supabase stand-in ────────────────────────────────────────────
function makeDb(tables, { failTable } = {}) {
  const reads = [];
  return {
    reads,
    from(table) {
      const filters = [];
      let lim = Infinity;
      const run = () => {
        reads.push(table);
        if (failTable === table) return { data: null, error: { message: 'boom' } };
        const data = (tables[table] || []).filter(r => filters.every(([c, v]) => r[c] === v)).slice(0, lim);
        return { data, error: null };
      };
      const q = {
        select() { return q; },
        eq(c, v) { filters.push([c, v]); return q; },
        limit(n) { lim = n; return q; },
        maybeSingle() {
          const r = run();
          return Promise.resolve(r.error ? r : { data: r.data[0] ?? null, error: null });
        },
        then(res, rej) { return Promise.resolve(run()).then(res, rej); },
      };
      return q;
    },
  };
}

const WF = 'wf-rfq';
const STEPS = [
  { workflow_id: WF, step_order: 1, role_required: 'procurement', position_required: 'Procurement Manager' },
  { workflow_id: WF, step_order: 2, role_required: 'approver', position_required: 'Director' },
];
const act = (instance_id, step_order, action, pos, at) => ({ instance_id, step_order, action, actor_position_snapshot: pos, acted_at: at });

/** One PR1 → RFQ → PR2 chain plus one native PR2 → RFQ chain, Director-approved. */
function world(over = {}) {
  const t = {
    pr1_requests: [{ id: 'pr1' }, { id: 'pr1-stock' }],
    pr2_requests: [
      { id: 'pr2', pr1_id: 'pr1', rfq_id: 'rfq1' },
      { id: 'pr2-native', pr1_id: null, rfq_id: 'rfq2' },
      { id: 'pr2-none', pr1_id: null, rfq_id: null },
    ],
    pr2_requests_archive: [],
    rfq_batches: [
      { id: 'rfq1', status: 'closed', pr1_id: 'pr1', pr2_id: 'pr2' },
      { id: 'rfq2', status: 'closed', pr1_id: null, pr2_id: 'pr2-native' },
    ],
    approval_instances: [
      { id: 'i1', workflow_id: WF, document_type: 'RFQ', document_id: 'rfq1', status: 'approved', started_at: '2026-12-01T00:00:00Z' },
      { id: 'i2', workflow_id: WF, document_type: 'RFQ', document_id: 'rfq2', status: 'approved', started_at: '2026-12-01T00:00:00Z' },
    ],
    approval_steps: STEPS,
    approval_actions: [
      act('i1', 1, 'approved', 'Procurement Manager', '2026-12-02T00:00:00Z'),
      act('i1', 2, 'approved', 'Director', '2026-12-03T00:00:00Z'),
      act('i2', 1, 'approved', 'Procurement Manager', '2026-12-02T00:00:00Z'),
      act('i2', 2, 'approved', 'Director', '2026-12-03T00:00:00Z'),
    ],
  };
  return { ...t, ...over };
}
const check = (tables, kind, id, opts) => pe.fetchPrintEligibility(makeDb(tables, opts), kind, id);
const plain = (v) => JSON.parse(JSON.stringify(v));

test('Director-approved RFQ unlocks the PR1, its Goods/Services PR2 and a native PR2', async () => {
  assert.deepEqual(plain(await check(world(), 'PR1', 'pr1')), { allowed: true, rfqId: 'rfq1', instanceId: 'i1' });
  assert.deepEqual(plain(await check(world(), 'PR2', 'pr2')), { allowed: true, rfqId: 'rfq1', instanceId: 'i1' });
  assert.deepEqual(plain(await check(world(), 'PR2', 'pr2-native')), { allowed: true, rfqId: 'rfq2', instanceId: 'i2' });
});

test('no RFQ (incl. PR1 resolved from stock) is never printable', async () => {
  assert.equal((await check(world(), 'PR1', 'pr1-stock')).reason, 'no_rfq');
  assert.equal((await check(world(), 'PR2', 'pr2-none')).reason, 'no_rfq');
});

test('missing document is not_found', async () => {
  assert.equal((await check(world(), 'PR1', 'nope')).reason, 'not_found');
  assert.equal((await check(world(), 'PR2', 'nope')).reason, 'not_found');
});

test('RFQ waiting for the Director (active), or not closed, stays blocked', async () => {
  const w = world();
  w.approval_instances[0].status = 'active';
  w.approval_actions = w.approval_actions.filter(a => !(a.instance_id === 'i1' && a.step_order === 2));
  assert.equal((await check(w, 'PR1', 'pr1')).reason, 'not_approved');
  const open = world();
  open.rfq_batches[0].status = 'open';
  assert.equal((await check(open, 'PR2', 'pr2')).reason, 'not_approved');
});

test('rejected / revision / cancelled latest instance stays blocked', async () => {
  for (const status of ['rejected', 'revision_requested', 'cancelled']) {
    const w = world();
    w.approval_instances[0].status = status;
    assert.equal((await check(w, 'PR1', 'pr1')).reason, 'not_approved', status);
  }
});

test('an older approved instance does not unlock a newer active one', async () => {
  const w = world();
  w.approval_instances.push({ id: 'i1b', workflow_id: WF, document_type: 'RFQ', document_id: 'rfq1', status: 'active', started_at: '2026-12-05T00:00:00Z' });
  assert.equal((await check(w, 'PR1', 'pr1')).reason, 'not_approved');
});

test('only an approver + Director step action unlocks (Dept Head / Ops Mgr / Finance Director do not)', async () => {
  for (const pos of ['Department Head', 'Operations Manager', 'Finance Director', 'Procurement Manager']) {
    const w = world();
    w.approval_actions = w.approval_actions.map(a => (a.instance_id === 'i1' && a.step_order === 2 ? { ...a, actor_position_snapshot: pos } : a));
    assert.equal((await check(w, 'PR1', 'pr1')).reason, 'not_approved', pos);
  }
  const noDirectorStep = world({ approval_steps: STEPS.map(s => (s.step_order === 2 ? { ...s, position_required: 'Operations Manager' } : s)) });
  assert.equal((await check(noDirectorStep, 'PR1', 'pr1')).reason, 'not_approved');
});

test('latest Director action must be approved (later revision after approval blocks)', async () => {
  const w = world();
  w.approval_actions.push(act('i1', 2, 'revision_requested', 'Director', '2026-12-04T00:00:00Z'));
  assert.equal((await check(w, 'PR1', 'pr1')).reason, 'not_approved');
});

test('conflicting or multiple RFQ links are ambiguous', async () => {
  const two = world();
  two.rfq_batches.push({ id: 'rfq9', status: 'closed', pr1_id: null, pr2_id: 'pr2' });
  assert.equal((await check(two, 'PR2', 'pr2')).reason, 'ambiguous');
  const wrong = world();
  wrong.rfq_batches[0].pr2_id = 'someone-else';
  assert.equal((await check(wrong, 'PR2', 'pr2')).reason, 'ambiguous');
  const tie = world();
  tie.approval_instances.push({ id: 'i1c', workflow_id: WF, document_type: 'RFQ', document_id: 'rfq1', status: 'active', started_at: '2026-12-01T00:00:00Z' });
  assert.equal((await check(tie, 'PR1', 'pr1')).reason, 'ambiguous');
});

test('archived PR2 is checked by the same ID only', async () => {
  const w = world();
  w.pr2_requests = w.pr2_requests.filter(r => r.id !== 'pr2');
  w.pr2_requests_archive = [{ id: 'pr2', pr1_id: 'pr1', rfq_id: 'rfq1' }];
  assert.equal((await check(w, 'PR2', 'pr2')).allowed, true);
  const db = makeDb(world());
  await pe.fetchPrintEligibility(db, 'PR2', 'pr2');
  assert.ok(!db.reads.includes('pr2_requests_archive'), 'live hit must not read the archive');
});

test('read errors deny with read_error and never fall through', async () => {
  for (const t of ['pr1_requests', 'rfq_batches', 'approval_instances', 'approval_steps', 'approval_actions']) {
    assert.equal((await check(world(), 'PR1', 'pr1', { failTable: t })).reason, 'read_error', t);
  }
  const db = makeDb(world(), { failTable: 'pr2_requests' });
  assert.equal((await pe.fetchPrintEligibility(db, 'PR2', 'pr2')).reason, 'read_error');
  assert.ok(!db.reads.includes('pr2_requests_archive'), 'a live read error must not fall back to the archive');
});

test('parsePrPrintPath matches only the three PR print routes', () => {
  const id = '123e4567-e89b-12d3-a456-426614174000';
  assert.deepEqual(plain(pe.parsePrPrintPath(`/pr1/${id}/print`)), { kind: 'PR1', id, fallbackPaths: [`/pr1/${id}`] });
  assert.equal(pe.parsePrPrintPath(`/pr2/${id}/print/`).kind, 'PR2');
  assert.deepEqual(plain(pe.parsePrPrintPath(`/planning/pr2/${id}/print`).fallbackPaths), [`/planning/pr2/${id}`, `/pr2/${id}`]);
  for (const p of [`/po/${id}/print`, `/grn/${id}/print`, `/pr1/${id}`, `/pr1/abc/print`, `/pr2/${id}/print/extra`]) {
    assert.equal(pe.parsePrPrintPath(p), null, p);
  }
});
