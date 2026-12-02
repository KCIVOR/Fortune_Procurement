const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const migrationPath = path.join(root, 'supabase/migrations/20261202192513_rfq_supplier_item_scope.sql');

function loadHelper() {
  const file = 'lib/rfq-item-scope.ts';
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(code, { exports: mod.exports, module: mod });
  return mod.exports;
}

// ─── Migration contract ──────────────────────────────────────────────────────

test('migration creates scope column, table and RLS', () => {
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.match(sql, /ADD COLUMN IF NOT EXISTS item_scope/);
  assert.match(sql, /CHECK \(item_scope IN \('all', ?'selected'\)\)/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.rfq_supplier_items/);
  assert.match(sql, /ALTER TABLE public\.rfq_supplier_items ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /num_nonnulls\(pr1_item_id, pr2_item_id\) = 1/);
  assert.match(sql, /NULLS NOT DISTINCT/);
});

test('migration defines helpers, RPC and guard trigger', () => {
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.match(sql, /FUNCTION public\.rfq_supplier_covers_item/);
  assert.match(sql, /FUNCTION public\.supplier_can_read_pr1_item/);
  assert.match(sql, /FUNCTION public\.supplier_can_read_pr2_item/);
  assert.match(sql, /FUNCTION public\.set_rfq_supplier_item_scope/);
  assert.match(sql, /not_authorized/);
  assert.match(sql, /rfq_not_editable/);
  assert.match(sql, /invalid_items/);
  assert.match(sql, /item_in_use/);
  assert.match(sql, /CREATE TRIGGER .*rfq_suppliers/s);
  assert.match(sql, /item_scope IS DISTINCT FROM OLD\.item_scope/);
});

test('migration replaces every supplier item-read policy and quote write check', () => {
  const sql = fs.readFileSync(migrationPath, 'utf8');
  for (const name of [
    'Scoped users can read PR1 items',
    'pr1_attachments_select',
    'Scoped users can read validation items',
    'Suppliers can read assigned pr2_items',
    'pr2_item_attachments_select',
    'pr1_attachments_storage_download',
    'pr2_item_attachments_storage_download',
    'Suppliers can insert own quotes',
    'Suppliers can update own quotes',
  ]) {
    assert.ok(sql.includes(`DROP POLICY IF EXISTS "${name}"`), `drops policy ${name}`);
    assert.ok(sql.includes(`CREATE POLICY "${name}"`), `recreates policy ${name}`);
  }
});

test('migration does not touch unrelated tables or functions', () => {
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.doesNotMatch(sql, /FUNCTION public\.can_read_pr1\b/);
  assert.doesNotMatch(sql, /FUNCTION public\.can_read_warehouse_validation\b/);
  assert.doesNotMatch(sql, /FUNCTION public\.can_read_pr2_raw_material\b/);
  assert.doesNotMatch(sql, /FUNCTION public\.is_supplier_assigned_to_pr[12]\b/);
  assert.doesNotMatch(sql, /ALTER TABLE public\.(?!rfq_suppliers|rfq_supplier_items)/);
});

// ─── Scope helper ────────────────────────────────────────────────────────────

test('supplierCoversItem: all, selected, empty selected, external, declined', () => {
  const { supplierCoversItem } = loadHelper();
  const map = { s2: ['i1'], s3: [] };
  assert.equal(supplierCoversItem({ id: 's1', item_scope: 'all', status: 'invited' }, 'i1', map), true);
  assert.equal(supplierCoversItem({ id: 's1', status: 'invited' }, 'i1', map), true, 'missing scope = all');
  assert.equal(supplierCoversItem({ id: 's2', item_scope: 'selected', status: 'invited' }, 'i1', map), true);
  assert.equal(supplierCoversItem({ id: 's2', item_scope: 'selected', status: 'invited' }, 'i2', map), false);
  assert.equal(supplierCoversItem({ id: 's3', item_scope: 'selected', status: 'invited' }, 'i1', map), false, 'fails closed');
  assert.equal(supplierCoversItem({ id: 'x', item_scope: 'selected', is_external: true, status: 'submitted' }, 'i9', map), true);
});

test('findUncoveredItems: lists items no live supplier covers', () => {
  const { findUncoveredItems } = loadHelper();
  const items = [
    { id: 'i1', item_code: 'A' },
    { id: 'i2', item_code: 'B' },
    { id: 'i3', item_code: 'C' },
  ];
  const suppliers = [
    { id: 's1', item_scope: 'selected', status: 'invited' },
    { id: 's2', item_scope: 'selected', status: 'invited' },
    { id: 's3', item_scope: 'selected', status: 'declined' },
  ];
  const map = { s1: ['i1'], s2: ['i2'], s3: ['i3'] };
  assert.deepEqual(findUncoveredItems(items, suppliers, map).map(i => i.id), ['i3']);
  assert.deepEqual(findUncoveredItems(items, [], map).map(i => i.id), ['i1', 'i2', 'i3']);
  const withAll = suppliers.concat([{ id: 's4', item_scope: 'all', status: 'invited' }]);
  assert.deepEqual(findUncoveredItems(items, withAll, map), []);
});

test('filterItemsForSupplier keeps only scoped items', () => {
  const { filterItemsForSupplier } = loadHelper();
  const items = [{ id: 'i1' }, { id: 'i2' }, { id: 'i3' }];
  assert.deepEqual(filterItemsForSupplier(items, 'all', ['i1']).map(i => i.id), ['i1', 'i2', 'i3']);
  assert.deepEqual(filterItemsForSupplier(items, 'selected', ['i2']).map(i => i.id), ['i2']);
  assert.deepEqual(filterItemsForSupplier(items, 'selected', []), []);
});
