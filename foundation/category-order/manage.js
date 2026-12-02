function CategoryManager({categories, onChanged, readOnly}) {
  const [name,setName]=(0,_.useState)(``);
  const [draft,setDraft]=(0,_.useState)({});
  const [busy,setBusy]=(0,_.useState)(false);
  const [error,setError]=(0,_.useState)(``);
  const blocked=busy||readOnly;
  async function save(operation) {
    if(blocked)return;
    setBusy(true);
    setError(``);
    try {
      await y(`/owner/category`,{...operation,request_id:crypto.randomUUID()});
      await onChanged(operation);
      if(operation.op===`create`)setName(``);
      if(operation.op===`rename`)setDraft(previous=>{
        const next={...previous};
        delete next[operation.id];
        return next;
      });
    } catch(failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  return (0,S.jsxs)(`section`,{children:[
    (0,S.jsx)(`p`,{children:`Historical categories are protected. Owner-created categories can be renamed or removed when empty.`}),
    error&&(0,S.jsx)(`p`,{role:`alert`,children:error}),
    (0,S.jsxs)(`form`,{onSubmit:event=>{event.preventDefault();save({op:`create`,name});},children:[
      (0,S.jsxs)(`label`,{children:[`New category name`,(0,S.jsx)(`input`,{
        required:true,maxLength:100,disabled:blocked,value:name,onChange:event=>setName(event.target.value),
        placeholder:`Twilight Zone Actor Wantlist`})]}),
      (0,S.jsx)(`button`,{disabled:blocked||!name.trim(),children:`Create category`})
    ]}),
    ...categories.map((category,index)=>{
      const {id,name,historical,revision,order_revision}=category;
      const proposed=draft[id]??name;
      const move=direction=>save({op:`reorder`,id,direction,order_revision});
      return (0,S.jsxs)(`div`,{role:`group`,"aria-label":name,children:[
        (0,S.jsxs)(`h3`,{children:[name,index===0&&(0,S.jsx)(`small`,{className:`category-default`,children:`Default category`})]}),
        !historical&&(0,S.jsxs)(`label`,{children:[`Rename `,name,(0,S.jsx)(`input`,{
          disabled:blocked,maxLength:100,value:proposed,onChange:event=>setDraft({...draft,[id]:event.target.value})
        })]}),
        !historical&&(0,S.jsx)(`button`,{disabled:blocked,onClick:()=>save({op:`rename`,id,revision,name:proposed}),children:`Rename category`}),
        !historical&&(0,S.jsx)(`button`,{disabled:blocked,onClick:()=>save({op:`remove`,id,revision}),children:`Remove empty category`}),
        (0,S.jsx)(`button`,{disabled:blocked||index===0||!order_revision,onClick:()=>move(`up`),children:`Move up`}),
        (0,S.jsx)(`button`,{disabled:blocked||index===categories.length-1||!order_revision,onClick:()=>move(`down`),children:`Move down`})
      ]},id);
    })
  ]});
}
