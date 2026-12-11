const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');
const React=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const root=path.resolve(__dirname,'..');
function load(file,mocks={}) {
 const mod={exports:{}};
 const compiled=ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 vm.runInNewContext(compiled,{module:mod,exports:mod.exports,require(id){
  if(id in mocks)return mocks[id];
  if(id==='@/lib/pr2-preparer')return load('lib/pr2-preparer.ts');
  return require(id);
 }});return mod.exports;
}
const profile={id:'account-id',full_name:'Warehouse Account',position:'Warehouse Staff',role:'warehouse'};
function setup({existing=null,history=[],submissionError=false}={}) {
 const writes=[];const submits=[];const selects=[];
 const db={from(table){let op='select',payload,columns='';const predicates={};const q={
  select(value){columns=value;return q;},eq(key,value){predicates[key]=value;return q;},limit(){return q;},in(){return q;},order(){return q;},
  insert(value){op='insert';payload=value;return q;},update(value){op='update';payload=value;return q;},
  maybeSingle(){return result();},single(){return result();},then(a,b){return result().then(a,b);},
 };async function result(){
  if(op!=='select'){writes.push({table,op,payload});return{data:table==='pr2_requests'?{id:existing?.id||'new-pr2'}:[{id:'changed'}],error:null};}
  selects.push({table,columns});
  let data=null;
  if(table==='pr2_requests')data=predicates.pr1_id?existing:null;
  if(table==='approval_instances')data=history;
  if(table==='pr1_requests')data={id:'pr1',request_type:'goods',status:'approved_for_warehouse',pr1_number:'PR1-TEST',priority:'normal'};
  if(table==='warehouse_validations')data={id:'validation',pr1_id:'pr1'};
  if(table==='warehouse_validation_items')data=[{pr1_item_id:'item',procurement_qty:2,quantity_requested:2,validated_soh:0}];
  if(table==='pr1_items')data=[{id:'item',item_order:1,description:'Test',quantity_requested:2}];
  return{data,error:null};
 }return q;}};
 const api=load('lib/pr2-warehouse.ts',{'@/lib/supabase':{supabase:db},'@/lib/pr2-approvals':{async submitPR2ForApproval(id){submits.push(id);if(submissionError)throw Error('submit unavailable');}},'@/lib/warehouse-pr2-remarks':{applyWarehouseSohToPr2Item:()=>({qty_on_hand:0})}});
 return{...api,writes,submits,selects};
}
test('required trimmed name validation',()=>{const api=load('lib/pr2-preparer.ts');assert.throws(()=>api.normalizePreparerName('   '),/required/);assert.equal(api.normalizePreparerName('  Actual Preparer  '),'Actual Preparer');});
test('blank preparer fails before any creation writes or submission',async()=>{const api=setup();await assert.rejects(api.createPR2FromWarehouseValidation('pr1','validation',profile,'PR2-TEST','   '),/required/);assert.equal(api.writes.length,0);assert.equal(api.submits.length,0);});
test('custom preparer is saved while actor IDs and account identity remain real',async()=>{const api=setup();await api.createPR2FromWarehouseValidation('pr1','validation',profile,'PR2-TEST','  Actual Preparer  ');const header=api.writes.find(w=>w.table==='pr2_requests').payload;assert.equal(header.prepared_by_name_snapshot,'Actual Preparer');assert.equal(header.prepared_by_id,profile.id);assert.equal(header.generated_by,profile.id);assert.equal(profile.full_name,'Warehouse Account');const audit=api.writes.find(w=>w.table==='audit_logs').payload;assert.equal(audit.actor_id,profile.id);assert.equal(audit.payload.declared_preparer_name,'Actual Preparer');assert.equal(audit.payload.authenticated_account_id,profile.id);assert.equal(audit.payload.authenticated_account_name,profile.full_name);});
test('account default is preserved when supplied unchanged',async()=>{const api=setup();await api.createPR2FromWarehouseValidation('pr1','validation',profile,'PR2-TEST',profile.full_name);assert.equal(api.writes.find(w=>w.table==='pr2_requests').payload.prepared_by_name_snapshot,profile.full_name);});
test('retry before first submission can save the corrected name',async()=>{const api=setup({existing:{id:'retry',status:'draft'}});assert.equal(await api.createPR2FromWarehouseValidation('pr1','validation',profile,'PR2-TEST','Corrected'),'retry');assert.equal(api.writes.find(w=>w.table==='pr2_requests').payload.prepared_by_name_snapshot,'Corrected');assert.deepEqual(api.submits,['retry']);});
test('historical submitted draft retry preserves name and does not create a duplicate instance',async()=>{const api=setup({existing:{id:'retry',status:'draft'},history:[{id:'prior'}]});await api.createPR2FromWarehouseValidation('pr1','validation',profile,'PR2-TEST','Replacement');assert.equal(api.writes.length,0);assert.equal(api.submits.length,0);});
test('already submitted retry is read-only and returns the original ID',async()=>{const api=setup({existing:{id:'retry',status:'pending_approval'}});assert.equal(await api.createPR2FromWarehouseValidation('pr1','validation',profile,'PR2-TEST','Replacement'),'retry');assert.equal(api.writes.length,0);assert.equal(api.submits.length,0);});
test('failed submission keeps custom draft snapshot instead of reverting to account name',async()=>{const api=setup({submissionError:true});await assert.rejects(api.createPR2FromWarehouseValidation('pr1','validation',profile,'PR2-TEST','Actual Preparer'),/submit unavailable/);assert.equal(api.writes.find(w=>w.table==='pr2_requests').payload.prepared_by_name_snapshot,'Actual Preparer');});
test('preparer print safely escapes name and never displays an approval tick',()=>{const Component=load('components/print/PR2PreparerSignature.tsx').default;const html=renderToStaticMarkup(React.createElement(Component,{pr2:{prepared_by_name_snapshot:'<script>Actual</script>',prepared_by_position_snapshot:'Warehouse Staff',prepared_at:'2026-12-10T01:00:00Z'}}));assert.match(html,/Prepared By/);assert.match(html,/&lt;script&gt;Actual&lt;\/script&gt;/);assert.doesNotMatch(html,/<script>|APPROVED|✓/);});

test('warehouse validation rejects blank preparer before writing notes, items or decision',async()=>{
 let writes=0;
 const db={from(table){const q={select(){return q;},eq(){return q;},in(){return q;},update(){writes++;return q;},then(a,b){return Promise.resolve({data:table==='pr1_items'?[{id:'item',quantity_requested:2}]:{request_type:'goods'},error:null}).then(a,b);},maybeSingle(){return q;}};return q;}};
 const api=load('lib/warehouse.ts',{'@/lib/supabase':{supabase:db},'@/lib/auth-session':{},'@/lib/notifications':{},'@/lib/pr2-warehouse':{}});
 await assert.rejects(api.submitValidationDecision('validation','pr1',{notes:'test',items:[{id:'line',pr1_item_id:'item',validated_soh:0,quantity_requested:2,quantity_override_reason:''}]},profile,{pr2Number:'PR2-TEST',preparedByName:'   '}),/Prepared by name is required/);
 assert.equal(writes,0);
});

test('only warehouse-linked snapshots select the preparer print cell; native Planning stays requested by',()=>{
 const {hasWarehousePreparer}=load('lib/pr2-preparer.ts');
 assert.equal(hasWarehousePreparer({pr1_id:'pr1',prepared_by_id:'warehouse',prepared_by_name_snapshot:'Actual'}),true);
 assert.equal(hasWarehousePreparer({pr1_id:null,prepared_by_id:'planning',prepared_by_name_snapshot:'Planning User'}),false);
});

test('actual Services print template preserves native Planning requester and renders warehouse preparer separately',()=>{
 const sample={id:'print',pr2_number:'PR2-TEST',request_type:'services',status:'draft',items:[],created_at:'2026-12-10',date_required:'2026-12-31',requisitioner_name_snapshot:'Native Planning Requester',prepared_by_id:'account',prepared_by_name_snapshot:'Declared Warehouse Preparer',prepared_by_position_snapshot:'Warehouse Staff',prepared_at:'2026-12-10'};
 function render(pr1_id){let hook=0;const api=load('app/planning/pr2/[id]/print/page.tsx',{
  react:{...React,useEffect(){},useState(){return[[{...sample,pr1_id},null,false][hook++],()=>{}];}},
  'next/navigation':{useParams:()=>({id:'print'})},'@/lib/pr2':{},'@/lib/pr2-approvals':{},
  '@/lib/print-approval-signatures':{},'@/components/print/ApprovalStatusMark':{__esModule:true,default:()=>null},
  '@/components/print/PR2PreparerSignature':{__esModule:true,default:load('components/print/PR2PreparerSignature.tsx').default},
  '@/types/pr2':{PR2_STATUS_LABELS:{draft:'Draft'}},
  // Item 6 print gate: this test covers an already print-approved PR2.
  '@/hooks/use-print-eligibility':{usePrintEligibility:()=>({status:'allowed',retry(){}})},
  '@/components/print/PrintEligibilityNotice':{__esModule:true,default:()=>null},
 });return renderToStaticMarkup(React.createElement(api.default));}
 const native=render(null);assert.match(native,/Requested By:/);assert.doesNotMatch(native,/Declared Warehouse Preparer/);
 const warehouse=render('pr1');assert.match(warehouse,/Prepared By:/);assert.match(warehouse,/Declared Warehouse Preparer/);assert.doesNotMatch(warehouse,/Requested By:/);
});
