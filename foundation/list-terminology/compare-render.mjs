// Exercise the exact browser bundle's projection adapter and label renderer.
// The DOM stub only bypasses startup. React's JSX factory still builds the
// rendered element tree, including sections, labels and entry text.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';

function renderer(directory) {
  const assetModule = readFileSync(resolve(directory, 'editor-assets.js'), 'utf8').trim();
  const assets = JSON.parse(assetModule.slice('export const editorAssets='.length, -1));
  const script = Object.entries(assets).find(([url]) => url.endsWith('.js'))[1].body;
  const mount = '(0,v.createRoot)(document.getElementById(`root`)).render';
  assert.ok(script.includes(mount));
  const context = vm.createContext({
    document: {createElement: () => ({relList: {supports: () => true}})},
  });
  vm.runInContext(script.slice(0, script.lastIndexOf(mount)) + '\n' +
    'globalThis.presentation = {category: We, browse: de, contents: Je, text: Be, status: Ge};', context);
  return context.presentation;
}

function readProjections(file) {
  const database = new DatabaseSync(resolve(file), {readOnly: true});
  try {
    return database.prepare('SELECT record_id, deleted, public_json FROM public_records ORDER BY record_id').all();
  } finally {
    database.close();
  }
}

function sections(node, presentation) {
  if (node == null || typeof node === 'boolean') return [];
  if (Array.isArray(node)) return node.flatMap(child => sections(child, presentation));
  if (node.type === presentation.text) return [node.props.text];
  if (node.props) return sections(node.props.children, presentation);
  return [node];
}

const [legacyModules, nextModules, beforeDatabase, afterDatabase] = process.argv.slice(2);
const legacy = renderer(legacyModules);
const candidate = renderer(nextModules);
const before = readProjections(beforeDatabase);
const after = readProjections(afterDatabase);
assert.deepEqual(before.map(row => row.record_id), after.map(row => row.record_id));
let cards = 0, items = 0, multiSection = 0;
for (let index = 0; index < before.length; index++) {
  const previous = before[index], migrated = after[index];
  assert.equal(previous.deleted, migrated.deleted);
  const oldRecord = legacy.browse(JSON.parse(previous.public_json));
  const newRecord = candidate.browse(JSON.parse(migrated.public_json));
  assert.deepEqual(JSON.stringify(oldRecord.logical_inventories), JSON.stringify(newRecord.logical_inventories),
    previous.record_id + ' grouping and entries');
  const oldLabel = [...sections(legacy.contents({record: oldRecord, tokens: []}), legacy)];
  const newLabel = [...sections(candidate.contents({record: newRecord, tokens: []}), candidate)];
  assert.deepEqual(newLabel, oldLabel, previous.record_id + ' visible text');
  if (!previous.deleted) {
    const cardCount = oldLabel.filter(value => /^Cards I (NEED|HAVE):$/.test(value)).length;
    const itemCount = oldLabel.filter(value => /^Items I (NEED|HAVE):$/.test(value)).length;
    assert.ok(!cardCount || !itemCount, previous.record_id + ' would need per-group settings');
    cards += cardCount;
    items += itemCount;
    if (cardCount + itemCount > 1) multiSection++;
  }
}
assert.ok(cards && items && multiSection);
console.log(JSON.stringify({records: before.length, cards, items, multiSection}));
