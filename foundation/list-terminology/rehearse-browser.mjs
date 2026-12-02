import assert from 'node:assert/strict';
import {copyFileSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import http from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {chromium, expect} from '@playwright/test';
import {localD1} from '../tests/d1-local-adapter.mjs';

const [baseline, candidate, migrated] = process.argv.slice(2).map(path => resolve(path));
const productionHost = 'jschris-wantlist.andrewchris14.workers.dev';
const temporary = mkdtempSync(join(tmpdir(), 'jason-list-terminology-'));
const file = join(temporary, 'collection.sqlite');
copyFileSync(migrated, file);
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
const record = (id) => db.sqlite.prepare('SELECT content_json,revision FROM records WHERE id=?').get(id);
const send = (worker, payload, cookie) => direct(worker, '/action', {request_id:crypto.randomUUID(), ...payload}, cookie);
const title = 'Disposable Terminology';
const getId = name => db.sqlite.prepare("SELECT id FROM records WHERE json_extract(content_json,'$.set_name')=?")
  .get(name).id;
const historyCount = () => db.sqlite.prepare('SELECT count(*) n FROM change_history').get().n;

const server = http.createServer(async (request, response) => {
  try {
    const parts = [];
    for await (const part of request) parts.push(part);
    const headers = new Headers(request.headers);
    const host = 'http://' + request.headers.host;
    if (headers.get('Origin') === host) headers.set('Origin', localOrigin);
    headers.set('CF-Connecting-IP', '192.0.2.8');
    const result = await next.fetch(new Request(localOrigin + request.url, {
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
  // Exercise the old production wrapper after migration using existing routes.
  assert.equal((await direct(old, '/')).status, 200);
  assert.equal((await direct(old, '/public/page')).status, 200);
  assert.equal((await direct(old, '/owner/recent')).status, 401);
  const signedIn = await direct(old, '/login', {credential:PIN, remembered:false});
  assert.equal(signedIn.status, 200);
  const cookie = signedIn.headers.get('set-cookie').split(';')[0];
  const itemsId = db.sqlite.prepare("SELECT id FROM records WHERE json_type(content_json,'$.non_card_items')='true' AND deleted_at IS NULL ORDER BY id").get().id;
  const oldDetail = await direct(old, '/owner/record?id=' + itemsId, undefined, cookie);
  assert.equal(oldDetail.status, 200);
  const oldNote = await send(old, {op:'edit_session', record_id:itemsId,
    revision:record(itemsId).revision, metadata:{notes:['Local compatibility check']}}, cookie);
  assert.equal(oldNote.status, 200);
  assert.equal(JSON.parse(record(itemsId).content_json).non_card_items, true);
  assert.equal((await (await direct(next, '/public/record?id=' + itemsId)).json()).non_card_items, true);

  const before = historyCount();
  const save = {op:'edit_session', record_id:itemsId, revision:record(itemsId).revision,
    metadata:{non_card_items:false}};
  assert.equal((await send(stage, save, cookie)).status, 403);
  assert.equal((await direct(stage, '/owner/category', {op:'create'}, cookie)).status, 403);
  assert.equal((await send(next, save)).status, 401);
  assert.equal((await direct(next, '/action', {...save, request_id:crypto.randomUUID()},
    cookie, 'https://example.invalid')).status, 403);
  assert.equal(historyCount(), before);
  assert.equal((await send(next, {...save, metadata:{non_card_items:'false'}}, cookie)).status, 400);

  // Verify the server default even when a historical Items category is selected.
  const defaultCreate = await send(next, {op:'create', metadata:{set_name:title + ' default named',
    display_category:'Brewers Bobblehead Wantlist'}, wanted_names:['Jackie Robinson']}, cookie);
  assert.equal(defaultCreate.status, 200);
  const defaultId = (await defaultCreate.json()).record_id;
  assert.equal((await (await direct(next, '/public/record?id=' + defaultId)).json()).non_card_items, false);

  browser = await chromium.launch({headless:true, executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args:['--no-sandbox']});
  for (const [index, viewport] of [{width:1280,height:920},{width:390,height:844}].entries()) {
    const page = await browser.newPage({viewport});
    await page.goto(url);
    await page.getByRole('button', {name:'Owner Login', exact:true}).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('input').first().fill(PIN);
    await dialog.getByRole('button', {name:'Sign in', exact:true}).click();
    await page.getByRole('button', {name:'Add a new set', exact:true}).click();
    await expect(dialog).toBeVisible();
    const box = dialog.getByRole('checkbox', {name:'This list contains non-card items.'});
    const entryFormat = dialog.getByRole('combobox', {name:'Entry format', exact:true});
    const listType = dialog.getByRole('combobox', {name:'List type', exact:true});
    const name = title + (index ? ' mobile HAVE' : ' desktop WANT');
    async function placement() {
      const input = dialog.getByRole('textbox', {name:/Card numbers or codes|One name or item on each line/});
      const selectBounds = await entryFormat.boundingBox();
      const inputBounds = await input.boundingBox();
      const label = await box.evaluate(element => {
        const text = element.nextElementSibling.getBoundingClientRect();
        const control = element.getBoundingClientRect();
        return {
          controlTop:control.top, controlBottom:control.bottom,
          textCenter:text.y + text.height / 2, controlCenter:control.y + control.height / 2,
          gap:text.x - control.right,
        };
      });
      assert.ok(selectBounds.y + selectBounds.height <= label.controlTop && label.controlBottom <= inputBounds.y);
      assert.ok(Math.abs(label.textCenter - label.controlCenter) < 2, JSON.stringify(label));
      assert.equal(label.gap, 8);
      const order = await dialog.getByRole('combobox', {name:'Entry order', exact:true}).boundingBox();
      const notes = await dialog.getByRole('textbox', {name:'Notes', exact:true}).boundingBox();
      const heading = await dialog.getByRole('heading', {name:'Add cards/items', exact:true}).boundingBox();
      assert.ok(notes.y < order.y && order.y + order.height <= heading.y && heading.y < selectBounds.y);
    }
    await placement();
    await expect(box).not.toBeChecked();
    await dialog.getByRole('textbox', {name:'Set name', exact:true}).fill(name);
    await listType.selectOption(index ? 'have_list' : 'want_list');
    await dialog.getByRole('combobox', {name:'Entry order',exact:true}).selectOption('original');

    if (index) await box.check();
    await dialog.getByLabel('Card numbers or codes').fill('84 AB-2');
    await dialog.getByRole('button', {name:'Add to draft'}).click();
    await entryFormat.selectOption('names');
    if (index) await expect(box).toBeChecked();
    else await expect(box).not.toBeChecked();
    await dialog.getByLabel('One name or item on each line').fill('Aaron, Hank\nYount');
    await dialog.getByRole('button', {name:'Add to draft'}).click();
    await dialog.getByRole('button', {name:'Create set', exact:true}).click();
    await expect(dialog.getByRole('button', {name:'Save changes', exact:true})).toBeVisible();
    const displayMode = index ? 'HAVE' : 'NEED';
    const id = getId(name);
    assert.equal(JSON.parse(record(id).content_json).non_card_items, Boolean(index));
    assert.deepEqual(db.sqlite.prepare('SELECT field_key,value FROM items WHERE group_id IN (SELECT id FROM record_groups WHERE record_id=?) ORDER BY position')
      .all(id).map(entry => entry.value), ['84','AB-2','Aaron, Hank','Yount']);

    await placement();
    await entryFormat.selectOption('names');
    if (index) await expect(box).toBeChecked();
    else await expect(box).not.toBeChecked();
    await box.setChecked(!index);
    await entryFormat.selectOption('numbers');
    if (index) await expect(box).not.toBeChecked();
    else await expect(box).toBeChecked();
    await dialog.getByRole('button', {name:'Save changes', exact:true}).click();
    await expect(dialog.getByRole('button', {name:'Save changes', exact:true})).toBeDisabled();
    const persisted = await (await direct(next, '/owner/record?id=' + id, undefined, cookie)).json();
    assert.equal(persisted.content.non_card_items, !index);
    await dialog.getByRole('button', {name:'Close', exact:true}).click();

    const category = page.getByRole('combobox', {name:'Category', exact:true});
    await category.selectOption('OBC Wantlist');
    await page.getByLabel('Search this category').fill(name);
    await page.locator('.listing-row summary').click();
    await expect(page.locator('.listing-content')).toContainText((index ? 'Cards' : 'Items') + ' I ' + displayMode + ':');
    await page.getByRole('button', {name:'Recent Changes', exact:true}).click();
    const change = dialog.locator('li').filter({hasText:name}).filter({hasText:'Changed list terminology to'});
    await expect(change).toContainText(index ? 'Changed list terminology to Cards' : 'Changed list terminology to Items');
    await change.getByRole('button', {name:'Undo', exact:true}).click();
    await expect(change.getByRole('button', {name:'Undo', exact:true})).toHaveCount(0);
    assert.equal(JSON.parse(record(id).content_json).non_card_items, Boolean(index));
    await dialog.getByRole('button', {name:'Close', exact:true}).click();
    await expect(page.locator('.listing-content')).toContainText((index ? 'Items' : 'Cards') + ' I ' + displayMode + ':');
    await page.close();
  }
  console.log('Chromium desktop/mobile creation, edit, format persistence, public WANT/HAVE, history and Undo passed.');
  console.log('Old production Worker on migrated schema, authorization, origin checks and staging write protection passed.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  db.close();
  rmSync(temporary, {recursive:true, force:true});
}
