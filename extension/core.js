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
      const value = s.replace(/^#+|#+$/g, '');
      if (!value) continue;
      requireValue(value.length <= 48 && !/[#\u0000-\u001f]/u.test(value),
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
    function restore(item, draft) {
      for (const k of ['title','quote','body','source','folder','url'])
        requireValue(typeof item[k] === 'string');
      requireValue(usable(data,item.folder) && (!item.url || safeUrl(item.url)));
      requireValue(Number.isSafeInteger(item.updated) && item.updated > 0 && item.updated < 8640000000000000);
      const base = {id:item.id, ...fields(item), updated:item.updated, rev:1};
      if (draft) {
        requireValue(typeof item.tagText === 'string');
        return {...base, parent:'', parentRev:0};
      }
      delete base.tagText;
      requireValue(Array.isArray(item.tags) && item.tags.every(t => typeof t === 'string') &&
        typeof item.trash === 'boolean' && Number.isSafeInteger(item.created));
      return {...base,tags:tags(item.tags),trash:item.trash,created:item.created};
    }
    return {folders,notes:data.notes.map(n => restore(n,false)),drafts:data.drafts.map(d => restore(d,true))};
  }
  function merge(db, data) {
    const from = validateBackup(data);
    const ids = new Map([['','']]);
    for (const f of from.folders) {
      const existing = db.folders.find(x => fold(f.name) === fold(x.name));
      if (!existing && db.folders.some(x => x.id === f.id)) {
        const old = f.id;
        f.id = uid();
        ids.set(old,f.id);
      } else ids.set(f.id,existing?.id || f.id);
      if (!existing) db.folders.push(f);
    }
    const report = {added:0,skipped:0};
    for (const key of ['notes','drafts']) {
      const seen = new Set(db[key].map(n => n.id));
      for (const n of from[key]) {
        if (seen.has(n.id)) { report.skipped++; continue; }
        db[key].push({...n,folder:ids.get(n.folder)});
        report.added++;
      }
    }
    return report;
  }
  function exportData(db) {
    return {format:'pipebox-local',version:1,exportedAt:new Date().toISOString(),...db};
  }
  // Mutate only a private snapshot. The caller persists it in a single storage.set on success.
  function apply(db, cmd) {
    const now = Date.now();
    const draft = db.drafts.find(d => d.id === cmd.id);
    const checkDraft = () => requireValue((draft?.rev || 0) === cmd.rev,
      '草稿已在别处更改。请复制当前内容后重新打开。');
    switch (cmd.type) {
      case 'draft': {
        checkDraft();
        const data = fields(cmd.data);
        requireValue(usable(db,data.folder),'收藏夹已更改，请重新选择');
        const next = {...data,id:cmd.id,rev:cmd.rev+1,updated:now,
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
          if (item.folder === cmd.id) { item.folder=''; item.rev++; }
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
      case 'import': return merge(db,cmd.data);
      default: throw Error('未知操作');
    }
  }
  globalThis.PipeboxCore = {empty, apply, tags, matches, bounds, safeUrl, fold, uid, exportData, validateBackup};
})();
