(() => {
  const C = globalThis.PipeboxCore;
  async function send(cmd) {
    const result = await chrome.runtime.sendMessage(cmd);
    if (!result?.ok) {
      const error = Error(result?.error || '未连接到插件，请刷新后重试');
      error.code = result?.code;
      throw error;
    }
    return result.value;
  }
  function node(tag, text, cls) {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }
  function button(text, click, cls) {
    const b = node('button',text,cls);
    b.type = 'button';
    b.onclick = click;
    return b;
  }
  function options(select, folders, selected='') {
    select.replaceChildren(new Option('待整理',''));
    for (const f of folders) select.add(new Option(f.name,f.id));
    select.value = selected;
    if (select.selectedIndex<0) select.value='';
  }
  function notice(el, message, failed=false) {
    el.textContent = message;
    el.classList.toggle('error',failed);
  }
  function mount(container, {folders, draft, note, page={}, afterSave=false, onSaved, onClose}) {
    const form = node('form',null,'editor');
    const f = {};
    const base = draft || note || page;
    let id = draft?.id || C.uid();
    const parent = draft?.parent || note?.id || '';
    const parentRev = draft?.parentRev || note?.rev || 0;
    let rev = draft?.rev || 0;
    let tail = Promise.resolve(), seq=0, failure=null, busy=false;
    function field(key,caption,kind,placeholder) {
      const label = node('label');
      const item = f[key] = node(kind);
      item.name=key;
      item.placeholder=placeholder || '';
      item.value=base[key] || '';
      item.setAttribute('aria-label',caption);
      if (kind==='textarea') item.rows = key==='body'?4:2;
      label.className = 'field '+key;
      label.append(node('span',caption),item);
      form.append(label);
      return item;
    }
    if (base.url) {
      const source = node('div',null,'source');
      const link = node('a',new URL(base.url).hostname);
      link.href=base.url;link.target='_blank';link.rel='noopener noreferrer';link.title=base.url;
      const attach = node('input');
      attach.type='checkbox';attach.checked=true;
      const label = node('label');
      label.append(attach,'保留来源');
      source.append(link,label);
      form.append(source);
      f.attach=attach;
    }
    field('title','标题','input','留空时使用摘录或想法首句');
    field('quote','原文摘录','textarea','粘贴原文，或在打开面板前选中文字');
    field('body','我的想法','textarea','写下值得记住的内容…');
    const select = field('folder','收藏夹','select');
    options(select,folders,base.folder);
    const row=node('div',null,'select-row');
    select.replaceWith(row);
    row.append(select,button('新建',async () => {
      const name=prompt('新收藏夹名称');
      if (!name?.trim()) return;
      try {
        const folder=await send({type:'folder',name});
        folders.push({id:folder,name:name.trim()});
        select.add(new Option(name.trim(),folder));
        select.value=folder;
        queue();
      } catch(e) { notice(status,e.message,true); }
    }));
    const tags=field('tagText','标签','input','以空格或逗号分隔');
    tags.value=base.tagText ?? base.tags?.join(' ') ?? '';
    const footer=node('div',null,'editor-foot');
    const status=node('div',draft?'草稿已恢复':'仅保存在本机','status');
    status.setAttribute('role','status');
    const actions=node('div',null,'actions');
    const save=button(parent?'保存修改':'保存笔记',null,'primary');
    save.type='submit';save.title='Ctrl / ⌘ + Enter';
    // A double click can land on the next form. Wait for a new edit,
    // or an explicit reopen, before allowing a fresh URL-only submission.
    let awaitingEdit=afterSave;
    save.disabled=awaitingEdit;
    const discard=button('放弃',async ()=>{
      if (busy || !confirm('放弃当前草稿？已保存的笔记将保留。')) return;
      lock(true);
      try {
        await tail;
        if (rev) await send({type:'discard',id,rev});
        onClose();
      } catch (e) { lock(false);notice(status,e.message,true); }
    });
    actions.append(discard);
    if (parent) actions.append(button('另存为新笔记',()=>commit(true)));
    actions.append(save);footer.append(status,actions);form.append(footer);
    container.replaceChildren(form);
    function values() {
      const retain = f.attach?.checked;
      return {title:f.title.value,quote:f.quote.value,body:f.body.value,
        folder:f.folder.value,tagText:tags.value,url:retain?base.url:'',
        source:retain?base.source:''};
    }
    let lastSaved=draft ? JSON.stringify(values()) : null;
    function refreshFolders(next) {
      const unchanged=lastSaved===JSON.stringify(values());
      folders=next;
      options(select,folders,select.value);
      // Removing a folder elsewhere changes the dropdown, not the user's text.
      if (unchanged) lastSaved=JSON.stringify(values());
    }
    function queue() {
      if (awaitingEdit) {
        awaitingEdit=false;
        save.disabled=busy;
      }
      const data=values(), n=++seq;
      notice(status,'正在保存草稿…');
      tail=tail.then(async()=>{
        if (n!==seq) return; // A more recent snapshot is already queued.
        let snapshot=JSON.stringify(data);
        if (snapshot===lastSaved && !failure) {
          notice(status,'草稿已保存');
          return;
        }
        try {
          let moved=false, forked=false;
          for (;;) {
            try {
              rev=await send({type:'draft',id,rev,parent,parentRev,data});
              break;
            } catch (e) {
              if (e.code==='FOLDER_GONE' && !moved) {
                const old=data.folder;
                data.folder='';
                snapshot=JSON.stringify(data);
                for (const option of Array.from(select.options)) {
                  if (option.value===old) option.remove();
                }
                const i=folders.findIndex(folder=>folder.id===old);
                if (i!==-1) folders.splice(i,1);
                moved=true;
              } else if (e.code==='DRAFT_CONFLICT' && !forked) {
                // Only an actual edit can enter this path. Preserve both versions.
                id=C.uid();rev=0;
                forked=true;
              } else throw e;
            }
          }
          lastSaved=snapshot;
          failure=null;
          if (n===seq) notice(status,forked?'其他窗口已更改，已单独保留本草稿':
            moved?'草稿已保存，原收藏夹已移除，已转入待整理':'草稿已保存');
        } catch (e) {
          failure=e;
          if (n===seq) notice(status,'保存失败 · '+e.message,true);
        }
      });
    }
    function lock(val) {
      busy=val;
      for (const item of form.elements) item.disabled=val;
      save.disabled=val || awaitingEdit;
    }
    async function flush() {
      await tail;
      if (failure) throw failure;
    }
    async function commit(asCopy=false) {
      if (busy || awaitingEdit) return;
      lock(true);
      try {
        // A stale, unchanged draft must pass the worker's revision check.
        // Only real edits are allowed to fork a conflicting version.
        await tail;
        if (failure || lastSaved!==JSON.stringify(values())) queue();
        await flush();
        const result=await send({type:'commit',id,rev,asCopy});
        onSaved(result);
      } catch (e) { lock(false);notice(status,e.message,true); }
    }
    form.oninput = queue;
    form.onsubmit = event => {event.preventDefault();commit()};
    form.addEventListener('keydown',e=>{
      e.stopPropagation();
      if (!e.isComposing && e.key==='Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();commit();
      }
    });
    if (!draft && !note && page.quote) queue();
    return {flush, refreshFolders, focus:()=>f.body.focus(), busy:()=>busy, hasDraft:()=>!!rev};
  }
  const css = [
    '*{box-sizing:border-box}button,input,select,textarea{font:inherit;color:inherit}',
    'button,select{cursor:pointer}button{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid #d9e1da;border-radius:8px;padding:7px 11px;background:white;white-space:nowrap;line-height:1.5}',
    'button:hover{background:#edf4ee}button:disabled{cursor:wait;opacity:.7}',
    'button.primary{color:#fff;background:#166748;border-color:#166748}button.primary:hover{background:#105137}',
    'button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,a:focus-visible{outline:2px solid #289567;outline-offset:1px}',
    'a{color:#166748;text-underline-offset:3px}input,select,textarea{min-width:0;background:#fff;border:1px solid #d9e1da;border-radius:8px;padding:9px 10px;line-height:1.5}',
    'input[type=checkbox]{width:16px;height:16px;margin:0;accent-color:#166748;cursor:pointer}',
    '.editor{display:flex;flex-direction:column;gap:13px;margin:0;min-height:100%;padding:16px 18px 0}',
    '.field{display:flex;flex-direction:column;font-size:14px;font-weight:400;gap:5px;min-width:0}.field>span,.status,.source{font-size:12px;color:#57675e}',
    '.field.title input{font-size:16px;font-weight:600}.editor textarea{resize:vertical;min-height:70px}.editor .body{flex:1}.body textarea{flex:auto;min-height:118px;line-height:1.7}',
    '.source,.actions,.select-row,.source label{display:flex;align-items:center;gap:8px}.source label{flex-shrink:0}.source{justify-content:space-between}.source a{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
    '.select-row select{flex:1;width:0}.editor-foot{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:9px;background:#fff;border-top:1px solid #e2e9e3;position:sticky;bottom:0;padding:12px 0}.actions{flex-wrap:wrap;margin-left:auto}',
    '.error{color:#b43226!important;overflow-wrap:anywhere}.status{overflow-wrap:anywhere}::placeholder{color:#849087;font-weight:400}'
  ].join('');
  globalThis.PipeboxUI={mount,send,node,button,options,notice,css};
})();
