"""Build Jason's category ordering candidate from the two pinned Worker versions."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import shutil

HERE = Path(__file__).resolve().parent
import runpy
helpers=runpy.run_path(str(HERE.parent / "list-terminology" / "prepare.py"))
replace_once,unwrap_assets=(helpers[key] for key in ("replace_once","unwrap_assets"))


def patch_ui(js, staging):
    change = replace_once
    start = js.index('function De({categories:')
    end = js.index('Object.freeze(', start)
    js = js[:start] + (HERE / 'manage.js').read_text() + js[end:]
    js = change(js, 'let[s,c]=(0,_.useState)(Ue[0]),', 'let[selected,c]=(0,_.useState)(null),')
    js = change(js, 'v=i.find(e=>e.name===s)?.id||s;function y(e)',
                'linkCategory=new URLSearchParams(window.location.search).get(`category`),'
                's=r.includes(selected)?selected:i.find(row=>row.id===linkCategory||row.name===linkCategory)?.name||r[0]||Ue[0],'
                'v=i.find(e=>e.name===s)?.id||s;function y(e)')
    js = change(js, 'async function Ce(){let e=await y(`/public/categories`);ce(e.categories);let t=await b();n(t)}',
                'async function Ce(op){let e=await y(`/public/categories`);ce(e.categories);'
                'if(op?.op!==`reorder`&&op?.op!==`undo_reorder`){let t=await b();n(t)}}')
    js = change(js, '(0,S.jsx)(De,{categories:se,onChanged:Ce})',
                '(0,S.jsx)(CategoryManager,{categories:se,onChanged:Ce,readOnly:' + ('true' if staging else 'false') + '})')
    js = change(js, 'function ye(e){let t=', 'function ye(e){if(e.action===`category_reorder`)return `Changed category order`;'
                'if(e.action===`category_reorder_undo`)return `Restored category order`;let t=')
    js = change(js, 'children:[(0,S.jsx)(`button`,{disabled:xe,onClick:t=>Te(e.record_id,t),children:`Open set`}),e.restore_record?',
                'children:[e.record_id&&(0,S.jsx)(`button`,{disabled:xe,onClick:t=>Te(e.record_id,t),children:`Open set`}),'
                'e.action===`category_reorder_undo`?null:e.action===`category_reorder`?'
                'e.undoable?(0,S.jsx)(`button`,{disabled:xe||' + ('true' if staging else 'false') +
                ',onClick:async()=>{if(he.current)return;he.current=true;x(true);g(``);try{'
                'await y(`/owner/category`,{op:`undo_reorder`,history_id:e.id,order_revision:e.order_revision,request_id:crypto.randomUUID()});'
                'await Ce({op:`undo_reorder`});let result=await y(`/owner/recent`);u(result.changes);f(result.removed);m(`Change undone`);'
                '}catch(error){g(error.message)}finally{he.current=false;x(false)}},children:`Undo`}):'
                '(0,S.jsx)(`p`,{className:`undo-explanation`,children:e.undo_reason}):e.restore_record?')
    return js


def prepare(baseline, out):
    hashes=json.loads((HERE/'baselines.json').read_text())
    for target in ('production','staging'):
        source=baseline/target
        for name,value in hashes[target].items():
            if sha256((source/name).read_bytes()).hexdigest()!=value:
                raise ValueError(f'Deployed baseline changed: {target}/{name}')
        dest=out/target
        shutil.copytree(source,dest)
        shutil.copyfile(HERE/'category-order.js',dest/'category-order.js')
        path=dest/'categories.js'
        data=path.read_text()
        data="import {categoryOrderMutation,orderJoin,orderBy} from './category-order.js';\n"+data
        data=replace_once(data,'c.revision,COALESCE','c.revision,o.revision order_revision,COALESCE')
        data=replace_once(data,'WHERE c.deleted_at IS NULL ORDER BY c.historical DESC,c.rowid',
                          '${orderJoin} WHERE o.id=1 AND c.deleted_at IS NULL ORDER BY ${orderBy}')
        data=replace_once(data," if(input?.op==='description')"," if(['reorder','undo_reorder'].includes(input?.op))return categoryOrderMutation(db,input);\n if(input?.op==='description')")
        path.write_text(data)
        path=dest/'worker.mjs'
        data="import {recentCategoryOrder} from './category-order.js';\n"+path.read_text()
        data=replace_once(data,"if(url.pathname==='/owner/recent')return json(await recentOwner(env.DB));",
                          """if(url.pathname==='/owner/recent'){
      const [records, categoryChanges]=await Promise.all([recentOwner(env.DB),recentCategoryOrder(env.DB)]);
      if(!categoryChanges.length)return json(records);
      const changes=[...records.changes,...categoryChanges]
        .sort((a,b)=>b.created_at.localeCompare(a.created_at)||b.id.localeCompare(a.id)).slice(0,20);
      return json({...records,changes});
    }""")
        path.write_text(data)
        path=dest/'editor-assets.js'
        assets=unwrap_assets(path.read_bytes())
        for url,asset in list(assets.items()):
            if not url.endswith(('.js','.css')):
                continue
            body=patch_ui(asset['body'],target=='staging') if url.endswith('.js') else asset['body']+'\n.category-default{font-size:.75em;margin-inline-start:.6em;font-weight:400}\n'
            digest=sha256(body.encode()).hexdigest()[:12]
            new_url=re.sub(r'-[^/.]+(\.(?:js|css))$',rf'-{digest}\1',url)
            for route in ('/','/index.html'):
                assets[route]['body']=replace_once(assets[route]['body'],url,new_url)
            del assets[url]
            assets[new_url]={**asset,'body':body}
        path.write_text('export const editorAssets='+json.dumps(assets,ensure_ascii=False)+';\n')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline',type=Path)
    parser.add_argument('output',type=Path)
    args=parser.parse_args()
    prepare(args.baseline,args.output)
