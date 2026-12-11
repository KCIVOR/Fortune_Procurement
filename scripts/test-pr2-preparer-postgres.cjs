// Fixed loopback disposable database; never loads .env or connects to Supabase.
const {execFileSync,spawn}=require('node:child_process');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const assert=require('node:assert/strict');
const psql=resolve(__dirname,'../../../scratch/warehouse-item-code-db/runtime/pgsql/bin/psql.exe');
const db=`pr2_preparer_test_${Date.now()}`;
const args=['-X','-h','127.0.0.1','-p','5432','-U','wic_test_owner','-v','ON_ERROR_STOP=1'];
const sql=(q,d=db)=>execFileSync(psql,[...args,'-d',d,'-At','-c',q],{encoding:'utf8',windowsHide:true,timeout:20000,stdio:['ignore','pipe','pipe']}).trim();
const migration=readFileSync(resolve('supabase/migrations/20261210145318_pr2_preparer_name_guards.sql'),'utf8');
const actor=`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub',md5('warehouse'),false);`;
const header=n=>`INSERT INTO public.pr2_requests(id,pr1_id,prepared_by_id,generated_by,prepared_by_position_snapshot,prepared_by_name_snapshot) VALUES(md5('${n}')::uuid,md5('pr1')::uuid,md5('warehouse')::uuid,md5('warehouse')::uuid,'Warehouse Staff','Original');`;
function session(q,hold=false){
 const child=spawn(psql,[...args,'-d',db,...(hold?[]:['-c',q])],{windowsHide:true});let out='';
 child.stdout.on('data',v=>out+=v);child.stderr.on('data',v=>out+=v);
 const done=new Promise((yes,no)=>{const timer=setTimeout(()=>{child.kill();no(Error('session timed out'));},15000);child.on('error',no);child.on('close',code=>{clearTimeout(timer);yes({code,out});});});
 if(hold)child.stdin.write(`BEGIN; ${q} SELECT 'HELD';\n`);
 return{done,ready:()=>out.includes('HELD'),release:()=>child.stdin.end('COMMIT;\n')};
}
(async()=>{
 sql(`CREATE DATABASE ${db}`,'postgres');
 try{
 sql(`CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 CREATE TABLE roles(id uuid PRIMARY KEY,name text);CREATE TABLE positions(id uuid PRIMARY KEY,title text);CREATE TABLE profiles(id uuid PRIMARY KEY,role_id uuid,position_id uuid);
 INSERT INTO roles VALUES(md5('warehouse-role')::uuid,'warehouse'),(md5('employee-role')::uuid,'employee');INSERT INTO positions VALUES(md5('warehouse-position')::uuid,'Warehouse Staff');INSERT INTO profiles VALUES(md5('warehouse')::uuid,md5('warehouse-role')::uuid,md5('warehouse-position')::uuid);
 CREATE TABLE pr2_requests(id uuid PRIMARY KEY,pr1_id uuid,status text DEFAULT 'draft',prepared_by_id uuid,generated_by uuid,prepared_by_name_snapshot text,prepared_by_position_snapshot text,prepared_at timestamptz,remarks text);
 CREATE TABLE pr2_requests_archive(LIKE pr2_requests INCLUDING ALL);
 CREATE TABLE audit_logs(document_id uuid,document_type text,action text);
 CREATE TABLE approval_instances(id uuid DEFAULT gen_random_uuid(),document_id uuid,document_type text,started_by uuid);
 GRANT USAGE ON SCHEMA auth,public TO authenticated; GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
 GRANT SELECT,INSERT,UPDATE ON pr2_requests,pr2_requests_archive,approval_instances TO authenticated;
 ALTER TABLE pr2_requests ENABLE ROW LEVEL SECURITY; CREATE POLICY test_headers ON pr2_requests TO authenticated USING(true) WITH CHECK(true);
 ALTER TABLE pr2_requests_archive ENABLE ROW LEVEL SECURITY; CREATE POLICY test_archive ON pr2_requests_archive TO authenticated USING(true) WITH CHECK(true);
 ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
 ALTER TABLE approval_instances ENABLE ROW LEVEL SECURITY; CREATE POLICY test_instances ON approval_instances TO authenticated USING(true) WITH CHECK(true);
 INSERT INTO pr2_requests(id,pr1_id,prepared_by_position_snapshot) VALUES(md5('legacy')::uuid,md5('pr1')::uuid,'Warehouse Staff');`);
 if(!process.argv.includes('--baseline')){
  sql(migration);
  sql(readFileSync(resolve('supabase/migrations/20261210150318_pr2_preparer_origin_identity.sql'),'utf8'));
 }
 sql(readFileSync(resolve('scripts/sql/pr2-preparer-guards.test.sql'),'utf8'));
 console.log('PASS authenticated required, trim, pre-submit edit, returned draft lock, archive, origin bypass, role change, history, legacy and Planning assertions');
 for(const nameFirst of [false,true]){
  const n=nameFirst?'name-first':'submission-first';sql(`${actor}${header(n)}`);
  const update=`${actor} UPDATE pr2_requests SET prepared_by_name_snapshot='Changed' WHERE id=md5('${n}')::uuid;`;
  const submit=`${actor} INSERT INTO approval_instances(document_id,document_type,started_by) VALUES(md5('${n}')::uuid,'PR2',auth.uid());`;
  const first=session(nameFirst?update:submit,true);const deadline=Date.now()+7000;
  while(!first.ready()){assert.ok(Date.now()<deadline,'first session did not become ready');await new Promise(r=>setTimeout(r,25));}
  const second=session(nameFirst?submit:update);await new Promise(r=>setTimeout(r,150));
  assert.equal(sql(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname='${db}' AND wait_event_type='Lock')`),'t','expected an actual lock wait');
  first.release();assert.equal((await first.done).code,0);const result=await second.done;
  assert.equal(result.code,nameFirst?0:1,result.out);
  assert.equal(sql(`SELECT prepared_by_name_snapshot FROM pr2_requests WHERE id=md5('${n}')::uuid`),nameFirst?'Changed':'Original');
 }
 console.log('PASS both concurrent first-submission/name-update orderings with observed lock waits');
 sql(readFileSync(resolve('scripts/sql/pr2-preparer-guards.rollback.sql'),'utf8'));
 sql(`UPDATE pr2_requests SET prepared_by_name_snapshot='After rollback' WHERE id=md5('submission-first')::uuid`);
 console.log('PASS feature-only reversal preserves data and removes guards');
 }finally{sql(`DROP DATABASE ${db} WITH (FORCE)`,'postgres');console.log('Disposable database removed');}
})().catch(e=>{console.error(e.stderr||e);process.exitCode=1;});
