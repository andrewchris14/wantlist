import {hash} from './auth.js';

const fail = (code = 'INVALID') => { throw Object.assign(Error(code), {code}); };

export const orderJoin = `CROSS JOIN category_order o LEFT JOIN json_each(o.ids_json) p ON p.value=c.id`;
export const orderBy = `p.key IS NULL,p.key,c.historical DESC,c.rowid`;
const activeIds = `SELECT c.id FROM categories c ${orderJoin} WHERE o.id=1 AND c.deleted_at IS NULL ORDER BY ${orderBy}`;
const staleGuard = `(SELECT json_group_array(id) FROM (${activeIds}))=?`;

export async function categoryOrderMutation(db, input) {
  if (typeof input.request_id !== 'string' || !/^[-\w]{16,100}$/.test(input.request_id) ||
      !Number.isSafeInteger(input.order_revision)) fail();
  const digest = await hash(JSON.stringify(input));
  const receipt = () => db.prepare('SELECT request_sha256,result_json FROM category_receipts WHERE id=?').bind(input.request_id).first();
  function replay(saved) {
    if (saved.request_sha256 !== digest) fail('CONFLICT');
    return {...JSON.parse(saved.result_json), replayed:true};
  }
  const saved = await receipt();
  if (saved) return replay(saved);
  const row = await db.prepare(`SELECT revision,(SELECT json_group_array(id) FROM (${activeIds})) active,
    (SELECT completed FROM staging_import_state WHERE id=1) completed FROM category_order WHERE id=1`).first();
  if (!row?.completed || row.revision !== input.order_revision) fail('CONFLICT');
  const before = JSON.parse(row.active);
  let id = input.id, after = [...before], action = 'reorder';
  if (input.op === 'reorder') {
    if (!['up','down'].includes(input.direction)) fail();
    const from = before.indexOf(id), to = from + (input.direction === 'up' ? -1 : 1);
    if (from < 0 || to < 0 || to >= before.length) fail('CONFLICT');
    [after[from],after[to]] = [after[to],after[from]];
  } else {
    const event = await db.prepare("SELECT category_id,before_json,after_json FROM category_history WHERE id=? AND action='reorder'")
      .bind(typeof input.history_id === 'string' ? input.history_id : '').first();
    if (!event) fail('CONFLICT');
    const original = JSON.parse(event.after_json);
    if (original.revision !== row.revision || JSON.stringify(original.ids) !== row.active) fail('CONFLICT');
    after = JSON.parse(event.before_json).ids;
    id = event.category_id;
    action = 'undo_reorder';
  }
  const revision = row.revision + 1, stamp = new Date().toISOString(), result = {saved:true, order_revision:revision};
  const bind = (sql,...args) => db.prepare(sql).bind(...args);
  try {
    await db.batch([
      bind(`INSERT INTO category_receipts VALUES(?,?,CASE WHEN
        EXISTS(SELECT 1 FROM category_order WHERE id=1 AND revision=?) AND ${staleGuard}
        THEN 1 ELSE 0 END,?,?)`,input.request_id,digest,row.revision,row.active,JSON.stringify(result),stamp),
      bind('UPDATE category_order SET ids_json=?,revision=? WHERE id=1',JSON.stringify(after),revision),
      bind('INSERT INTO category_history VALUES(?,?,?,?,?,?)',crypto.randomUUID(),id,action,
        JSON.stringify({ids:before,revision:row.revision}),JSON.stringify({ids:after,revision}),stamp)
    ]);
  } catch (error) {
    const saved = await receipt();
    if (saved) return replay(saved);
    if (/constraint/i.test(error.message)) fail('CONFLICT');
    throw error;
  }
  return result;
}

export async function recentCategoryOrder(db) {
  const rows = (await db.prepare(`SELECT h.id,h.action,h.created_at,c.name,o.revision,h.after_json,
    (SELECT json_group_array(id) FROM (${activeIds})) active
    FROM category_history h JOIN categories c ON c.id=h.category_id CROSS JOIN category_order o
    WHERE o.id=1 AND h.action IN ('reorder','undo_reorder') ORDER BY h.created_at DESC,
      json_extract(h.after_json,'$.revision') DESC LIMIT 20`).all()).results;
  return rows.map(row => {
    const after = JSON.parse(row.after_json);
    return {id:row.id,action:row.action==='reorder'?'category_reorder':'category_reorder_undo',
      created_at:row.created_at,content:{set_name:row.name},order_revision:row.revision,
      undoable:row.action==='reorder' && after.revision===row.revision && JSON.stringify(after.ids)===row.active,
      undo_reason:row.action==='reorder'?'The category order has changed.':null};
  });
}
