// Item 4 regression: Director RFQ approval queue priority follows request origin.
// PR1-linked (Employee Goods/Services) -> live PR1 priority (unchanged behaviour).
// PR2-native (Raw Materials / Planning-direct) -> PR2 priority.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');

function load(relative, mocks = {}) {
  const source = fs.readFileSync(path.join(root, relative), 'utf8');
  const mod = { exports: {} };
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
  } }).outputText;
  vm.runInNewContext(compiled, { module: mod, exports: mod.exports, require(id) {
    if (id in mocks) return mocks[id];
    if (id === '@/lib/pr2-classification') return load('lib/pr2-classification.ts');
    return require(id);
  } });
  return mod.exports;
}

const WF = 'wf-rfq';
function setup({ pr2s, pr1s }) {
  const selects = {};
  const tables = {
    approval_instances: pr2s.map((p, i) => ({
      id: `inst-${i}`, workflow_id: WF, document_id: `rfq-${i}`, current_step: 2,
      status: 'active', started_at: `2026-12-11T0${i}:00:00Z`,
    })),
    rfq_batches: pr2s.map((p, i) => ({ id: `rfq-${i}`, rfq_number: `RFQ-${i}`, pr1_id: p.pr1_id, pr2_id: p.id })),
    approval_workflows: [{ id: WF, code: 'RFQ_APPROVAL' }],
    approval_steps: [{ workflow_id: WF, step_order: 2, role_required: 'approver', position_required: 'Director', action_label: 'Approve', is_final: true }],
    pr2_requests: pr2s.map(p => ({
      pr2_number: `PR2-${p.id}`, requisitioner_name_snapshot: 'R', department_name_snapshot: 'D',
      department_id: null, purpose: 'P', date_required: '2026-12-31', status: 'approved', ...p,
    })),
    pr1_requests: pr1s,
  };
  const db = { from(table) {
    const q = {
      select(cols) { selects[table] = cols; return q; },
      eq() { return q; }, in() { return q; }, order() { return q; },
      then(resolve, reject) { return Promise.resolve({ data: tables[table], error: null }).then(resolve, reject); },
    };
    return q;
  } };
  const api = load('lib/rfq-approvals.ts', {
    '@/lib/supabase': { supabase: db },
    '@/lib/notifications': {},
  });
  return { api, selects };
}

test('PR2 select includes priority so PR2-native requests can resolve it', async () => {
  const { api, selects } = setup({ pr2s: [{ id: 'a', pr1_id: null, request_type: 'raw_material', priority: 'high' }], pr1s: [] });
  await api.fetchRfqCanvassingApprovalQueue();
  assert.match(selects.pr2_requests, /\bpriority\b/);
  assert.match(selects.pr2_requests, /\bpr1_id\b/);
});

test('Raw Materials (no PR1) shows its stored High / Medium / Normal', async () => {
  for (const priority of ['high', 'medium', 'normal']) {
    const { api } = setup({ pr2s: [{ id: 'a', pr1_id: null, request_type: 'raw_material', priority }], pr1s: [] });
    const [row] = await api.fetchRfqCanvassingApprovalQueue();
    assert.equal(row.pr1_priority, priority);
  }
});

test('Employee Goods keeps live PR1 priority even when the PR2 copy is stale', async () => {
  const { api } = setup({
    pr2s: [{ id: 'g', pr1_id: 'pr1-g', request_type: 'goods', priority: 'normal' }],
    pr1s: [{ id: 'pr1-g', priority: 'high', request_type: 'goods' }],
  });
  const [row] = await api.fetchRfqCanvassingApprovalQueue();
  assert.equal(row.pr1_priority, 'high');
  assert.equal(row.request_type, 'goods');
});

test('Employee Services keeps PR1 priority; PR2 High copy does not override PR1 Normal', async () => {
  const { api } = setup({
    pr2s: [{ id: 's', pr1_id: 'pr1-s', request_type: 'services', priority: 'high' }],
    pr1s: [{ id: 'pr1-s', priority: 'normal', request_type: 'services' }],
  });
  const [row] = await api.fetchRfqCanvassingApprovalQueue();
  assert.equal(row.pr1_priority, 'normal');
});

test('mixed queue keeps routing fields unchanged', async () => {
  const { api } = setup({
    pr2s: [
      { id: 'g', pr1_id: 'pr1-g', request_type: 'goods', priority: 'normal' },
      { id: 'r', pr1_id: null, request_type: 'raw_material', priority: 'medium' },
    ],
    pr1s: [{ id: 'pr1-g', priority: 'medium', request_type: 'goods' }],
  });
  const rows = await api.fetchRfqCanvassingApprovalQueue();
  assert.deepEqual(rows.map(r => [r.pr2_id, r.pr1_priority, r.workflow_code, r.current_step, r.step_position_required]), [
    ['g', 'medium', 'RFQ_APPROVAL', 2, 'Director'],
    ['r', 'medium', 'RFQ_APPROVAL', 2, 'Director'],
  ]);
});

test('resolveRfqPriority: linked request never falls back to PR2', () => {
  const { api } = setup({ pr2s: [], pr1s: [] });
  assert.equal(api.resolveRfqPriority('pr1', undefined, 'high'), undefined);
  assert.equal(api.resolveRfqPriority(null, undefined, 'high'), 'high');
});

// Shared helper used by the PR2 detail page and the PR2-stage approval queue/detail.
test('resolvePR2PriorityByOrigin: linked follows PR1, native follows PR2, unreadable PR1 keeps PR2 copy', () => {
  const { resolvePR2PriorityByOrigin, resolvePR2Priority } = load('lib/pr2-classification.ts');
  // Employee Goods/Services: live PR1 wins over a stale PR2 copy
  assert.equal(resolvePR2PriorityByOrigin({ pr1_id: 'p', priority: 'normal' }, 'high'), 'high');
  assert.equal(resolvePR2PriorityByOrigin({ pr1_id: 'p', priority: 'high' }, 'medium'), 'medium');
  assert.equal(resolvePR2PriorityByOrigin({ pr1_id: 'p', priority: 'high' }, 'normal'), 'normal');
  // PR1 not readable (RLS) -> previous behaviour: PR2 copy
  assert.equal(resolvePR2PriorityByOrigin({ pr1_id: 'p', priority: 'medium' }, undefined), 'medium');
  // Raw Materials / Planning Services: PR2 is the source; PR1 value ignored
  for (const v of ['high', 'medium', 'normal']) {
    assert.equal(resolvePR2PriorityByOrigin({ pr1_id: null, priority: v }, 'high'), v);
  }
  assert.equal(resolvePR2PriorityByOrigin({ pr1_id: null, priority: null }, undefined), 'normal');
  // Existing helper is unchanged (still PR2-first) for callers not migrated
  assert.equal(resolvePR2Priority({ pr1_id: 'p', priority: 'normal' }, { priority: 'high' }), 'normal');
});

// List priority filters (PR2 list, PO list, deliveries) must select the same rows the lists display.
test('fetchPr2IdsByDisplayPriority matches the displayed priority for every origin', async () => {
  const { fetchPr2IdsByDisplayPriority, resolvePR2PriorityByOrigin } = load('lib/pr2-classification.ts');
  const pr1 = [
    { id: 'p-high', priority: 'high' }, { id: 'p-med', priority: 'medium' }, { id: 'p-norm', priority: 'normal' },
  ];
  const hiddenPr1 = { id: 'p-hidden', priority: 'normal' }; // exists but not readable by this user (RLS)
  const pr2 = [
    { id: 'goods-stale', pr1_id: 'p-high', priority: 'normal' },   // shows High
    { id: 'svc-stale',   pr1_id: 'p-med',  priority: 'high' },     // shows Medium
    { id: 'goods-norm',  pr1_id: 'p-norm', priority: 'high' },     // shows Normal
    { id: 'raw-high',    pr1_id: null,     priority: 'high' },     // shows High
    { id: 'plan-med',    pr1_id: null,     priority: 'medium' },   // shows Medium
    { id: 'hidden-copy', pr1_id: 'p-hidden', priority: 'high' },   // PR1 unreadable -> shows copy High
  ];
  const db = { from(table) {
    const f = { eq: {}, isNull: false, notNull: false, inCol: null, inVals: null };
    const q = {
      select() { return q; },
      eq(c, v) { f.eq[c] = v; return q; },
      is(c) { f.isNull = c; return q; },
      not(c) { f.notNull = c; return q; },
      in(c, v) { f.inCol = c; f.inVals = v; return q; },
      then(res, rej) {
        let rows = table === 'pr1_requests' ? pr1 : pr2; // hidden PR1 never returned
        rows = rows.filter(r => Object.entries(f.eq).every(([c, v]) => r[c] === v));
        if (f.isNull) rows = rows.filter(r => r[f.isNull] == null);
        if (f.notNull) rows = rows.filter(r => r[f.notNull] != null);
        if (f.inCol) rows = rows.filter(r => f.inVals.includes(r[f.inCol]));
        return Promise.resolve({ data: rows, error: null }).then(res, rej);
      },
    };
    return q;
  } };
  const pr1Map = Object.fromEntries(pr1.map(p => [p.id, p.priority]));
  for (const want of ['high', 'medium', 'normal']) {
    const got = Array.from(await fetchPr2IdsByDisplayPriority(db, want)).map(String).sort(); // copy out of the vm realm
    const expected = pr2.filter(r => resolvePR2PriorityByOrigin(r, r.pr1_id ? pr1Map[r.pr1_id] : undefined) === want).map(r => r.id).sort();
    assert.deepEqual(got, expected, `filter ${want}`);
  }
  assert.ok(hiddenPr1); // documents the RLS case above
});
