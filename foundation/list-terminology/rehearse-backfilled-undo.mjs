import assert from 'node:assert/strict';
import {copyFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {timingSafeEqual} from 'node:crypto';
import {localD1} from '../tests/d1-local-adapter.mjs';
const [baseline, release, database] = process.argv.slice(2).map(path => resolve(path));
const load = async directory => (await import(pathToFileURL(join(directory, 'production-entry.mjs')))).default;
const old = await load(baseline);
const candidate = await load(release);

const scratch=mkdtempSync(join(tmpdir(),'jason-final-'));
const dbPath=join(scratch,'collection.sqlite');
copyFileSync(database,dbPath);
const DB=localD1(dbPath,false);
DB.sqlite.exec("INSERT OR IGNORE INTO auth_control VALUES(1,1)");
Object.defineProperty(crypto.subtle,'timingSafeEqual',{value:(a,b)=>timingSafeEqual(Buffer.from(a),Buffer.from(b))});
const env={DB,PRODUCTION_SITE:'jschris-wantlist',OWNER_PIN:'4826',OWNER_PIN_VERSION:'disposable-local-final'};
const origin='https://jschris-wantlist.andrewchris14.workers.dev';
let cookie;
async function call(worker,path,input,status=200){
 const headers={'Content-Type':'application/json',Origin:origin,'CF-Connecting-IP':'192.0.2.1',...(cookie?{Cookie:cookie}:{})};
 const r=await worker.fetch(new Request(origin+path,{headers,method:input?'POST':'GET',body:input?JSON.stringify(input):undefined}),env);
 assert.equal(r.status,status, path+' '+(r.status===status?'':await r.text()));
 return r;
}
const action=(worker,params)=>call(worker,'/action',{request_id:crypto.randomUUID(),...params}).then(r=>r.json());
const all=(query,...args)=>DB.sqlite.prepare(query).all(...args);
const read=(query,...args)=>DB.sqlite.prepare(query).get(...args);
const owner=(worker,id)=>call(worker,'/owner/record?id='+encodeURIComponent(id)).then(r=>r.json());
const publicRecord=(worker,id)=>call(worker,'/public/record?id='+encodeURIComponent(id)).then(r=>r.json());
const history=()=>call(candidate,'/owner/recent').then(r=>r.json());
const omit=(record,...keys)=>Object.fromEntries(Object.entries(record).filter(([k])=>!keys.includes(k)));

function snapshot(id){
 const row=read('SELECT * FROM records WHERE id=?',id);
 const publicRow=read('SELECT * FROM public_records WHERE record_id=?',id);
 const content=JSON.parse(row.content_json), projection=JSON.parse(publicRow.public_json);
 return {
   row:omit(row,'revision','updated_at','content_json'), content:omit(content,'non_card_items'),
   publicRow:omit(publicRow,'revision','updated_at','public_json'),
   projection:omit(projection,'revision','updated_at','non_card_items'),
   groups:all('SELECT * FROM record_groups WHERE record_id=? ORDER BY id',id),
   entries:all('SELECT i.* FROM items i JOIN record_groups g ON g.id=i.group_id WHERE g.record_id=? ORDER BY i.id',id),
 };
}
try {
 const auth=await call(old,'/login',{credential:'4826',remembered:false});
 cookie=auth.headers.get('set-cookie').split(';')[0];
 await call(old,'/session'); await call(old,'/public/page');
 for(const initial of [false,true]){
  const eligible=all(`SELECT r.id,count(DISTINCT g.id) AS groups,count(i.id) AS entries FROM records r
   JOIN record_groups g ON g.record_id=r.id JOIN items i ON i.group_id=g.id
   WHERE r.deleted_at IS NULL AND r.list_type IN ('want_list','have_list')
   AND json_type(r.content_json,'$.non_card_items')=? GROUP BY r.id
   ORDER BY groups DESC,entries DESC,r.id LIMIT 1`,initial?'true':'false')[0];
  const {id,groups,entries}=eligible;
  const pre=snapshot(id);
  const first=await owner(candidate,id);
  assert.equal(first.content.non_card_items,initial);
  assert.equal((await publicRecord(old,id)).non_card_items,initial);
  const saved=await action(candidate,{op:'edit_session',record_id:id,revision:first.revision,metadata:{non_card_items:!initial}});
  assert.deepEqual(snapshot(id),pre);
  assert.equal((await owner(candidate,id)).content.non_card_items,!initial);
  assert.equal((await publicRecord(candidate,id)).non_card_items,!initial);
  const event=(await history()).changes.find(x=>x.record_id===id&&x.revision===saved.revision&&x.action==='edit_session');
  assert.ok(event?.undoable);
  assert.equal(event.before.metadata.non_card_items,initial);
  assert.equal(event.after.metadata.non_card_items,!initial);
  const undone=await action(candidate,{op:'undo',record_id:id,revision:saved.revision,history_id:event.id});
  assert.equal(undone.revision,saved.revision+1);
  assert.equal((await owner(candidate,id)).content.non_card_items,initial);
  assert.equal((await publicRecord(candidate,id)).non_card_items,initial);
  assert.deepEqual(snapshot(id),pre);
  assert.equal((await history()).changes.find(x=>x.id===event.id).undoable,false);
  assert.ok((await history()).changes.some(x=>x.record_id===id&&x.action==='undo_session'));
  const owned=await owner(old,id);
  const updated=await action(old,{op:'edit_session',record_id:id,revision:owned.revision,metadata:{notes:['Disposable old-Worker compatibility check']}});
  assert.equal((await publicRecord(old,id)).non_card_items,initial);
  assert.deepEqual(snapshot(id).entries,pre.entries);
  assert.deepEqual(snapshot(id).groups,pre.groups);
  const oldEvent=(await call(old,'/owner/recent').then(r=>r.json())).changes.find(x=>x.record_id===id&&x.action==='edit_session'&&x.revision===updated.revision);
  assert.ok(oldEvent.undoable);
  await action(old,{op:'undo',record_id:id,revision:updated.revision,history_id:oldEvent.id});
  assert.equal((await publicRecord(old,id)).non_card_items,initial);
  const afterLegacyUndo=snapshot(id);
  // The old Worker rebuilds its public projection after an ordinary note
  // edit. Check the stored collection data and the explicit flag separately.
  assert.deepEqual(omit(afterLegacyUndo,'projection'),omit(pre,'projection'));
  console.log(`${initial?'Items → Cards → Items':'Cards → Items → Cards'}: ${groups} groups and ${entries} stored entries unchanged; old Worker edit/Undo passed`);
 }
} finally { DB.close(); rmSync(scratch,{recursive:true,force:true}); }
