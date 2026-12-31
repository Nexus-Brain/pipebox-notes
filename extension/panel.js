(() => {
  if (globalThis.__pbToggle) { globalThis.__pbToggle(); return; }
  const C=globalThis.PipeboxCore;
  const {send,node,button,mount,css,notice}=globalThis.PipeboxUI;
  const host=node('div');
  host.setAttribute('data-pipebox','');
  const root=host.attachShadow({mode:'closed'});
  const style = new CSSStyleSheet();
  style.replaceSync(css + [
    ':host{all:initial!important;display:block!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;color-scheme:light!important}',
    '.box,.tab{pointer-events:auto;position:fixed;direction:ltr;font:14px/1.55 system-ui,"Microsoft YaHei",sans-serif;color:#1b3026;background:white;box-shadow:0 10px 44px #1735232b;border:1px solid #d9e1da}',
    '.box{display:flex;flex-direction:column}.box.float{border-radius:14px;overflow:hidden}.tab{top:40%;right:0;border-radius:12px 0 0 12px;padding:15px 9px;color:#166748;font-weight:600;writing-mode:vertical-lr;letter-spacing:3px}',
    '.head,.head b{display:flex;align-items:center;gap:6px}.head{user-select:none;background:#f5f8f4;touch-action:none;padding:10px;border-bottom:1px solid #e3ebe3;cursor:grab;flex-wrap:wrap}',
    '.head b{color:#166748;margin-right:auto;font-size:16px}.head select,.head button{font-size:13px;padding:6px}.head .minus{font-size:18px;line-height:1;width:30px;height:33px}',
    '.content{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain}.edge{position:absolute;top:0;bottom:0;width:10px;padding:0;background:transparent;border:none;cursor:ew-resize;touch-action:none;z-index:2}',
    '.edge:before{content:"";height:46px;width:4px;border-radius:6px;background:#aebeb0}.edge:hover:before{background:#166748}',
    '.alert{font-size:13px;padding:8px 18px;background:#e6f5e9;color:#165335}.alert:empty{display:none}[hidden]{display:none!important}'
  ].join(''));
  root.adoptedStyleSheets=[style];
  let layout={}, editor, url, base, folders=[], loading=false;
  const box=node('section',null,'box');
  box.setAttribute('aria-label','Pipebox 笔记');
  const head=node('div',null,'head');
  const mode=node('select');
  mode.setAttribute('aria-label','停靠位置');
  for (const [k,v] of [['right','靠右'],['left','靠左'],['float','悬浮']]) mode.add(new Option(v,k));
  const status=node('div',null,'alert');
  status.setAttribute('role','status');
  const area=node('div',null,'content');
  const edge=button('',null,'edge');
  edge.setAttribute('aria-label','拖动或按左右箭头调整宽度，双击重置');
  const tab=button('笔记',()=>show(),'tab');
  tab.onmousedown=e=>e.preventDefault(); // Keep the page selection until show() reads it.
  const minimize=button('−',collapse,'minus');
  minimize.setAttribute('aria-label','收起');
  const brand=node('b','⠿ Pipebox');
  brand.title='拖动标题栏可悬浮';
  const close=button('×',async()=>{
    if (loading || editor?.busy()) return;
    try {
      await editor?.flush();
      box.hidden=tab.hidden=true;
      host.remove();
      window.removeEventListener('resize',draw);
      delete globalThis.__pbToggle;
    } catch(e) {showError(e)}
  },'minus');
  close.setAttribute('aria-label','关闭面板');
  head.append(brand,mode,button('知识库',()=>send({type:'open'}).catch(showError)),minimize,close);
  box.append(head,status,area,edge);
  box.hidden=tab.hidden=true;
  root.append(box,tab);
  document.documentElement.append(host);
  function showError(e) {notice(status,e.message,true)}
  function rect() {return C.bounds(layout,innerWidth,innerHeight)}
  function draw() {
    const r=rect();
    mode.value=r.mode;
    box.classList.toggle('float',r.mode==='float');
    secondEdge.hidden=r.mode!=='float';
    for (const k of ['left','top','width','height']) box.style[k]=r[k]+'px';
    edge.style.left=r.mode==='left'?'auto':'0';
    edge.style.right=r.mode==='left'?'0':'auto';
    tab.style.left=r.mode==='left'?'0':'auto';
    tab.style.right=r.mode==='left'?'auto':'0';
  }
  function persist() {send({type:'layout',value:layout}).catch(showError)}
  function fresh(draft, page=base) {
    area.oninput=()=>notice(status,'');
    editor=mount(area,{folders,draft,page,
      onClose:()=>{fresh(null,{...base,quote:''});notice(status,'草稿已放弃')},
      onSaved:()=>{fresh(null,{...base,quote:''});notice(status,'已保存到知识库')}}
    );
    area.scrollTop=0;
  }
  async function show() {
    if (loading) return;
    loading=true;
    const next=C.safeUrl(location.href);
    const selection=window.getSelection()?.toString().trim() || '';
    box.hidden=false;tab.hidden=true;draw();
    try {
      if (!editor || next!==url || !editor.hasDraft()) {
        if (editor) await editor.flush();
        const result=await send({type:'panel',url:next});
        if (!editor || next!==url) layout=result.layout;
        folders=result.folders;url=next;
        base={url,source:document.title,quote:selection};
        fresh(result.draft);
        notice(status,result.draft && selection?'先恢复了已有草稿，未覆盖原文':'');
      } else {
        const result=await send({type:'panel',url:next});
        folders=result.folders;
        if (selection) notice(status,'已保留当前草稿，未覆盖原文');
        const picker=area.querySelector('select');
        globalThis.PipeboxUI.options(picker,folders,picker.value);
      }
      draw();
      editor.focus();
    } catch (e) {showError(e)}
    finally {loading=false}
  }
  async function collapse() {
    if (loading || editor?.busy()) return;
    try {
      await editor?.flush();
      box.hidden=true;tab.hidden=false;
    } catch(e) {showError(e)}
  }
  globalThis.__pbToggle=()=>{
    if (!host.isConnected) document.documentElement.append(host);
    if (!tab.hidden) return show();
    if (box.hidden) return show();
    return collapse();
  };
  const secondEdge=button('',null,'edge');
  secondEdge.setAttribute('aria-label','从右侧调整悬浮窗宽度');
  secondEdge.style.right='0';
  box.append(secondEdge);
  mode.onchange=()=>{layout.mode=mode.value;draw();persist()};
  edge.ondblclick=()=>{layout.width=388;draw();persist()};
  function resize(r,dx) {
    const w=clampWidth(r.width+(r.mode==='left'?dx:-dx), r.mode==='float'?r.left+r.width:innerWidth);
    layout.width=w;
    if (r.mode==='float') layout.x=r.left+r.width-w;
    draw();
  }
  function clampWidth(w,limit) {return Math.min(850,limit,Math.max(288,w))}
  edge.onkeydown=e=>{
    if (['ArrowLeft','ArrowRight'].includes(e.key)) {
      e.preventDefault();
      resize(rect(),e.key==='ArrowLeft'?-16:16);persist();
    }
  };
  function drag(e) {
    if (e.button!==0 || (e.currentTarget===head && e.target.closest('button,select'))) return;
    const target=e.currentTarget,r=rect();
    target.setPointerCapture(e.pointerId);
    target.onpointermove=ev=>{
      const dx=ev.clientX-e.clientX,dy=ev.clientY-e.clientY;
      if (target===secondEdge) {
        layout.x=r.left;
        layout.width=clampWidth(r.width+dx,innerWidth-r.left);
        draw();
      } else if (target===edge) resize(r,dx);
      else if (Math.abs(dx)+Math.abs(dy)>3) {
        layout={...layout,mode:'float',x:r.left+dx,y:Math.min(r.top,innerHeight-60)+dy};
        draw();
      }
    };
    target.onlostpointercapture=()=>{target.onpointermove=null;persist()};
  }
  secondEdge.onkeydown=e=>{
    if (!['ArrowLeft','ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const r=rect();
    layout.x=r.left;
    layout.width=clampWidth(r.width+(e.key==='ArrowLeft'?-16:16),innerWidth-r.left);
    draw();persist();
  };
  head.onpointerdown=edge.onpointerdown=secondEdge.onpointerdown=drag;
  window.addEventListener('resize',draw);
  root.addEventListener('keydown',e=>e.stopPropagation());
  show();
})();
