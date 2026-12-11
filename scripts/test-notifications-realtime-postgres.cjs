// Disposable loopback database; no application environment or remote DB credentials.
const {execFileSync}=require('node:child_process');
const {readFileSync,readdirSync}=require('node:fs');
const {resolve}=require('node:path');
const assert=require('node:assert/strict');
const psql=resolve(__dirname,'../../../scratch/warehouse-item-code-db/runtime/pgsql/bin/psql.exe');
const db=`notification_test_${Date.now()}`;
const args=['-X','-h','127.0.0.1','-p','5432','-U','wic_test_owner','-v','ON_ERROR_STOP=1'];
const sql=(q,d=db)=>execFileSync(psql,[...args,'-d',d,'-At','-c',q],{encoding:'utf8',windowsHide:true,timeout:15000,stdio:['ignore','pipe','pipe']}).trim();
const file=readdirSync(resolve('supabase/migrations')).filter(n=>n.endsWith('_notifications_realtime_membership.sql'));assert.equal(file.length,1);
const migration=readFileSync(resolve('supabase/migrations',file[0]),'utf8');
sql(`CREATE DATABASE ${db}`,'postgres');
try{
 sql(`CREATE TABLE public.notifications(id uuid,user_id uuid);CREATE TABLE public.keep_table(id uuid);`);
 assert.throws(()=>sql(migration),/Expected supabase_realtime publication is missing/);
 console.log('PASS missing publication fails without replacing configuration');
 sql('CREATE PUBLICATION supabase_realtime FOR TABLE public.keep_table;');sql(migration);sql(migration);
 assert.equal(sql("SELECT string_agg(tablename,',' ORDER BY tablename) FROM pg_publication_tables WHERE pubname='supabase_realtime'"),'keep_table,notifications');
 assert.equal(sql("SELECT puballtables FROM pg_publication WHERE pubname='supabase_realtime'"),'f');
 console.log('PASS membership addition is idempotent and preserves other tables/publication scope');
 sql(readFileSync(resolve('scripts/sql/notifications-realtime-membership.rollback.sql'),'utf8'));
 assert.equal(sql("SELECT string_agg(tablename,',') FROM pg_publication_tables WHERE pubname='supabase_realtime'"),'keep_table');
 console.log('PASS focused reversal keeps the original publication member');
 sql(`CREATE SCHEMA auth;CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT current_setting('request.jwt.claim.sub')::uuid$$;
 ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
 CREATE POLICY recipient_only ON notifications FOR SELECT TO authenticated USING(auth.uid()=user_id);
 GRANT USAGE ON SCHEMA public,auth TO authenticated;GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;GRANT SELECT ON notifications TO authenticated;
 INSERT INTO notifications VALUES(md5('a')::uuid,md5('user-a')::uuid),(md5('b')::uuid,md5('user-b')::uuid);`);
 assert.equal(sql("SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub',md5('user-a'),false);SELECT count(*) FROM notifications;").split(/\r?\n/).pop(),'1');
 console.log('PASS authenticated SELECT remains recipient-isolated');
 sql('DROP PUBLICATION supabase_realtime; CREATE PUBLICATION supabase_realtime FOR ALL TABLES;');sql(migration);
 assert.equal(sql("SELECT puballtables FROM pg_publication WHERE pubname='supabase_realtime'"),'t');
 console.log('PASS all-tables publication is left unchanged');
}finally{sql(`DROP DATABASE ${db} WITH (FORCE)`,'postgres');console.log('Disposable database removed');}
