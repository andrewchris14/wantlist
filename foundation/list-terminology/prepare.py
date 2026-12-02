"""Assemble a local candidate from the verified, deployed Jason Worker modules."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil

HERE = Path(__file__).resolve().parent
STAGING = HERE.parent / "staging"
PRODUCTION_VERSION = "cbd61141-9ffc-4cb9-88df-c5745e38b702"
ITEM_CATEGORIES = ("Eau Claire Players", "Milwaukee 8x10 List", "Brewers Bobblehead Wantlist")
CSS = "\ndialog .check.terminology-check{align-items:center;gap:8px}.terminology-check input[type=checkbox]{margin:0}\n"

CONTROLS = """
function TerminologyCheckbox({checked, onChange}) {
  return (0,S.jsxs)(`label`, {
    className: `check terminology-check`,
    children: [
      (0,S.jsx)(`input`, {type:`checkbox`, checked, onChange: event => onChange(event.target.checked)}),
      (0,S.jsx)(`span`, {children:`This list contains non-card items.`})
    ]
  });
}

function NewSetEntries({mode, order, onOrder, checked, onTerminology, draft, onDraft, onInput}) {
  const [format, setFormat] = (0,_.useState)(`numbers`);
  const [input, setInput] = (0,_.useState)(``);
  const [error, setError] = (0,_.useState)(``);
  const enabled = mode === `want_list` || mode === `have_list`;
  function add() {
    try {
      const values = fe(input, format);
      if (draft.length + values.length > 500) throw Error(`A draft can contain up to 500 entries.`);
      if (values.some(value => draft.some(entry => entry.value === value))) {
        throw Error(`An entry is already in this list.`);
      }
      const field_key = format === `names` ? `items` : `card_numbers`;
      onDraft([...draft, ...values.map(value => ({value, field_key}))]);
      setInput(``);
      onInput(``);
      setError(``);
    } catch (failure) {
      setError(failure.message);
    }
  }
  const option = (value, children) => (0,S.jsx)(`option`, {value, children});
  return (0,S.jsxs)(`div`, {children: [
    (0,S.jsxs)(`label`, {children:[`Entry order`, (0,S.jsxs)(`select`, {
      value: order, onChange: event => onOrder(event.target.value),
      children:[option(`natural`, `Natural order`), option(`original`, `Original order`)]
    })]}),
    (0,S.jsx)(`h3`, {children:`Add cards/items`}),
    (0,S.jsxs)(`label`, {children:[`Entry format`, (0,S.jsxs)(`select`, {
      value: format, onChange: event => setFormat(event.target.value),
      children:[option(`numbers`, `Numbers or codes`), option(`names`, `Names, one per line`)]
    })]}),
    (0,S.jsx)(TerminologyCheckbox, {checked, onChange:onTerminology}),
    (0,S.jsxs)(`label`, {children:[
      format === `names` ? `One name or item on each line` : `Card numbers or codes`,
      (0,S.jsx)(`textarea`, {rows:3, value:input, disabled:!enabled, onChange:event => {
        setInput(event.target.value);
        onInput(event.target.value);
      }})
    ]}),
    (0,S.jsx)(`p`, {children:`Names stay one per line, including commas. Literal ranges are not expanded.`}),
    (0,S.jsx)(`button`, {type:`button`, disabled:!enabled || !input.trim(), onClick:add, children:`Add to draft`}),
    !enabled && (0,S.jsx)(`p`, {children:`Change List type before adding entries.`}),
    error && (0,S.jsx)(`p`, {role:`alert`, children:error}),
    draft.length > 0 && (0,S.jsx)(`ul`, {children:draft.map((entry, index) =>
      (0,S.jsxs)(`li`, {children:[entry.value, ` `, (0,S.jsx)(`button`, {
        type:`button`, onClick:() => onDraft(draft.filter((_, i) => i !== index)),
        \"aria-label\":`Remove ` + entry.value, children:`Remove`
      })]}, entry.value)
    )})
  ]});
}
"""

def replace_once(source, old, new):
    if source.count(old) != 1:
        raise ValueError(f"Expected one deployed source match for {old[:140]!r}")
    return source.replace(old, new, 1)


def unwrap_assets(raw):
    prefix = "export const editorAssets="
    text = raw.decode().strip()
    if not text.startswith(prefix) or not text.endswith(";"):
        raise ValueError("Unexpected embedded asset module")
    return json.loads(text[len(prefix):-1])


def browser_patch(js):
    # The live renderer uses one effective-category decision for all sections.
    # Preserve the existing punctuation independently of the new label.
    js = replace_once(js, "function Je({record:e,tokens:t})", CONTROLS + "\nfunction Je({record:e,tokens:t})")
    js = replace_once(js, "r.map((r,a)=>{let o=i(r.entries", "r.map((r,a)=>{let nonCardItems=e.non_card_items??n,o=i(r.entries")
    if js.count('n?`Items`:`Cards`') != 2:
        raise ValueError("Unexpected public label markup")
    js = js.replace('n?`Items`:`Cards`', 'nonCardItems?`Items`:`Cards`')
    js = replace_once(js, "entry_order:t.entry_order||`natural`}}function oe",
                      "entry_order:t.entry_order||`natural`,non_card_items:t.non_card_items??"
                      "[`Eau Claire Players`,`Milwaukee 8x10 List`,`Brewers Bobblehead Wantlist`].includes(ie(e))}}function oe")
    js = replace_once(js, '})]}),(0,S.jsxs)(`label`,{children:[v===`names`?',
                      '})]}),(0,S.jsx)(TerminologyCheckbox,{checked:l.non_card_items,'
                      'onChange:non_card_items=>u({...l,non_card_items})}),'
                      '(0,S.jsxs)(`label`,{children:[v===`names`?')
    js = replace_once(js, 'return e.action===`edit_session`?`Saved set information and list changes`',
                      'const terminology=e.after?.metadata?.non_card_items;'
                      'return e.action===`edit_session`?typeof terminology===`boolean`?'
                      '`Changed list terminology to `+(terminology?`Items`:`Cards`):'
                      '`Saved set information and list changes`')

    begin = js.index("function Qe({record:")
    end = js.index("function $e(){", begin)
    form = js[begin:end]
    form = replace_once(form, 'let[d,f]=(0,_.useState)(!1),',
                        'const [draft,onDraft]=(0,_.useState)([]),[pendingInput,onInput]=(0,_.useState)(``);'
                        'let[d,f]=(0,_.useState)(!1),')
    form = replace_once(form, 'list_type:o}},', 'list_type:o,entry_order:`natural`,non_card_items:false}},')
    form = replace_once(form, 'display_category:c.display_category,notes:r}',
                        'display_category:c.display_category,notes:r,entry_order:c.entry_order,non_card_items:c.non_card_items}')
    form = replace_once(form, '?`uncertain`:c.list_type,d)', '?`uncertain`:c.list_type,d,draft)')
    form = replace_once(form, '(0,S.jsx)(`button`,{className:`primary-button`,disabled:g&&!d,',
                        '!e&&(0,S.jsx)(NewSetEntries,{mode:c.list_type,order:c.entry_order,onOrder:entry_order=>l({...c,entry_order}),'
                        'checked:c.non_card_items,onTerminology:non_card_items=>l({...c,non_card_items}),draft,onDraft,onInput}),'
                        '(0,S.jsx)(`button`,{className:`primary-button`,disabled:g&&!d||!!pendingInput.trim()'
                        '||draft.length>0&&![`want_list`,`have_list`].includes(c.list_type),')
    js = js[:begin] + form + js[end:]
    js = replace_once(js, 'onSave:(e,t)=>{if([`Eau Claire Players`',
                      'onSave:(e,t,confirmed,draft_entries)=>{if([`Eau Claire Players`')
    js = replace_once(js, 'op:`create`,metadata:e,list_type:t,request_id:crypto.randomUUID()},`Set created. Add your cards below.`',
                      'op:`create`,metadata:e,list_type:t,draft_entries,request_id:crypto.randomUUID()},`Set created.`')
    return js


def prepare(baseline, staging, output):
    if output.exists():
        raise ValueError("Choose an unused output directory")
    for name, digest in json.loads((HERE / "baselines.json").read_text()).items():
        root, file = name.split("/", 1)
        source = baseline if root == "production" else staging
        if hashlib.sha256((source / file).read_bytes()).hexdigest() != digest:
            raise ValueError(f"Deployed baseline changed: {name}")

    # Keep each deployment's route wrapper and other modules verbatim.
    for target, source in (("production", baseline), ("staging", staging)):
        dest = output / target
        shutil.copytree(source, dest)
        shutil.copyfile(STAGING / 'records.js', dest / 'records.js')
        path = dest / 'owner.js'
        owner = replace_once(path.read_text(),
                             "'entry_order',json_extract(r.content_json,'$.entry_order'),",
                             "'entry_order',json_extract(r.content_json,'$.entry_order'),"
                             "'non_card_items',json(json_type(r.content_json,'$.non_card_items')),")
        owner = replace_once(owner, "=>[k,true]", "=>[k,k==='non_card_items'?x.metadata[k]:true]")
        path.write_text(owner)
        path = dest / 'edit-session.js'
        session = replace_once(path.read_text(),
                               "keys.map(k=>`'${k}',json_extract(r.content_json,'$.${k}')`)",
                               "keys.map(k=>k==='non_card_items'"
                               "?\x60'non_card_items',json(json_type(r.content_json,'$.non_card_items'))\x60"
                               ":\x60'${k}',json_extract(r.content_json,'$.${k}')\x60)")
        repository_session = (STAGING / 'edit-session.js').read_text()
        helper = repository_session.split('function patchTerminology', 1)[1].split('export async function editSession', 1)[0]
        session = replace_once(session, 'export async function editSession',
                               'function patchTerminology' + helper + 'export async function editSession')
        session = replace_once(session, " if(keys.length)statements.push(st(`UPDATE public_records SET public_json=json_set(public_json${keys.map(()=>',?,json(?)').join('')}) WHERE record_id=?`,...keys.flatMap(k=>['$.'+k,JSON.stringify(metadata[k])]),row.id));\n statements.push(rebuildProjection(db,row.id,revision,stamp));",
                               " const terminologyOnly=keys.length===1&&keys[0]==='non_card_items'&&!changes.length&&!added.length&&storedMode===row.list_type;\n"
                               " if(terminologyOnly)statements.push(patchTerminology(db,row.id,revision,stamp,metadata.non_card_items));\n"
                               " else{\n"
                               "  if(keys.length)statements.push(st(`UPDATE public_records SET public_json=json_set(public_json${keys.map(()=>',?,json(?)').join('')}) WHERE record_id=?`,...keys.flatMap(k=>['$.'+k,JSON.stringify(metadata[k])]),row.id));\n"
                               "  statements.push(rebuildProjection(db,row.id,revision,stamp));\n }")
        session = replace_once(session, "'_record_revision',json_extract(after_json,'$._record_revision'),'added_ids'",
                               "'_record_revision',json_extract(after_json,'$._record_revision'),'list_type',json_extract(after_json,'$.list_type'),'added_ids'")
        session = replace_once(session, " if(keys.length)statements.push(st(`UPDATE public_records SET public_json=json_set(public_json${keys.map(()=>',?,json(?)').join('')}) WHERE record_id=?`,...keys.flatMap(k=>['$.'+k,JSON.stringify(before.metadata[k])]),input.record_id));",
                               " const terminologyOnly=keys.length===1&&keys[0]==='non_card_items'&&!h.changed_items&&!after.added_ids?.length&&before.list_type===after.list_type;\n"
                               " if(terminologyOnly)statements.push(patchTerminology(db,input.record_id,revision,stamp,before.metadata.non_card_items));\n"
                               " else if(keys.length)statements.push(st(`UPDATE public_records SET public_json=json_set(public_json${keys.map(()=>',?,json(?)').join('')}) WHERE record_id=?`,...keys.flatMap(k=>['$.'+k,JSON.stringify(before.metadata[k])]),input.record_id));")
        session = replace_once(session, ' statements.push(rebuildProjection(db,input.record_id,revision,stamp));',
                               ' if(!terminologyOnly)statements.push(rebuildProjection(db,input.record_id,revision,stamp));')
        path.write_text(session)
        path = dest / 'editor-assets.js'
        assets = unwrap_assets(path.read_bytes())
        for url, asset in list(assets.items()):
            if url.endswith((".js", ".css")):
                body = browser_patch(asset["body"]) if url.endswith(".js") else asset["body"] + CSS
                suffix = hashlib.sha256(body.encode()).hexdigest()[:12]
                new_url = re.sub(r"-[^/.]+(\.(?:js|css))$", rf"-{suffix}\1", url)
                for route in ("/", "/index.html"):
                    assets[route]["body"] = replace_once(assets[route]["body"], url, new_url)
                del assets[url]
                assets[new_url] = {**asset, "body": body}
        path.write_text("export const editorAssets=" + json.dumps(assets, ensure_ascii=False) + ";\n")


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("production_modules", type=Path)
    args.add_argument("staging_modules", type=Path)
    args.add_argument("output", type=Path)
    options = args.parse_args()
    prepare(options.production_modules, options.staging_modules, options.output)
