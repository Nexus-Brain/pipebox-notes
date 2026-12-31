importScripts('core.js');
const core = globalThis.PipeboxCore;
const store = chrome.storage.local;
const library = chrome.runtime.getURL('library.html');
const openLibrary = () => chrome.tabs.create({url:library});

async function toggle(tab) {
  if (!tab?.id || !core.safeUrl(tab.url)) return openLibrary();
  try {
    await chrome.scripting.executeScript({
      target: {tabId:tab.id},
      files:['core.js','editor.js','panel.js']
    });
  } catch (error) {
    console.warn('当前页面无法插入笔记栏',error);
    await openLibrary();
  }
}
chrome.action.onClicked.addListener(toggle);
chrome.commands.onCommand.addListener(command => {
  if (command === 'library') openLibrary();
});

async function dispatch(cmd, sender) {
  if (sender.id !== chrome.runtime.id) throw Error('未知来源');
  const fromLibrary = sender.url === library;
  if (!fromLibrary && !['panel','layout','open','draft','commit','discard','folder'].includes(cmd.type))
    throw Error('请在知识库操作');
  if (cmd.type === 'open') { await openLibrary(); return; }
  if (cmd.type === 'layout') { await store.set({layout:cmd.value}); return; }
  if (cmd.type === 'panel') {
    const {layout,folders,drafts} = await store.get({layout:{},folders:[],drafts:[]});
    const draft = drafts.filter(d => !d.parent && d.url === cmd.url)
      .sort((a,b) => b.updated-a.updated)[0];
    return {layout,folders,draft};
  }
  if (cmd.type === 'read') return store.get(core.empty());
  const fast = ['draft','discard','folder'].includes(cmd.type);
  const db = await store.get(fast ? {folders:[], drafts:[]} : core.empty());
  const value = core.apply(db,cmd);
  if (cmd.type === 'folder') await store.set({folders:db.folders});
  else if (fast) await store.set({drafts:db.drafts});
  else await store.set(db);
  return value;
}
// Chrome events can overlap. Keep each read, decision and atomic write together.
let tail = store.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
chrome.runtime.onMessage.addListener((cmd,sender,reply) => {
  const result = tail.then(() => dispatch(cmd,sender));
  tail = result.catch(() => {});
  result.then(value => reply({ok:true,value}),error => reply({ok:false,error:error.message,code:error.code}));
  return true;
});
