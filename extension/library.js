(() => {
  'use strict';
  const C=globalThis.PipeboxCore;
  const {send,node,button,options,notice,mount,css}=globalThis.PipeboxUI;
  const style=node('style',css);
  document.head.prepend(style);
  const $=id=>document.getElementById(id);
  const modal=document.querySelector('dialog');
  const selected=new Set();
  let db=C.empty(), filter='all', label='', visible=[], limit=50, editor;
  const folderName=id=>db.folders.find(f=>f.id===id)?.name || '待整理';
  const tell=(msg,failed=false)=>notice($('message'),msg,failed);
  const fail=e=>tell(e.message,true);
  const clean=()=>{selected.clear();limit=50};
  function choose(key,tag='') {
    filter=key;label=tag;clean();$('query').value='';tell('');render();
  }
  function navItem(text,count,key,tag='') {
    const b=button(text,()=>choose(key,tag));
    b.append(node('small',count));
    if (filter===key && tag===label) { b.className='active'; b.setAttribute('aria-current','page'); }
    $('nav').append(b);
  }
  async function changeFolder(folder) {
    const name=prompt('收藏夹名称',folder?.name || '');
    if (!name?.trim()) return;
    try {
      const id=await send({type:'folder',id:folder?.id,name});
      await reload();choose('folder:'+id);
    } catch(e) {fail(e)}
  }
  async function deleteFolder(f) {
    if (!confirm('移除「'+f.name+'」？其中的笔记和草稿将移回「待整理」。')) return;
    try {
      await send({type:'removeFolder',id:f.id});
      await reload();choose('inbox');
    } catch(e) {fail(e)}
  }
  async function manageTag(remove) {
    const name=remove?'':prompt('改为哪个标签？目标已存在时将合并。',label);
    if (!remove && !name?.trim()) return;
    try {
      const next=C.tags(name);
      if (!remove && next.length!==1) throw Error('请输入一个标签');
      const count=db.notes.filter(n=>!n.trash && n.tags.some(t=>C.fold(t)===label)).length;
      const action=remove?'移除标签 #'+label:'将 #'+label+' 改为 #'+next[0];
      if (!confirm(action+'？涉及 '+count+' 条非回收站笔记，保留全部正文。')) return;
      const done=await send({type:'tag',name,key:label,remove});
      await reload();
      if (remove) choose('all'); else choose('tag',C.fold(next[0]));
      tell('已更新 '+done+' 条笔记');
    } catch(e) {fail(e)}
  }
  function render() {
    const active=db.notes.filter(n=>!n.trash);
    const inbox=active.filter(n=>!n.folder);
    const trash=db.notes.filter(n=>n.trash);
    const nav=$('nav');
    nav.replaceChildren();
    navItem('全部笔记',active.length,'all');
    navItem('待整理',inbox.length,'inbox');
    navItem('草稿箱',db.drafts.length,'drafts');
    navItem('回收站',trash.length,'trash');
    const group=node('div','收藏夹','group');
    group.append(button('＋ 新建',()=>changeFolder()));
    nav.append(group);
    for (const f of db.folders) navItem(f.name,active.filter(n=>n.folder===f.id).length,'folder:'+f.id);
    nav.append(node('div','标签','group'));
    const labels=new Map();
    for (const n of active) for (const t of n.tags) {
      const key=C.fold(t);
      const existing=labels.get(key) || {name:t,count:0};
      existing.count++;
      labels.set(key,existing);
    }
    for (const {name,count} of [...labels.values()].sort((a,b)=>b.count-a.count))
      navItem('# '+name,count,'tag',C.fold(name));
    if (!labels.size) nav.append(node('div','在笔记的标签栏中添加主题。','hint'));
    nav.append(node('div','数据保存在当前浏览器。请在卸载前导出备份。','hint'));
    const folder=db.folders.find(f=>'folder:'+f.id===filter);
    $('folder-tools').replaceChildren();
    if (folder) $('folder-tools').append(button('重命名',()=>changeFolder(folder)),button('移除收藏夹',()=>deleteFolder(folder)));
    let items=active;
    let title='全部笔记';
    if (folder) { title=folder.name;items=active.filter(n=>n.folder===folder.id); }
    if (filter==='tag') {
      $('folder-tools').append(button('改名或合并',()=>manageTag(false)),button('移除标签',()=>manageTag(true)));
      title='# '+(labels.get(label)?.name || label);
      items=active.filter(n=>n.tags.some(t=>C.fold(t)===label));
    }
    if (filter==='drafts') {
      title='草稿箱';
      items=db.drafts.map(d=>({...d,tags:d.tagText.split(/[\s,，]+/).filter(Boolean)}));
    }
    if (filter==='inbox') { title='待整理';items=inbox; }
    if (filter==='trash') { title='回收站';items=trash; }
    $('title').textContent=title;
    const key=$('sort').value;
    visible=items.filter(n=>C.matches(n,$('query').value))
      .sort((a,b)=>(b[key]||b.updated)-(a[key]||a.updated));
    const ids=new Set(visible.map(n=>n.id));
    for (const id of selected) if (!ids.has(id)) selected.delete(id);
    bar();
    $('list').replaceChildren();
    for (const n of visible.slice(0,limit)) card(n);
    $('more').hidden=visible.length<=limit;
    if (!visible.length) {
      const empty=node('div',null,'empty');
      const searching=$('query').value.trim();
      const msg=searching?'当前范围没有匹配的笔记':filter==='drafts'?'暂无草稿':filter==='trash'?'回收站为空':'这里还没有笔记';
      empty.append(node('h2',msg));
      if (searching) empty.append(button('清除搜索',()=>{$('query').value='';render()}));
      else if (!['drafts','trash'].includes(filter)) {
        empty.append(node('p','在网页中点击插件图标即可记录，也可以直接写一条想法。'),button('新建笔记',()=>edit(), 'primary'));
      }
      $('list').append(empty);
    }
  }
  function bar() {
    const bar=$('bar');
    bar.replaceChildren();
    if (!visible.length || filter==='drafts') {bar.textContent=visible.length+' 条';return}
    const label=node('label');
    const all=node('input');all.type='checkbox';all.id='choose-all';
    all.checked=selected.size===visible.length;
    all.indeterminate=!!selected.size && !all.checked;
    all.onchange=()=>{selected.clear();if (all.checked) visible.forEach(n=>selected.add(n.id));render()};
    label.append(all,'全选 '+visible.length+' 条');
    bar.append(label);
    if (!selected.size) return;
    bar.append(node('span','已选 '+selected.size+' 条'));
    if (filter==='trash') {
      bar.append(button('恢复所选',()=>batch('restore')));return;
    }
    const dest=node('select');dest.setAttribute('aria-label','目标收藏夹');options(dest,db.folders);
    const tags=node('input');tags.type='text';tags.placeholder='一个或多个标签';tags.setAttribute('aria-label','批量标签');
    bar.append(dest,button('移动',()=>batch('move',{folder:dest.value})),
      tags,button('加标签',()=>batch('add',{labels:tags.value})),
      button('去标签',()=>batch('remove',{labels:tags.value})),
      button('移入回收站',()=>batch('trash'),'danger'));
  }
  async function batch(action,extra={}) {
    if (action==='trash' && !confirm('将选中的 '+selected.size+' 条笔记移入回收站？')) return;
    try {
      const count=await send({type:'batch',action,ids:[...selected],...extra});
      clean();await reload();tell('已处理 '+count+' 条笔记');
    } catch(e) {fail(e)}
  }
  function highlight(part, value) {
    const terms=$('query').value.trim().split(/\s+/).filter(Boolean)
      .map(v=>v.replace(/[.*+?^$()|[\]\\]/g,'\\$&'));
    if (!terms.length) {part.textContent=value;return}
    const matches=value.split(new RegExp('('+terms.join('|')+')','ig'));
    matches.forEach((v,i)=>part.append(i%2 ? node('mark',v) : v));
  }
  function card(n) {
    const isDraft=filter==='drafts';
    const item=node('article');
    const head=node('div',null,'caption');
    const name=n.title || (n.body || n.quote || n.source || '未命名草稿').slice(0,70);
    if (!isDraft) {
      const cb=node('input');
      cb.type='checkbox';cb.checked=selected.has(n.id);cb.setAttribute('aria-label','选择 '+name);
      cb.onchange=()=>{cb.checked?selected.add(n.id):selected.delete(n.id);bar()};
      head.append(cb);
    }
    const title=node('h3');highlight(title,name);head.append(title);
    if (filter!=='trash') head.append(button(isDraft?'继续写':'编辑',()=>edit(n,isDraft)));
    item.append(head);
    if (n.quote && n.quote!==name) {const q=node('blockquote');highlight(q,n.quote);item.append(q)}
    if (n.body && n.body!==name) {const p=node('p');highlight(p,n.body);item.append(p)}
    const meta=node('div',null,'meta');
    meta.append(node('span',folderName(n.folder)));
    if (!isDraft) for (const t of n.tags) meta.append(button('#'+t,()=>choose('tag',C.fold(t))));
    if (n.url) {
      const link=node('a',new URL(n.url).hostname+' ↗');
      link.href=n.url;link.target='_blank';link.rel='noopener noreferrer';link.title=n.source || n.url;
      meta.append(link);
    }
    if ([n.body,n.quote].some(v=>v!==name && (v.length>55 || v.split('\n').length>2))) meta.append(button('展开',e=>{
      e.currentTarget.textContent=item.classList.toggle('expanded')?'收起':'展开';
    }));
    meta.append(node('time',new Date(n.updated).toLocaleString('zh-CN',{dateStyle:'medium',timeStyle:'short'})));
    item.append(meta);
    $('list').append(item);
  }
  function edit(n,isDraft=false) {
    const draft=isDraft?n:n && db.drafts.find(d=>d.parent===n.id);
    $('dialog-title').textContent=draft?'继续编辑草稿':n?'编辑笔记':'新建笔记';
    const folder=filter.startsWith('folder:')?filter.slice(7):'';
    editor=mount($('edit'),{folders:db.folders,draft,note:isDraft?null:n,page:{folder},
      onSaved:async saved=>{
        modal.close();await reload();
        if (isDraft || !n) choose(saved.folder?'folder:'+saved.folder:'inbox');
        tell('已保存至「'+folderName(saved.folder)+'」');
      },
      onClose:()=>{modal.close();reload()}
    });
    modal.showModal();editor.focus();
  }
  async function close() {
    if (editor?.busy()) return;
    try {await editor.flush();modal.close();await reload()}
    catch(e) {alert(e.message)}
  }
  async function reload() {
    try {
      db=await send({type:'read'});
      if (filter.startsWith('folder:') && !db.folders.some(f=>'folder:'+f.id===filter)) filter='all';
      render();
    } catch(e) {fail(e)}
  }
  $('backup').onclick=async()=>{
    try {
      const data=C.exportData(await send({type:'read'}));
      const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
      const link=node('a');
      link.href=url;link.download='pipebox-'+data.exportedAt.slice(0,10)+'.json';
      link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
      tell('已发起下载，含草稿和回收站。备份为明文，请妥善保管。');
    } catch(e) {fail(e)}
  };
  $('import').onclick=()=>$('upload').click();
  $('upload').onchange=async e=>{
    const file=e.target.files[0];e.target.value='';
    if (!file) return;
    try {
      const data=JSON.parse(await file.text());
      const expected=C.previewImport(db,data);
      const summary=r=>'导入 '+r.added+' 条，跳过 '+r.skipped+' 条重复记录。收藏夹新增 '+
        r.foldersAdded.length+' 个，复用 '+r.foldersReused+' 个，跳过 '+r.foldersSkipped+' 个。';
      const names=expected.foldersAdded.slice(0,8).join('、')+(expected.foldersAdded.length>8?'…':'');
      if (!confirm('备份含 '+data.notes.length+' 条笔记、'+data.drafts.length+' 条草稿。'+
          summary(expected)+(names?'新增收藏夹为「'+names+'」。':'')+
          '草稿会独立保存。确认导入？')) return;
      const report=await send({type:'import',data,expected});
      await reload();choose('all');
      tell(summary(report));
    } catch(e) {tell('未导入 · '+e.message,true)}
  };
  $('new').onclick=()=>edit();
  $('close').onclick=close;
  modal.oncancel=e=>{e.preventDefault();close()};
  $('query').oninput=()=>{clean();render()};
  $('sort').onchange=()=>{clean();render()};
  $('more').onclick=()=>{limit+=50;render()};
  window.addEventListener('focus',()=>{if (!modal.open) reload()});
  reload();
})();
