const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
require('../extension/core.js');
const C = globalThis.PipeboxCore;

function add(db,data={}) {
  const id=C.uid();
  const rev=C.apply(db,{type:'draft',id,rev:0,data:{body:'笔记',...data}});
  return C.apply(db,{type:'commit',id,rev});
}
test('manifest lists existing resources and no always-on site access',()=>{
  const root=path.join(__dirname,'../extension');
  const m=JSON.parse(fs.readFileSync(path.join(root,'manifest.json')));
  assert.equal(m.manifest_version,3);
  assert(!m.host_permissions && !m.content_scripts);
  for(const file of [m.options_page,m.background.service_worker,'panel.js','editor.js','core.js','library.css','library.js'])
    assert(fs.existsSync(path.join(root,file)));
});
test('body, code and URL fragments never create tags',()=>{
  const n=add(C.empty(),{body:'#1 #root # /a#123，### 标题',quote:'#网页',url:'https://example.org/#abc'});
  assert.deepEqual(n.tags,[]);assert(n.body.includes('#root'));
});
test('explicit tags normalize Chinese separators, width, case, duplicates and hierarchy',()=>{
  assert.deepEqual(C.tags(' #AI,ＡＩ，ai 选鞋 #运动/步行#；选鞋'),['AI','选鞋','运动/步行']);
  assert.throws(()=>C.tags('a#b'));
});
test('search includes body, title, quote, metadata, exact tag and safe site suffix',()=>{
  const n=add(C.empty(),{title:'记录',quote:'脚趾',body:'试鞋',tagText:'运动 AI',url:'https://m.test.example/post',source:'小站'});
  assert(C.matches(n,'脚趾 记录 试鞋 小站 #ai site:test.example'));
  assert(!C.matches(n,'#a'));assert(!C.matches(n,'site:est.example'));
  assert(C.matches(n,'post'));assert(!C.matches(n,'文档'));
});
test('URL credentials, script and other non-web protocols are not kept',()=>{
  assert.equal(C.safeUrl('https://user:demo@example.com/'),'https://example.com/');
  for(const url of ['javascript:alert(1)','file:///test','data:text/plain,1','bad']) assert.equal(C.safeUrl(url),'');
});
test('layout bounds floating and docked panels on every viewport',()=>{
  for(const w of [200,288,430,1360])
    for(const h of [260,790])
      for(const mode of ['left','right','float'])
        for(const width of [45,360,1100]){
          const r=C.bounds({mode,width,x:1720,y:-3},w,h);
          assert(r.width<=w && r.width<=850 && r.left>=0 && r.left+r.width<=w);
          assert(r.top>=0 && r.top+r.height<=h);
          if(mode==='right') assert.equal(r.left+r.width,w);
          if(mode==='left') assert.equal(r.left,0);
        }
});
test('draft revisions reject stale saves and repeated commit',()=>{
  const db=C.empty(), id=C.uid(),cmd={type:'draft',data:{body:'旧'},id,rev:0};
  const first=C.apply(db,cmd);
  const rev=C.apply(db,{...cmd,data:{body:'新'},rev:first});
  assert.notEqual(rev,first);
  assert.throws(()=>C.apply(db,cmd));
  const commit={type:'commit',id,rev};
  assert.equal(C.apply(db,commit).body,'新');
  assert.throws(()=>C.apply(db,commit));assert.equal(db.drafts.length,0);
});
test('empty or invalid input never deletes its draft',()=>{
  const db=C.empty(),id=C.uid();
  const rev=C.apply(db,{type:'draft',data:{},id,rev:0});
  assert.throws(()=>C.apply(db,{type:'commit',id,rev}));
  assert.equal(db.drafts.length,1);
  C.apply(db,{type:'discard',id,rev});
  assert(!db.drafts.length);
});
test('concurrent edit detects changed note and permits a separate copy',()=>{
  const db=C.empty(), n=add(db),id=C.uid();
  const rev=C.apply(db,{type:'draft',id,rev:0,parent:n.id,parentRev:n.rev,data:{body:'我的修改'}});
  C.apply(db,{type:'batch',action:'add',ids:[n.id],labels:'重要'});
  const cmd={type:'commit',id,rev};
  assert.throws(()=>C.apply(db,cmd));
  C.apply(db,{...cmd,asCopy:true});
  assert.equal(db.notes.length,2);assert.deepEqual(db.notes[0].tags,['重要']);
});
test('folder lifecycle keeps notes, rejects duplicate names and handles removal',()=>{
  const db=C.empty(),id=C.apply(db,{type:'folder',name:'Dev'});
  assert.throws(()=>C.apply(db,{type:'folder',name:'dev'}));
  const n=add(db,{folder:id});
  C.apply(db,{type:'folder',name:'开发',id});assert.equal(db.folders[0].name,'开发');
  C.apply(db,{type:'removeFolder',id});assert.equal(n.folder,'');assert.equal(db.notes.length,1);
});
test('327 records: move, tag, untag, trash, restore and search',()=>{
  const db=C.empty(),folder=C.apply(db,{type:'folder',name:'生活'});
  const ids=Array.from({length:327},(_,i)=>add(db,{title:'案例 '+i}).id);
  const batch=(action,other)=>C.apply(db,{type:'batch',action,ids,...other});
  batch('move',{folder});batch('add',{labels:'AI,运动'});batch('remove',{labels:'ai'});
  assert.equal(db.notes.filter(n=>n.folder===folder && C.matches(n,'#运动 案例') && !C.matches(n,'#AI')).length,327);
  batch('trash');assert(db.notes.every(n=>n.trash));
  batch('restore');assert(db.notes.every(n=>!n.trash));
});
test('backup keeps folders, notes, trash and drafts. Import skips duplicate IDs',()=>{
  const db=C.empty(),folder=C.apply(db,{type:'folder',name:'技术'});
  const a=add(db,{folder,body:'草稿内容',tagText:'AI'});
  C.apply(db,{type:'batch',action:'trash',ids:[a.id]});
  C.apply(db,{type:'draft',id:C.uid(),rev:0,data:{body:'草稿'}});
  const backup=JSON.parse(JSON.stringify(C.exportData(db))),target=C.empty();
  const cmd={type:'import',data:backup};
  assert.deepEqual(C.apply(target,cmd),{added:2,skipped:0,foldersAdded:['技术'],foldersReused:0,foldersSkipped:0,folderPlan:[[folder,'new']]});
  assert.deepEqual(C.apply(target,cmd),{added:0,skipped:2,foldersAdded:[],foldersReused:1,foldersSkipped:0,folderPlan:[[folder,'reuse',folder]]});
  assert(target.notes[0].trash);assert.equal(target.drafts[0].body,'草稿');
  assert.equal(target.notes[0].folder,target.folders[0].id);
});
test('invalid or unsupported backup rejected in full, active data unchanged',()=>{
  const db=C.empty();add(db);const initial=structuredClone(db);
  const dirty=structuredClone(C.exportData(db));dirty.notes[0].url='javascript:1';
  for(const data of [dirty, [],{format:'other'}, {format:'pipebox-local',version:2}])
    assert.throws(()=>C.apply(db,{type:'import',data}));
  assert.deepEqual(db,initial);
});
test('worker serializes 25 parallel writes, guards messages and recovers from write failure',async()=>{
  const data={};let listener;let fail=false;
  const chrome={storage:{local:{
    setAccessLevel:async()=>{},get:async defaults=>structuredClone({...defaults,...data}),
    set:async values=>{await new Promise(r=>setTimeout(r,1));if(fail)throw Error('存储空间不足');Object.assign(data,structuredClone(values))}
  }},runtime:{getURL:s=>'chrome-extension://local/'+s,id:'local',onMessage:{addListener:fn=>{listener=fn}}},
  action:{onClicked:{addListener(){}}},commands:{onCommand:{addListener(){}}}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../extension/background.js'),'utf8'),{importScripts(){},PipeboxCore:C,chrome});
  const send=(cmd,src='https://example.org/')=>new Promise(resolve=>listener(cmd,{id:'local',url:src},resolve));
  const results=await Promise.all(Array.from({length:25},(_,i)=>send({type:'folder',name:String(i)})));
  assert(results.every(r=>r.ok));assert.equal(data.folders.length,25);
  assert(!(await send({type:'read'})).ok);
  assert((await send({type:'read'},chrome.runtime.getURL('library.html'))).ok);
  fail=true;assert(!(await send({type:'folder',name:'no'})).ok);assert.equal(data.folders.length,25);
  fail=false;assert((await send({type:'folder',name:'yes'})).ok);
});
test('renaming can merge tags and deletion keeps the underlying notes',()=>{
  const db=C.empty();
  const n=add(db,{tagText:'AI 人工智能',body:'一段内容'});
  const other=add(db,{tagText:'AI'});
  C.apply(db,{type:'batch',ids:[other.id],action:'trash'});
  assert.equal(C.apply(db,{type:'tag',key:'ai',name:'人工智能'}),1);
  assert.deepEqual(n.tags,['人工智能']);
  C.apply(db,{type:'tag',key:'人工智能',remove:true});
  assert.deepEqual(n.tags,[]);assert.equal(n.body,'一段内容');
  assert.deepEqual(other.tags,['AI']);
});
test('folder name conflicts during backup merge do not misfile existing notes',()=>{
  const origin=C.empty(),id=C.apply(origin,{type:'folder',name:'工作'});
  add(origin,{folder:id});
  const target=C.empty();target.folders.push({id,name:'生活'});
  C.apply(target,{type:'import',data:C.exportData(origin)});
  assert.equal(target.folders[0].name,'生活');
  assert.equal(target.folders[1].name,'工作');
  assert.equal(target.notes[0].folder,target.folders[1].id);
});
test('technical tag names round-trip through search, batch editing and JSON',()=>{
  const db=C.empty();
  const n=add(db,{tagText:'C# F# C #C# c# F C++ #运动/步行#'});
  assert.deepEqual(n.tags,['C#','F#','C','F','C++','运动/步行']);
  C.apply(db,{type:'batch',action:'remove',ids:[n.id],labels:'C'});
  assert(C.matches(n,'#C# #f#'));
  assert(!C.matches(n,'#C'));
  assert.deepEqual(C.validateBackup(C.exportData(db)).notes[0].tags,n.tags);
});
test('import preview preserves renamed folders and skips stale empty copies',()=>{
  const db=C.empty();
  const id=C.apply(db,{type:'folder',name:'工作'});
  add(db,{folder:id});
  const data=structuredClone(C.exportData(db));
  C.apply(db,{type:'folder',name:'2026 工作',id});
  const current=structuredClone(db);
  const expected=C.previewImport(db,data);
  assert.deepEqual(expected,{added:0,skipped:1,foldersAdded:[],foldersReused:0,foldersSkipped:1,folderPlan:[[id,'skip']]});
  assert.deepEqual(C.apply(db,{type:'import',data,expected}),expected);
  assert.deepEqual(db,current);
  C.apply(db,{type:'removeFolder',id});
  C.apply(db,{type:'import',data});
  assert.equal(db.folders.length,0);
  assert.equal(db.notes[0].folder,'');
});
test('import preview covers empty folders, same-name reuse, remapping and changed plans',()=>{
  const db=C.empty(), source=C.empty();
  C.apply(source,{type:'folder',name:'空目录'});
  const id=C.apply(source,{type:'folder',name:'学习'});
  add(source,{folder:id});
  const data=C.exportData(source);
  const expected=C.previewImport(db,data);
  assert.deepEqual(expected.foldersAdded,['空目录','学习']);
  assert.deepEqual(db,C.empty());
  const local=C.apply(db,{type:'folder',name:'学习'});
  assert.throws(()=>C.apply(db,{type:'import',data,expected}),/重新确认/);
  assert.equal(db.notes.length,0);
  assert.equal(db.folders.length,1);
  const plan=C.previewImport(db,data);
  assert.deepEqual(plan.foldersAdded,['空目录']);
  assert.equal(plan.foldersReused,1);
  C.apply(db,{type:'import',data,expected:plan});
  assert.equal(db.notes[0].folder,local);
});
test('invalid import timestamps, blank notes and malformed tags fail without partial writes',()=>{
  const source=C.empty();add(source);add(source);
  const backup=C.exportData(source);
  const dest=C.empty();add(dest);
  const before=structuredClone(dest);
  for (const bad of [{created:-1},{created:8640000000000001},{updated:0},
    {title:'  ',quote:'',body:'',url:''},{tags:['C# C']},{tags:['A','a']}]){
    const data=structuredClone(backup);
    Object.assign(data.notes[1],bad);
    assert.throws(()=>C.apply(dest,{type:'import',data}));
    assert.deepEqual(dest,before);
  }
});
test('restored draft retains its ID and rejects stale edit, discard and commit',()=>{
  const db=C.empty(), id=C.uid();
  const first=C.apply(db,{type:'draft',id,rev:0,data:{body:'初稿'}});
  const last=C.apply(db,{type:'draft',id,rev:first,data:{body:'重要更改'}});
  const data=structuredClone(C.exportData(db));
  C.apply(db,{type:'discard',id,rev:last});
  C.apply(db,{type:'import',data});
  const recovered=structuredClone(db);
  for (const rev of [first,last,1]) {
    for (const type of ['draft','discard','commit']) {
      assert.throws(()=>C.apply(db,{type,id,rev,data:{body:'旧内容'}}),{code:'DRAFT_CONFLICT'});
      assert.deepEqual(db,recovered);
    }
  }
  assert.equal(C.apply(db,{type:'import',data}).skipped,1);
  const note=C.apply(db,{type:'commit',id,rev:db.drafts[0].rev});
  assert.equal(note.body,'重要更改');
});
test('a changed folder ID requires new import confirmation even if counts match',()=>{
  const source=C.empty(), db=C.empty(), name='工作';
  const folder=C.apply(source,{type:'folder',name});
  add(source,{folder});
  const old=C.apply(db,{type:'folder',name});
  const data=C.exportData(source), expected=C.previewImport(db,data);
  C.apply(db,{type:'folder',id:old,name:'归档'});
  const current=C.apply(db,{type:'folder',name});
  const before=structuredClone(db);
  assert.throws(()=>C.apply(db,{type:'import',data,expected}),/重新确认/);
  assert.deepEqual(db,before);
  C.apply(db,{type:'import',data,expected:C.previewImport(db,data)});
  assert.equal(db.notes[0].folder,current);
});
