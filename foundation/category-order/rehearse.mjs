import assert from 'node:assert/strict';
import {copyFileSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import http from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {chromium, expect} from '@playwright/test';
import {localD1} from '../tests/d1-local-adapter.mjs';

const [baseline, candidate, snapshot] = process.argv.slice(2).map(path => resolve(path));
const productionHost = 'jschris-wantlist.andrewchris14.workers.dev';
const temporary = mkdtempSync(join(tmpdir(), 'jason-list-terminology-'));
const file = join(temporary, 'collection.sqlite');
copyFileSync(snapshot, file);
const db = localD1(file, false);
db.sqlite.exec("INSERT OR IGNORE INTO auth_control VALUES(1,1)");
Object.defineProperty(crypto.subtle, 'timingSafeEqual', {
  value: (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b)),
});
const PIN = '4826';
const env = {
  DB: db, STAGING_ONLY: 'true', STAGING_EDITOR: 'true', ISOLATED_TEST_STORAGE: 'false',
  PRODUCTION_SITE: 'jschris-wantlist', OWNER_PIN: PIN, OWNER_PIN_VERSION: 'isolated-terminology-rehearsal',
};
const load = async (root, entry) => (await import(pathToFileURL(resolve(root, entry)))).default;
const old = await load(baseline, 'production-entry.mjs');
const next = await load(join(candidate, 'production'), 'production-entry.mjs');
const stage = await load(join(candidate, 'staging'), 'staging-read-only.mjs');

const localOrigin = 'https://' + productionHost;
const direct = (worker, path, payload, cookie, origin = localOrigin) => worker.fetch(
  new Request(localOrigin + path, {
    method: payload === undefined ? 'GET' : 'POST',
    headers: {'Content-Type': 'application/json', Origin: origin, 'CF-Connecting-IP': '192.0.2.4',
      ...(cookie ? {Cookie: cookie} : {})},
    body: payload === undefined ? undefined : JSON.stringify(payload),
  }), env,
);
const server = http.createServer(async (request, response) => {
  try {
    const parts = [];
    for await (const part of request) parts.push(part);
    const headers = new Headers(request.headers);
    const host = 'http://' + request.headers.host;
    if (headers.get('Origin') === host) headers.set('Origin', localOrigin);
    headers.set('CF-Connecting-IP', '192.0.2.8');
    const app = request.headers['x-local-staging'] ? stage : next;
    const result = await app.fetch(new Request(localOrigin + request.url, {
      method:request.method, headers,
      body:request.method === 'POST' ? Buffer.concat(parts) : undefined,
    }), env);
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(Buffer.from(await result.arrayBuffer()));
  } catch (error) {
    console.error(error.message);
    response.writeHead(500).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = 'http://127.0.0.1:' + server.address().port;
let browser;

try {
  const readCategories=async worker=>(await (await direct(worker,'/public/categories')).json()).categories;
  const initial=await readCategories(old);
  db.sqlite.exec(readFileSync(new URL('./migration.sql',import.meta.url),'utf8'));
  const initialNext=await readCategories(next);
  assert.deepEqual(initialNext.map(({order_revision,...row})=>row),initial);
  assert.deepEqual(await readCategories(old),initial);
  assert.equal(initial[0].name,'OBC Wantlist');

  const signed=await direct(next,'/login',{credential:PIN,remembered:false});
  assert.equal(signed.status,200);
  const cookie=signed.headers.get('set-cookie').split(';')[0];
  const send=(body,app=next,auth=cookie)=>direct(app,'/owner/category',{request_id:crypto.randomUUID(),...body},auth);
  const moves={op:'reorder',id:initial[0].id,direction:'down',order_revision:1};
  assert.equal((await send(moves,next,'')).status,401);
  assert.equal((await send(moves,stage)).status,403);
  assert.equal((await send({...moves,direction:'up'})).status,409);
  assert.equal((await send({op:'rename',id:initial[0].id,name:'Changed',revision:initial[0].revision})).status,409);
  assert.equal((await send({op:'remove',id:initial[0].id,revision:initial[0].revision})).status,409);
  const request_id=crypto.randomUUID();
  const raced=await Promise.all([send({...moves,request_id}),send({...moves,id:initial[1].id})]);
  assert.deepEqual(raced.map(r=>r.status).sort(),[200,409]);
  const recent=async ()=>(await (await direct(next,'/owner/recent',undefined,cookie)).json()).changes;
  const event=(await recent()).find(row=>row.action==='category_reorder');
  assert.ok(event.undoable);
  assert.equal((await send({op:'undo_reorder',history_id:event.id,order_revision:event.order_revision})).status,200);
  assert.deepEqual((await readCategories(next)).map(row=>row.id),initial.map(row=>row.id));
  const current=(await readCategories(next))[0].order_revision;
  const create=await send({op:'create',name:'Disposable Test Category'},old);
  assert.equal(create.status,200);
  const custom=(await readCategories(next)).at(-1);
  assert.equal(custom.name,'Disposable Test Category');
  assert.equal((await send({op:'reorder',id:custom.id,direction:'up',order_revision:current})).status,200);
  const beforeRename=(await readCategories(next)).map(row=>row.id);
  assert.equal((await send({op:'rename',id:custom.id,name:'Renamed Disposable',revision:custom.revision})).status,200);
  assert.deepEqual((await readCategories(next)).map(row=>row.id),beforeRename);
  assert.equal((await send({op:'remove',id:custom.id,revision:custom.revision+1})).status,200);
  assert.deepEqual((await readCategories(next)).map(row=>row.id),initial.map(row=>row.id));
  assert.equal((await recent()).find(row=>row.action==='category_reorder').undoable,false);

  browser = await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
  for(const viewport of [{width:1280,height:920},{width:390,height:844}]){
    const page=await browser.newPage({viewport});
    const publicCategory=page.getByRole('combobox',{name:'Category',exact:true});
    const dialog=page.getByRole('dialog');
    await page.goto(url);
    await expect(publicCategory).toHaveValue('OBC Wantlist');
    await page.getByRole('button',{name:'Owner Login',exact:true}).click();
    await dialog.locator('input').first().fill(PIN);
    await dialog.getByRole('button',{name:'Sign in',exact:true}).click();
    await page.getByRole('button',{name:'Manage categories',exact:true}).click();
    const first=dialog.getByRole('group',{name:'OBC Wantlist',exact:true});
    const second=dialog.getByRole('group',{name:'UV Wantlist',exact:true});
    await expect(first.getByRole('heading')).toContainText('Default category');
    assert.equal(await first.getByText('Default category').evaluate(node=>getComputedStyle(node).display),'inline');
    await expect(first.getByRole('button',{name:'Move up'})).toBeDisabled();
    await expect(dialog.getByRole('group',{name:'Other Stuff',exact:true}).getByRole('button',{name:'Move down'})).toBeDisabled();
    assert.equal(await first.getByRole('button',{name:'Rename category'}).count(),0);
    await second.getByRole('button',{name:'Move up'}).click();
    await expect(second.getByRole('heading')).toContainText('Default category');
    await dialog.getByRole('button',{name:'Close',exact:true}).click();
    await expect(publicCategory).toHaveValue('UV Wantlist');
    await page.reload();
    await expect(publicCategory).toHaveValue('UV Wantlist');
    const visitor=await browser.newPage({viewport});
    await visitor.goto(url);
    await expect(visitor.getByRole('combobox',{name:'Category',exact:true})).toHaveValue('UV Wantlist');
    await visitor.goto(url+'/?category=historical-obc');
    await expect(visitor.getByRole('combobox',{name:'Category',exact:true})).toHaveValue('OBC Wantlist');
    await visitor.close();
    await page.getByRole('button',{name:'Add a new set',exact:true}).click();
    await expect(dialog.getByRole('combobox',{name:'Category',exact:true}).locator('option').first()).toHaveText('UV Wantlist');
    await dialog.getByRole('button',{name:'Close',exact:true}).click();
    await page.getByRole('button',{name:'Recent Changes',exact:true}).click();
    await dialog.locator('li').filter({hasText:'Changed category order'}).getByRole('button',{name:'Undo',exact:true}).click();
    await expect(dialog.getByText('Restored category order').first()).toBeVisible();
    await dialog.getByRole('button',{name:'Close',exact:true}).click();
    await expect(publicCategory).toHaveValue('OBC Wantlist');
    await page.setExtraHTTPHeaders({'x-local-staging':'true'});
    await page.reload();
    await page.getByRole('button',{name:'Manage categories',exact:true}).click();
    for (const move of await dialog.getByRole('button',{name:/Move (up|down)/}).all()) await expect(move).toBeDisabled();
    await page.close();
  }
  console.log('Category migration, legacy Worker compatibility, auth, atomic race, rename/remove, history/Undo, desktop/mobile and read-only staging passed');
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  db.close();
  rmSync(temporary,{recursive:true,force:true});
}
