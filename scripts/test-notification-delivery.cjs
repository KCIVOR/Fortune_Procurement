const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');
function load(file,mocks={}){
 const mod={exports:{}};const code=ts.transpileModule(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
 vm.runInNewContext(code,{exports:mod.exports,module:mod,URL,require(id){if(id in mocks)return mocks[id];return require(id);}});return mod.exports;
}
const api=()=>load('lib/notification-delivery.ts');
const row=(id,extra={})=>({id,user_id:'user-a',created_at:'2026-12-10T01:00:00.000000+00:00',title:'Test',body:'Body',read:false,...extra});
function setup(){const emitted=[];const delivery=api().createNotificationDelivery('user-a',n=>emitted.push(n.id));return{delivery,emitted};}
test('historical baseline is silent; INSERT followed by poll/reconnect delivers only once',async()=>{
 const {delivery,emitted}=setup();delivery.initialize([row('old')]);delivery.receive('INSERT',row('new'));
 await delivery.catchUp(async()=>[row('new'),row('old')]);await delivery.catchUp(async()=>[row('new'),row('old')]);
 assert.deepEqual(emitted,['new']);
});
test('UPDATE/read-state changes are not arrivals',()=>{const {delivery,emitted}=setup();delivery.initialize([row('old')]);delivery.receive('UPDATE',row('old',{read:true}));assert.deepEqual(emitted,[]);});
test('recipient isolation and disposal suppress old user events and pending asynchronous scans',async()=>{
 const {delivery,emitted}=setup();delivery.initialize([]);delivery.receive('INSERT',row('other',{user_id:'user-b'}));
 let finish;const pending=delivery.catchUp(()=>new Promise(resolve=>finish=resolve));delivery.dispose();finish([row('late')]);await pending;delivery.receive('INSERT',row('later'));assert.deepEqual(emitted,[]);
 const second=api().createNotificationDelivery('user-b',n=>emitted.push(n.id));second.initialize([]);second.receive('INSERT',row('a'));second.receive('INSERT',row('b',{user_id:'user-b'}));assert.deepEqual(emitted,['b']);
});
test('an INSERT buffered during initialization is delivered even when included in the baseline snapshot',()=>{
 const {delivery,emitted}=setup();delivery.receive('INSERT',row('racing'));delivery.initialize([row('old'),row('racing')]);delivery.receive('INSERT',row('racing'));assert.deepEqual(emitted,['racing']);
});
test('empty history and tied timestamps with lower new IDs are delivered without replaying old ties',async()=>{
 const {delivery,emitted}=setup();delivery.initialize([row('z-old'),row('y-old')]);await delivery.catchUp(async()=>[row('a-new'),row('y-old'),row('z-old')]);assert.deepEqual(emitted,['a-new']);
 const empty=setup();empty.delivery.initialize([]);await empty.delivery.catchUp(async since=>{assert.equal(since,null);return[row('first')];});assert.deepEqual(empty.emitted,['first']);
});
test('catch-up drains every page and advances the timestamp only after success',async()=>{
 const {delivery,emitted}=setup();delivery.initialize([row('old')]);let calls=0;
 await delivery.catchUp(async(since,after)=>{calls++;assert.equal(since,row('old').created_at);return calls===1?Array.from({length:100},(_,i)=>row(String(i).padStart(3,'0'))):after?[row('last',{created_at:'2026-12-10T02:00:00+00:00'})]:[];});
 assert.equal(calls,2);assert.equal(emitted.length,101);assert.equal(delivery.watermark,'2026-12-10T02:00:00+00:00');
});
test('failed later page does not advance the cursor or partially mark undelivered rows seen',async()=>{
 const {delivery,emitted}=setup();delivery.initialize([row('old')]);let calls=0;
 await assert.rejects(delivery.catchUp(async()=>{if(++calls===2)throw Error('offline');return Array.from({length:100},(_,i)=>row(`new-${i}`));}),/offline/);
 assert.equal(delivery.watermark,row('old').created_at);assert.deepEqual(emitted,[]);
 await delivery.catchUp(async()=>[row('new-0')]);assert.deepEqual(emitted,['new-0']);
});
test('overlapping catch-up requests share one scan',async()=>{
 const {delivery,emitted}=setup();delivery.initialize([]);let finish,calls=0;const read=()=>{calls++;return new Promise(resolve=>finish=resolve);};
 const first=delivery.catchUp(read),second=delivery.catchUp(read);finish([row('one')]);await Promise.all([first,second]);assert.equal(calls,1);assert.deepEqual(emitted,['one']);
});
test('popup actions accept local application paths and reject external or malformed destinations',()=>{
 const {safeNotificationPath}=api();assert.equal(safeNotificationPath('/approvals/pr1?status=pending#top'),'/approvals/pr1?status=pending#top');
 for(const value of [null,'','https://evil.test','//evil.test','/\\evil.test','javascript:alert(1)','/\nevil',' /dashboard','/%2fevil.test','/a/..//evil.test'])assert.equal(safeNotificationPath(value),null,value);
});

test('authenticated catch-up reader includes timestamp ties, orders deterministically and keyset-pages',async()=>{
 const calls=[];const q={select(v){calls.push(['select',v]);return q;},eq(k,v){calls.push(['eq',k,v]);return q;},gte(k,v){calls.push(['gte',k,v]);return q;},or(v){calls.push(['or',v]);return q;},order(k,v){calls.push(['order',k,v]);return q;},limit(v){calls.push(['limit',v]);return q;},then(a,b){return Promise.resolve({data:[],error:null}).then(a,b);}};
 const api=load('lib/notifications.ts',{'@/lib/supabase':{supabase:{from:()=>q}}});const cursor={created_at:'2026-12-10T01:00:00+00:00',id:'00000000-0000-0000-0000-000000000001'};
 await api.fetchNotificationDeliveryPage('user-a',cursor.created_at,cursor);
 assert.ok(calls.some(c=>c[0]==='eq'&&c[1]==='user_id'&&c[2]==='user-a'));assert.ok(calls.some(c=>c[0]==='gte'&&c[1]==='created_at'));
 assert.deepEqual(calls.filter(c=>c[0]==='order').map(c=>c[1]),['created_at','id']);assert.ok(calls.some(c=>c[0]==='or'&&c[1].includes(`id.gt.${cursor.id}`)));assert.ok(calls.some(c=>c[0]==='limit'&&c[1]===100));
});

test('baseline reads all existing timestamp ties beyond one page without marking them as arrivals',async()=>{
 const rows=Array.from({length:205},(_,i)=>row(String(i).padStart(5,'0')));let pages=0;
 const db={from(){let newest=false,after=null;const q={select(){return q;},eq(key){if(key==='created_at')pages++;return q;},order(){return q;},limit(size){newest=size===1;return q;},gt(key,value){after=value;return q;},then(a,b){const data=newest?[rows[204]]:rows.filter(r=>after===null||r.id>after).slice(0,100);return Promise.resolve({data,error:null}).then(a,b);}};return q;}};
 const reader=load('lib/notifications.ts',{'@/lib/supabase':{supabase:db}});const baseline=await reader.fetchNotificationDeliveryBaseline('user-a');assert.equal(baseline.length,205);assert.equal(pages,3);
 const {delivery,emitted}=setup();delivery.initialize(baseline);await delivery.catchUp(async()=>[]);assert.deepEqual(emitted,[]);
});
