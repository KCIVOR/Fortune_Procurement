const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.resolve(__dirname, '..');

function compile(file) {
  return ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
}

function load(file, requireStub) {
  const mod = { exports: {} };
  vm.runInNewContext(compile(file), {
    exports: mod.exports,
    module: mod,
    require: requireStub || require,
  });
  return mod.exports;
}

const helpers = load('lib/print-approval-signatures.ts');

test('approvalMarkFor returns a tick and APPROVED for approved actions', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.approvalMarkFor('approved'))), {
    text: 'APPROVED',
    color: '#166534',
    showTick: true,
  });
});

test('approvalMarkFor keeps existing rejected and revision wording and colours', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.approvalMarkFor('rejected'))), {
    text: 'Rejected',
    color: '#b91c1c',
    showTick: false,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.approvalMarkFor('revision_requested'))), {
    text: 'Revision Requested',
    color: '#b45309',
    showTick: false,
  });
});

test('ApprovalStatusMark renders tick svg only for approved', () => {
  const component = load('components/print/ApprovalStatusMark.tsx', (id) => {
    if (id === '@/lib/print-approval-signatures') return helpers;
    if (id === 'react/jsx-runtime') return require('react/jsx-runtime');
    return require(id);
  });
  const Mark = component.default;
  const approved = renderToStaticMarkup(React.createElement(Mark, { action: 'approved' }));
  assert.match(approved, /APPROVED/);
  assert.match(approved, /<svg/);
  const rejected = renderToStaticMarkup(React.createElement(Mark, { action: 'rejected' }));
  assert.match(rejected, /Rejected/);
  assert.doesNotMatch(rejected, /<svg/);
  const revision = renderToStaticMarkup(React.createElement(Mark, { action: 'revision_requested' }));
  assert.match(revision, /Revision Requested/);
  assert.doesNotMatch(revision, /<svg/);
});

test('print pages no longer hide the approved status and use ApprovalStatusMark', () => {
  const pages = [
    'app/pr1/[id]/print/page.tsx',
    'app/pr2/[id]/print/page.tsx',
    'app/planning/pr2/[id]/print/page.tsx',
    'app/po/[id]/print/page.tsx',
  ];
  for (const page of pages) {
    const src = fs.readFileSync(path.join(root, page), 'utf8');
    assert.doesNotMatch(src, /action\.action !== 'approved'/, `${page} still gates on approved`);
    assert.doesNotMatch(src, /step4Action\.action !== 'approved'/, `${page} still gates step 4 on approved`);
    assert.match(src, /ApprovalStatusMark/, `${page} does not use ApprovalStatusMark`);
  }
  const po = fs.readFileSync(path.join(root, 'app/po/[id]/print/page.tsx'), 'utf8');
  assert.equal((po.match(/<ApprovalStatusMark/g) || []).length, 2, 'PO page should use the mark in both cells');
});
