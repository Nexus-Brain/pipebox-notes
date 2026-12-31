// Shared by the service worker, injected panel, library and Node tests.
(() => {
  'use strict';
  const uid = () => crypto.randomUUID?.() ||
    Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2,'0')).join('');
  const fold = s => s.normalize('NFKC').toLowerCase();
  const plain = s => typeof s === 'string' ? s : '';
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
  const empty = () => ({folders: [], notes: [], drafts: []});
  function requireValue(condition, reason = '备份格式不正确') {
    if (!condition) throw Error(reason);
  }
  function safeUrl(input) {
    try {
      const url = new URL(input);
      if (!['http:', 'https:'].includes(url.protocol)) return '';
      url.username = url.password = '';
      return url.href;
    } catch { return ''; }
  }
  function tags(input) {
    const list = Array.isArray(input) ? input.join(' ') : plain(input);
    const unique = new Map();
    for (const s of list.normalize('NFKC').split(/[\s,，、;；]+/u)) {
      // A leading # introduces a tag. A terminal sharp can be part of a
      // language name, including #C# and F#. Keep paired #主题# compatible.
      let value = s.replace(/^#+/g, '');
      if (s.startsWith('#') && !/^[A-Za-z]#$/.test(value)) value = value.replace(/#+$/g, '');
      if (!value) continue;
      requireValue(value.length <= 48 && !/#.|[\u0000-\u001f]/u.test(value),
        '每个标签限 48 字符，标签中间不能有 #');
      if (!unique.has(fold(value))) unique.set(fold(value), value);
    }
    return [...unique.values()];
  }
  function matches(note, query) {
    const haystack = fold([note.title, note.quote, note.body, note.url, note.source,
      ...note.tags].join(' '));
    return fold(query).trim().split(/\s+/).every(term => {
      if (term.startsWith('#')) return note.tags.some(t => fold(t) === term.slice(1));
      if (term.startsWith('site:')) {
        if (!note.url) return false;
        const domain = term.slice(5);
        const host = new URL(note.url).hostname;
        return host === domain || host.endsWith('.' + domain);
      }
      return haystack.includes(term);
    });
  }
  function bounds(settings = {}, w, h) {
    const mode = ['left','right','float'].includes(settings.mode) ? settings.mode : 'right';
    const width = clamp(Math.round(settings.width || 388), Math.min(288,w), Math.min(850,w));
    const height = mode === 'float' ? Math.min(h, Math.max(320, Math.round(settings.height || 700))) : h;
    const left = mode === 'float' ? clamp(settings.x ?? w-width-24, 0, w-width)
      : mode === 'left' ? 0 : w - width;
    const top = mode === 'float' ? clamp(settings.y ?? 32, 0, h-height) : 0;
    return {mode, left, top, width, height};
  }
  function fields(data) {
    return {
      title: plain(data.title), body: plain(data.body), quote: plain(data.quote),
      source: plain(data.source), url: safeUrl(data.url),
      folder: plain(data.folder), tagText: plain(data.tagText)
    };
  }
  const usable = (db, id) => !id || db.folders.some(f => f.id === id);
  const uniqueIds = list => new Set(list.map(x => x.id)).size === list.length;
  const validTime = ms => Number.isSafeInteger(ms) && ms > 0 && ms < 8640000000000000;
  function validateBackup(data) {
    requireValue(data?.format === 'pipebox-local' && data.version === 1,
      '只支持 Pipebox 本地版 v1 JSON 备份');
    for (const k of ['notes','folders','drafts']) {
      requireValue(Array.isArray(data[k]));
      for (const item of data[k]) {
        requireValue(/^[\w-]{1,80}$/.test(plain(item?.id)));
      }
      requireValue(uniqueIds(data[k]));
    }
    const folders = data.folders.map(({id, name}) => {
      requireValue(plain(name).trim() && name.length <= 48);
      return {id,name:name.trim()};
    });
    requireValue(new Set(folders.map(f=>fold(f.name))).size===folders.length,'备份含有重名收藏夹');
    function restore(item, draft) {
      for (const k of ['title','quote','body','source','folder','url'])
        requireValue(typeof item[k] === 'string');
      requireValue(usable(data,item.folder) && (!item.url || safeUrl(item.url)));
      requireValue(validTime(item.updated),'备份中存在无效修改时间');
      const base = {id:item.id, ...fields(item), updated:item.updated, rev:1};
      if (draft) {
        requireValue(typeof item.tagText === 'string');
        // Keep the durable ID for backup deduplication. A restored copy
        // must never accept an editor's revision from before the restore.
        return {...base,rev:uid(),parent:'',parentRev:0};
      }
      delete base.tagText;
      requireValue(Array.isArray(item.tags) && item.tags.every(t => typeof t === 'string') &&
        typeof item.trash === 'boolean' && validTime(item.created));
      requireValue(base.title.trim() || base.body.trim() || base.quote.trim() || base.url,
        '备份中存在没有标题、摘录、想法和网址的空笔记');
      const labels=tags(item.tags);
      requireValue(labels.length===item.tags.length && labels.every((t,i)=>t===item.tags[i]),
        '备份标签存在重复或不符合格式');

      return {...base,tags:labels,trash:item.trash,created:item.created};
    }
    return {folders,notes:data.notes.map(n => restore(n,false)),drafts:data.drafts.map(d => restore(d,true))};
  }
  // Plan all changes before writing. Folder conflicts matter only for new records.
  function importPlan(db, data) {
    const from=validateBackup(data);
    const changes=empty();
    const report={added:0, skipped:0, foldersAdded:[], foldersReused:0, foldersSkipped:0, folderPlan:[]};
    const references=new Set(), incoming=new Set();
    for (const key of ['notes','drafts']) {
      const seen=new Set(db[key].map(n=>n.id));
      for (const n of from[key]) {
        references.add(n.folder);
        if (seen.has(n.id)) { report.skipped++; continue; }
        incoming.add(n.folder);
        changes[key].push(n);
        report.added++;
      }
    }
    const ids=new Map([['','']]);
    const names=new Map(db.folders.map(f=>[fold(f.name),f.id]));
    const existingIds=new Set(db.folders.map(f=>f.id));
    for (const f of from.folders) {
      const byName=names.get(fold(f.name));
      if (byName) {
        ids.set(f.id,byName);
        report.folderPlan.push([f.id,'reuse',byName]);
        report.foldersReused++;
      } else if (!incoming.has(f.id) && (references.has(f.id) || existingIds.has(f.id))) {
        // Do not recreate a renamed or removed folder just for skipped records.
        report.folderPlan.push([f.id,'skip']);
        report.foldersSkipped++;
      } else {
        const id=existingIds.has(f.id) ? uid() : f.id;
        report.folderPlan.push([f.id,id===f.id?'new':'remap']);
        ids.set(f.id,id);
        changes.folders.push({id,name:f.name});
        report.foldersAdded.push(f.name);
      }
    }
    for (const n of [...changes.notes,...changes.drafts]) n.folder=ids.get(n.folder);
    return {changes,report};
  }
  const previewImport=(db,data)=>importPlan(db,data).report;
  function merge(db,data,expected) {
    const {changes,report}=importPlan(db,data);
    if (expected) requireValue(
      Object.keys(report).every(key=>JSON.stringify(expected[key])===JSON.stringify(report[key])),
      '导入期间知识库已更改，请重新确认预览');
    for (const key of ['folders','notes','drafts']) db[key]=db[key].concat(changes[key]);
    return report;
  }
  function exportData(db) {
    return {format:'pipebox-local',version:1,exportedAt:new Date().toISOString(),...db};
  }
  // Mutate only a private snapshot. The caller persists it in a single storage.set on success.
  function apply(db, cmd) {
    const now = Date.now();
    const draft = db.drafts.find(d => d.id === cmd.id);
    function checkDraft() {
      if ((draft?.rev || 0) !== cmd.rev) {
        const error = Error('草稿已在别处保存或修改。请关闭后重新打开，或编辑后保留另一份。');
        error.code = 'DRAFT_CONFLICT';
        throw error;
      }
    }
    switch (cmd.type) {
      case 'draft': {
        const data = fields(cmd.data);
        if (!usable(db,data.folder)) {
          const error=Error('该收藏夹已移除');
          error.code='FOLDER_GONE';
          throw error;
        }
        checkDraft();
        const next = {...data,id:cmd.id,rev:uid(),updated:now,
          parent:plain(cmd.parent),parentRev:cmd.parentRev || 0};
        if (draft) Object.assign(draft,next); else db.drafts.push(next);
        return next.rev;
      }
      case 'discard':
        checkDraft();
        db.drafts = db.drafts.filter(d => d !== draft);
        return;
      case 'commit': {
        checkDraft();
        requireValue(draft,'草稿不存在');
        const {tagText,...data} = fields(draft);
        const parent = !cmd.asCopy && draft.parent;
        const saved = db.notes.find(n => n.id === parent);
        requireValue(!parent || (saved && !saved.trash && saved.rev === draft.parentRev),
          '原笔记已更新或已移入回收站，请另存为新笔记。');
        requireValue(data.title.trim() || data.body.trim() || data.quote.trim() || data.url,
          '请填写标题、摘录或想法');
        const title = data.title.trim() || (data.quote.trim() || data.body.trim() || data.source || data.url).slice(0,80);
        const note = {...data, title, tags:tags(tagText), id:saved?.id || uid(),
          created:saved?.created || now, updated:now, rev:(saved?.rev || 0)+1, trash:false};
        if (saved) Object.assign(saved,note); else db.notes.push(note);
        db.drafts = db.drafts.filter(d => d !== draft);
        return note;
      }
      case 'folder': {
        const name = plain(cmd.name).trim();
        requireValue(name && name.length <= 48,'收藏夹名称需为 1 至 48 字符');
        requireValue(!db.folders.some(f => fold(name) === fold(f.name) && f.id !== cmd.id),'收藏夹已存在');
        if (cmd.id) {
          const f = db.folders.find(f => f.id === cmd.id);
          requireValue(f,'收藏夹不存在');
          f.name = name;
          return f.id;
        }
        const f = {id:uid(),name};
        db.folders.push(f);
        return f.id;
      }
      case 'removeFolder':
        requireValue(cmd.id && usable(db,cmd.id),'收藏夹不存在');
        for (const item of [...db.notes,...db.drafts]) {
          // The content did not change. Open editors reconcile the removed
          // folder on their next write without forking an obsolete draft.
          if (item.folder === cmd.id) item.folder='';
        }
        db.folders = db.folders.filter(f => f.id !== cmd.id);
        return;
      case 'batch': {
        const ids = new Set(cmd.ids);
        const selected = db.notes.filter(n => ids.has(n.id));
        requireValue(selected.length && selected.length === ids.size,'请选择有效笔记');
        const labels = tags(cmd.labels);
        if (['add','remove'].includes(cmd.action)) requireValue(labels.length,'请填写标签');
        if (cmd.action === 'move') requireValue(usable(db,cmd.folder),'收藏夹不存在');
        for (const n of selected) {
          switch(cmd.action) {
            case 'add': n.tags = tags([...n.tags,...labels]); break;
            case 'remove': n.tags = n.tags.filter(t => !labels.map(fold).includes(fold(t))); break;
            case 'move': n.folder = cmd.folder; break;
            case 'trash': n.trash = true; break;
            case 'restore': n.trash = false; break;
            default: throw Error('未知批量操作');
          }
          n.updated = now;
          n.rev++;
        }
        return selected.length;
      }
      case 'tag': {
        const target = tags(cmd.name);
        requireValue(target.length === 1 || cmd.remove,'请填写单个有效标签');
        let count = 0;
        for (const n of db.notes) {
          if (n.trash || !n.tags.some(t => fold(t) === cmd.key)) continue;
          const next=n.tags.flatMap(t=>fold(t)===cmd.key?(cmd.remove?[]:target):[t]);
          n.tags=tags(next);
          n.rev++;
          n.updated=now;
          count++;
        }
        return count;
      }
      case 'import': return merge(db,cmd.data,cmd.expected);
      default: throw Error('未知操作');
    }
  }
  globalThis.PipeboxCore = {empty, apply, tags, matches, bounds, safeUrl, fold, uid, exportData, validateBackup, previewImport};
})();
