// Route Lab: the page. Routes live in the artifact's database (one document per route), so they
// are there on any device and Claude can bring them back into custom/src/autonomous.cpp.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const state = {
    robot: null, field: null, seeds: [], routes: [], currentId: null, draft: null, dirty: false, saving: false,
    db: null, readOnly: false, overrides: { settings: {}, mechanisms: {} }, overridesText: '', shared: '',
    lastRun: null, prevRun: null, playing: false, simTime: 0, lastTs: 0, running: false, picking: false, store: 'db',
  };
  let viewer;

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------
  const fmt = (v, d = 1) => (Math.round(v * 10 ** d) / 10 ** d).toFixed(d);
  const slug = s => (s || 'route').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'route';
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  function deepMerge(base, extra) {
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return extra === undefined ? base : extra;
    const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
    for (const [k, v] of Object.entries(extra)) out[k] = (v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[k] === 'object') ? deepMerge(base[k], v) : v;
    return out;
  }
  const robotForRuns = () => {
    const r = deepMerge(state.robot, { settings: state.overrides.settings || {}, mechanisms: state.overrides.mechanisms || {} });
    return r;
  };
  function setStatus(text, kind) { const s = $('saveStatus'); if (s.textContent !== text) s.textContent = text; if (s.dataset.kind !== (kind || '')) s.dataset.kind = kind || ''; }
  function toast(text) { const t = $('toast'); t.textContent = text; t.hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, 2600); }
  async function copy(text, done) {
    try { await navigator.clipboard.writeText(text); toast(done); }
    catch (e) { const ta = $('copyFallback'); ta.hidden = false; ta.value = text; ta.select(); toast('Select and copy the highlighted text'); }
  }
  function local(key, value) {
    try { if (value === undefined) return JSON.parse(localStorage.getItem('route-lab:' + key)); localStorage.setItem('route-lab:' + key, JSON.stringify(value)); } catch (e) { return null; }
  }

  // ---------------------------------------------------------------------------
  // Storage: the artifact database, or this browser only when it isn't available
  // ---------------------------------------------------------------------------
  const store = {
    async init() {
      let db = null;
      try { db = window.claude && window.claude.use ? await window.claude.use('db') : null; } catch (e) { db = null; }
      if (!db) {
        state.store = 'local';
        $('storeNote').hidden = false;
        state.routes = local('routes') || [];
        const cfg = local('config') || {};
        state.overridesText = cfg.overrides || ''; state.shared = cfg.shared || '';
        applyOverridesText(state.overridesText, false);
        renderRoutes(); pickInitial();
        return;
      }
      state.db = db;
      const timer = setTimeout(() => { if (!state.routesLoaded) setStatus('Can\'t reach saved routes yet', 'warn'); }, 10000);
      db.collection('routes').onSnapshot(snap => {
        clearTimeout(timer);
        state.routesLoaded = true;
        state.routes = snap.docs.filter(d => d.exists).map(d => Object.assign({ id: d.id }, d.data()));
        state.routes.sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || String(a.name).localeCompare(String(b.name)));
        // Someone else changed the open route and there are no local edits: take theirs
        const cur = state.routes.find(r => r.id === state.currentId);
        if (cur && !state.dirty && state.draft && cur.updatedAt !== state.draft.updatedAt) loadDraft(cur);
        renderRoutes();
        if (!state.currentId) pickInitial();
        if (!snap.metadata.fromCache) $('emptyState').hidden = state.routes.length > 0;
      }, err => { clearTimeout(timer); setStatus('Saved routes are unavailable (' + err.code + ')', 'warn'); });
      db.doc('config/robot').onSnapshot(snap => {
        const d = snap.exists ? snap.data() : {};
        if (!state.overridesDirty) { state.overridesText = d.overrides || ''; $('overrides').value = state.overridesText; applyOverridesText(state.overridesText, false); }
      }, () => {});
      db.doc('config/shared').onSnapshot(snap => {
        const d = snap.exists ? snap.data() : {};
        if (!state.sharedDirty) { state.shared = d.code || ''; $('sharedCode').value = state.shared; }
      }, () => {});
    },
    async saveRoute(route) {
      if (state.store === 'local') {
        const i = state.routes.findIndex(r => r.id === route.id);
        if (i >= 0) state.routes[i] = route; else state.routes.push(route);
        local('routes', state.routes);
        return;
      }
      await state.db.doc('routes/' + route.id).set(route);
    },
    async deleteRoute(id) {
      if (state.store === 'local') { state.routes = state.routes.filter(r => r.id !== id); local('routes', state.routes); return; }
      await state.db.doc('routes/' + id).delete();
    },
    async saveConfig(key, data) {
      if (state.store === 'local') { const cfg = local('config') || {}; Object.assign(cfg, key === 'robot' ? { overrides: data.overrides } : { shared: data.code }); local('config', cfg); return; }
      await state.db.doc('config/' + key).set(data);
    },
  };

  // ---------------------------------------------------------------------------
  // Routes list and the open route
  // ---------------------------------------------------------------------------
  function renderRoutes() {
    const list = $('routeList'), pick = $('routePick');
    list.replaceChildren(); pick.replaceChildren();
    for (const r of state.routes) {
      const b = el('button', 'route' + (r.id === state.currentId ? ' active' : ''));
      b.type = 'button';
      b.append(el('span', 'route-name', r.name || 'Untitled route'));
      const meta = el('span', 'route-meta', (r.mode === 'skills' ? 'Skills' : (r.alliance || 'red') + ' match') + ' · ' + (r.entry || '?') + '()');
      b.append(meta);
      if (r.lastScore !== undefined) b.append(el('span', 'route-score', r.lastScore));
      b.addEventListener('click', () => openRoute(r.id));
      list.append(b);
      const o = el('option', null, r.name || 'Untitled route'); o.value = r.id; pick.append(o);
    }
    pick.value = state.currentId || '';
    $('emptyState').hidden = state.routes.length > 0;
  }
  function pickInitial() {
    const last = local('current');
    const r = state.routes.find(x => x.id === last) || state.routes[0];
    if (r) openRoute(r.id);
    else viewer.setPreview(null);
  }
  async function openRoute(id) {
    if (state.dirty) await saveNow();
    const r = state.routes.find(x => x.id === id);
    if (!r) return;
    state.currentId = id;
    local('current', id);
    loadDraft(r);
    state.prevRun = null; state.lastRun = null;
    viewer.clearRun(); viewer.setGhost(null); setLine(0);
    setPlayback(null);
    renderRoutes();
    $('resultsBody').hidden = true; $('resultsEmpty').hidden = false;
  }
  function loadDraft(r) {
    state.draft = JSON.parse(JSON.stringify(r));
    state.dirty = false;
    $('routeName').value = r.name || '';
    $('routeMode').value = r.mode || 'match';
    $('routeAlliance').value = r.alliance || 'red';
    $('allianceWrap').hidden = (r.mode || 'match') === 'skills';
    $('startX').value = r.start ? r.start.x : -35;
    $('startY').value = r.start ? r.start.y : -60;
    $('startH').value = r.start ? r.start.heading : 0;
    $('code').value = r.code || '';
    refreshEntryChoices(r.entry || '');
    renderHistory();
    updateGutter();
    clearErrors();
    previewStart();
    setStatus(state.readOnly ? 'View only' : 'Saved', '');
  }
  function readForm() {
    const d = state.draft;
    if (!d) return;
    d.name = $('routeName').value.trim() || 'Untitled route';
    d.mode = $('routeMode').value;
    d.alliance = $('routeAlliance').value;
    d.start = { x: +$('startX').value || 0, y: +$('startY').value || 0, heading: +$('startH').value || 0 };
    d.code = $('code').value;
    d.entry = $('routeEntry').value || d.entry;
  }
  function refreshEntryChoices(preferred) {
    const sel = $('routeEntry');
    const funcs = window.RWTranslate.splitFunctions($('code').value).map(f => f.name);
    const cur = preferred !== undefined ? preferred : (sel.value || (state.draft && state.draft.entry));
    sel.replaceChildren();
    for (const f of funcs) { const o = el('option', null, f + '()'); o.value = f; sel.append(o); }
    // Keep the chosen start function even while the code can't be read mid-edit (an unclosed brace
    // hides it for a moment); switching to another function silently changed what Run starts.
    if (cur && !funcs.includes(cur)) { const o = el('option', null, cur + '() (not found yet)'); o.value = cur; sel.prepend(o); }
    if (!funcs.length && !cur) { const o = el('option', null, 'no functions yet'); o.value = ''; sel.append(o); }
    sel.value = cur || (funcs[funcs.length - 1] || '');
  }
  function previewStart() {
    const d = state.draft;
    if (!d) return;
    viewer.setPreview({ x: +$('startX').value, y: +$('startY').value, heading: +$('startH').value, mode: $('routeMode').value });
    if (state.pin) placePin();
    if (!state.lastRun) updatePosePanel(0);
  }

  // Autosave: one write at a time, a moment after typing stops
  let saveTimer = null;
  function changed() {
    if (!state.draft) return;
    state.dirty = true;
    setStatus('Editing…', '');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, state.lowPower ? 3000 : 1200);
  }
  async function saveNow() {
    clearTimeout(saveTimer);
    if (!state.dirty || !state.draft || state.readOnly) return;
    if (state.saving) { saveTimer = setTimeout(saveNow, 400); return; }
    readForm();
    const d = state.draft;
    const before = state.routes.find(r => r.id === d.id);
    d.updatedAt = new Date().toISOString();
    // Keep earlier versions of the code (up to 20), at most one every 2 minutes
    d.history = Array.isArray(d.history) ? d.history : [];
    const lastH = d.history[d.history.length - 1];
    if (before && before.code && before.code !== d.code && (!lastH || Date.parse(d.updatedAt) - Date.parse(lastH.at) > 120000)) {
      d.history.push({ at: before.updatedAt || d.updatedAt, code: before.code });
      while (d.history.length > 20) d.history.shift();
    }
    // A route is saved as one database document, limited to 256 KB: make room by dropping the oldest
    // autosaved versions first, and only then the oldest of your save points
    // (the size is worked out once, then less each dropped entry: no re-measuring the whole route per entry)
    const size = x => new Blob([JSON.stringify(x)]).size;
    let total = size(d);
    while (total > 200000 && d.history && d.history.length) total -= size(d.history.shift()) + 1;
    while (total > 240000 && d.saves && d.saves.length > 1) total -= size(d.saves.shift()) + 1;
    state.saving = true; state.dirty = false;
    setStatus('Saving…', '');
    try {
      await store.saveRoute(JSON.parse(JSON.stringify(d)));
      setStatus(state.store === 'local' ? 'Saved in this browser' : 'Saved', 'good');
      renderHistory();
    } catch (e) {
      state.dirty = true;
      if (e && e.code === 'invalid_argument') { state.readOnly = true; setStatus('View only: you can run routes but not save them', 'warn'); }
      else setStatus('Not saved: ' + (e && e.message ? e.message : 'try again'), 'warn');
    } finally { state.saving = false; }
  }
  const when = at => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  function renderHistory() {
    const sel = $('history');
    sel.replaceChildren();
    const o0 = el('option', null, 'Saves and earlier versions'); o0.value = ''; sel.append(o0);
    const saves = (state.draft && state.draft.saves) || [], h = (state.draft && state.draft.history) || [];
    if (saves.length) {
      const g = document.createElement('optgroup'); g.label = 'Your saves';
      saves.slice().reverse().forEach((v, i) => {
        const o = el('option', null, when(v.at) + (v.score ? ' · ' + v.score : ''));
        o.value = 's' + (saves.length - 1 - i); g.append(o);
      });
      sel.append(g);
    }
    if (h.length) {
      const g = document.createElement('optgroup'); g.label = 'Autosaved';
      h.slice().reverse().forEach((v, i) => { const o = el('option', null, when(v.at)); o.value = 'h' + (h.length - 1 - i); g.append(o); });
      sel.append(g);
    }
    sel.disabled = !saves.length && !h.length;
  }
  // Save button: a save point of everything about the route right now (code, start function, mode,
  // alliance, start pose and its last score). Kept apart from autosave, up to 30.
  async function savePoint() {
    if (!state.draft) return;
    if (state.readOnly) { toast('This view cannot save. Use Download savefile to keep it.'); return; }
    readForm();
    const d = state.draft;
    d.saves = Array.isArray(d.saves) ? d.saves : [];
    const last = d.saves[d.saves.length - 1];
    const snap = { at: new Date().toISOString(), code: d.code, entry: d.entry, mode: d.mode, alliance: d.alliance, start: Object.assign({}, d.start), score: d.lastScore || '' };
    if (last && last.code === snap.code && last.entry === snap.entry && JSON.stringify(last.start) === JSON.stringify(snap.start) && last.mode === snap.mode) {
      toast('Already saved: nothing changed since ' + when(last.at)); return;
    }
    d.saves.push(snap);
    let dropped = false;
    while (d.saves.length > 30) { d.saves.shift(); dropped = true; }
    state.dirty = true;
    await saveNow();
    if (!state.dirty) toast('Saved' + (snap.score ? ' (' + snap.score + ')' : '') + (dropped ? '. The oldest save was removed (30 kept).' : '. Find it under Saves and earlier versions.'));
  }

  async function newRoute(from) {
    const base = from || { name: 'New route', entry: 'newRoute', mode: 'match', alliance: 'red', start: { x: -35, y: -60, heading: 0 },
      code: 'void newRoute() {\n  // Your route: driveTo, turnToAngle, moveToPoint, cascade.spinToPosition, claw_piston.set, wait...\n  driveTo(24, 2000);\n  turnToAngle(90, 1500);\n}\n' };
    let id = slug(base.name);
    while (state.routes.some(r => r.id === id)) id = id.replace(/(-\d+)?$/, m => '-' + ((parseInt(m.slice(1)) || 1) + 1));
    const r = Object.assign({}, JSON.parse(JSON.stringify(base)), { id, order: state.routes.length, updatedAt: new Date().toISOString(), history: [] });
    if (from) r.name = base.name + ' (copy)';
    try { await store.saveRoute(r); } catch (e) { toast('Couldn\'t create the route: ' + (e.message || e.code)); return; }
    if (state.store === 'local') renderRoutes();
    state.currentId = id;
    setTimeout(() => openRoute(id), state.store === 'local' ? 0 : 250);
  }
  // ---------------------------------------------------------------------------
  // Savefiles: one route as a .json file to download and open again later
  // ---------------------------------------------------------------------------
  function savefileText(d, routeOnly) {
    const route = { name: d.name, entry: d.entry, code: d.code, mode: d.mode, alliance: d.alliance, start: d.start };
    if (!routeOnly) { route.history = d.history || []; route.saves = d.saves || []; }
    return JSON.stringify({ routeLab: 1, savedAt: new Date().toISOString(), route }, null, 2) + '\n';
  }
  // Copy savefile: just the route (code, start function, mode, alliance, start pose) as text to paste
  // anywhere (a Google Doc, Keep, a Drive file). Works where downloads are blocked, like many
  // school Chromebooks; Paste savefile brings it back.
  async function copySavefile() {
    if (!state.draft) return;
    readForm();
    const text = savefileText(state.draft, true);
    try { await navigator.clipboard.writeText(text); toast('Copied. Paste it into a Google Doc or Drive file; Paste savefile brings it back.'); }
    catch (e) { showFallback(text, 'Copy this text (Ctrl+A, Ctrl+C) and paste it into a Google Doc or Drive file. Paste savefile brings it back.'); }
  }
  async function openPasted() {
    let text = $('pasteText').value.trim();
    if (!text) { toast('Paste a savefile first'); return; }
    // Google Docs and Keep turn straight quotes into curly ones; JSON needs straight ones
    if (text[0] === '{') {
      try { JSON.parse(text); } catch (e) { text = text.replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"').replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'").replace(/\u00a0/g, ' '); }
    }
    if (await openText(text, 'Pasted route')) { $('pastePanel').hidden = true; $('pasteText').value = ''; }
  }
  function showFallback(text, note) {
    const ta = $('copyFallback'), n = $('copyFallbackNote');
    n.textContent = note; n.hidden = false;
    ta.value = text; ta.hidden = false; ta.focus(); ta.select();
  }
  async function downloadRoute() {
    if (!state.draft) return;
    readForm();
    const d = state.draft;
    const text = savefileText(d);
    const filename = (d.name || 'route').replace(/[\\/:*?"<>|]+/g, ' ').trim() + ' - Route Lab.json';
    if (state.downloads) {
      try {
        await state.downloads.save({ filename, data: text });
        toast('Saved ' + filename + ' to your downloads. If nothing appeared (school devices often block downloads), use Copy savefile instead.');
        return;
      } catch (e) {
        if (e && e.code === 'declined') return;
        if (e && e.code === 'rate_limited') { toast('A save is already waiting for you to confirm'); return; }
      }
    }
    // No downloads here: show the savefile's text to copy into a file instead
    showFallback(text, `Downloading isn't available here. Copy this text into a file named "${filename}" to keep it.`);
    try { await navigator.clipboard.writeText(text); toast('Copied the savefile text'); } catch (e) { /* the text is selected for copying */ }
  }

  let pendingImport = null;
  function parseSavefile(text, filename) {
    let obj = null;
    try { obj = JSON.parse(text); } catch (e) { obj = null; }
    if (obj && obj.route && typeof obj.route === 'object') obj = obj.route;
    if (obj && typeof obj.code === 'string') {
      const start = obj.start && typeof obj.start === 'object' ? obj.start : { x: -35, y: -60, heading: 0 };
      return {
        name: String(obj.name || filename || 'Opened route').slice(0, 120),
        entry: typeof obj.entry === 'string' ? obj.entry : '',
        code: obj.code,
        mode: obj.mode === 'skills' ? 'skills' : 'match',
        alliance: obj.alliance === 'blue' ? 'blue' : 'red',
        start: { x: +start.x || 0, y: +start.y || 0, heading: +start.heading || 0 },
        history: Array.isArray(obj.history) ? obj.history.filter(h => h && typeof h.code === 'string').slice(-20) : [],
        saves: Array.isArray(obj.saves) ? obj.saves.filter(h => h && typeof h.code === 'string').slice(-30) : [],
      };
    }
    // Plain route code (.cpp or .txt)
    const funcs = window.RWTranslate.splitFunctions(text);
    if (funcs.length) {
      return { name: (filename || 'Opened route').replace(/\.(cpp|txt|json)$/i, ''), entry: funcs[funcs.length - 1].name, code: text,
        mode: 'match', alliance: 'red', start: { x: -35, y: -60, heading: 0 }, history: [] };
    }
    return null;
  }
  async function openFile(file) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast('That file is too big to be a Route Lab savefile'); return; }
    await openText(await file.text(), file.name);
  }
  async function openText(text, sourceName) {
    const route = parseSavefile(text, sourceName);
    if (!route) { toast('That isn\'t a Route Lab savefile or route code'); return false; }
    if (!route.entry || !window.RWTranslate.splitFunctions(route.code).some(f => f.name === route.entry)) {
      const funcs = window.RWTranslate.splitFunctions(route.code);
      route.entry = funcs.length ? funcs[funcs.length - 1].name : '';
    }
    const existing = state.routes.find(r => (r.name || '').toLowerCase() === route.name.toLowerCase());
    if (existing) {
      pendingImport = { route, existing };
      $('importName').textContent = existing.name;
      $('importConfirm').hidden = false;
      return true;
    }
    await addImported(route, false);
    return true;
  }
  async function addImported(route, replaceId) {
    $('importConfirm').hidden = true;
    if (state.dirty) await saveNow();
    let id;
    let doc;
    if (replaceId) {
      const old = state.routes.find(r => r.id === replaceId);
      id = replaceId;
      // Keep what was there as an earlier version
      const history = route.history.length ? route.history.slice() : ((old && old.history) || []).slice();
      if (old && old.code && old.code !== route.code) history.push({ at: old.updatedAt || new Date().toISOString(), code: old.code });
      while (history.length > 20) history.shift();
      doc = Object.assign({}, old || {}, route, { id, history, updatedAt: new Date().toISOString() });
    } else {
      let name = route.name;
      if (state.routes.some(r => (r.name || '').toLowerCase() === name.toLowerCase())) name += ' (from file)';
      id = slug(name);
      while (state.routes.some(r => r.id === id)) id = id.replace(/(-\d+)?$/, m => '-' + ((parseInt(m.slice(1)) || 1) + 1));
      doc = Object.assign({}, route, { id, name, order: state.routes.length, updatedAt: new Date().toISOString() });
    }
    try { await store.saveRoute(doc); }
    catch (e) { toast('Couldn\'t add the route: ' + (e.message || e.code)); return; }
    if (state.store === 'local') renderRoutes();
    if (replaceId && state.currentId === id) loadDraft(doc);
    state.currentId = id;
    setTimeout(() => openRoute(id), state.store === 'local' ? 0 : 250);
    toast('Opened ' + doc.name);
  }

  async function loadSeeds() {
    for (const [i, s] of state.seeds.entries()) {
      if (state.routes.some(r => r.id === s.id)) continue;
      await store.saveRoute(Object.assign({}, s, { order: i, updatedAt: new Date().toISOString(), history: [] }));
    }
    if (state.store === 'local') { renderRoutes(); pickInitial(); }
    toast('Added the routes from your code');
  }

  // ---------------------------------------------------------------------------
  // Editor
  // ---------------------------------------------------------------------------
  function updateGutter() {
    // Line count without splitting the whole text; only the line numbers that changed are added or removed
    const v = $('code').value;
    let n = 1;
    for (let i = v.indexOf('\n'); i >= 0; i = v.indexOf('\n', i + 1)) n++;
    const g = $('gutter');
    let have = g.childElementCount;
    if (have < n) {
      const frag = document.createDocumentFragment();
      while (have < n) frag.append(el('div', null, String(++have)));
      g.append(frag);
    } else while (have > n) { g.lastElementChild.remove(); have--; }
    const top = $('code').scrollTop;
    if (g.scrollTop !== top) g.scrollTop = top;
  }
  // Highlights the route line that ran last at the replay's current moment
  let markedLine = 0;
  function placeLineMark() {
    const mark = $('lineMark'), code = $('code');
    if (!markedLine) { mark.hidden = true; return; }
    const cs = getComputedStyle(code), lh = parseFloat(cs.lineHeight) || 19.4, padTop = parseFloat(cs.paddingTop) || 8;
    const top = padTop + (markedLine - 1) * lh - code.scrollTop;
    mark.style.top = top + 'px'; mark.style.height = lh + 'px';
    mark.hidden = top < -lh || top > code.clientHeight;
  }
  function setLine(line) {
    line = line || 0;
    if (line === markedLine) return;
    const g = $('gutter');
    if (markedLine && g.children[markedLine - 1]) g.children[markedLine - 1].classList.remove('cur');
    markedLine = line;
    if (line && g.children[line - 1]) g.children[line - 1].classList.add('cur');
    // Follow the run while it plays, unless you're typing in the editor
    const code = $('code');
    if (line && state.playing && document.activeElement !== code) {
      const lh = parseFloat(getComputedStyle(code).lineHeight) || 19.4, y = (line - 1) * lh;
      if (y < code.scrollTop + lh || y > code.scrollTop + code.clientHeight - 2 * lh) code.scrollTop = Math.max(0, y - code.clientHeight / 3);
    }
    placeLineMark();
  }
  function clearErrors() { for (const d of $('gutter').children) d.classList.remove('err'); $('console').replaceChildren(); }
  function markError(line) { const d = $('gutter').children[line - 1]; if (d) d.classList.add('err'); }
  // The browser's own syntax error doesn't say where. acorn (a small JavaScript parser) does: the
  // translated code keeps the C++ line numbers, so its line is the route's line. Loaded only when needed.
  let acornLoad = null;
  async function locateSyntaxError(js) {
    if (!js) return null;
    if (!window.acorn) {
      acornLoad = acornLoad || new Promise(resolve => {
        const s = document.createElement('script');
        s.src = 'https://cdn.jsdelivr.net/npm/acorn@8.11.3/dist/acorn.js';
        s.onload = () => resolve(true); s.onerror = () => resolve(false);
        document.head.append(s);
      });
      if (!(await acornLoad) || !window.acorn) return null;
    }
    try {
      window.acorn.parse(js, { ecmaVersion: 'latest', sourceType: 'script', allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true });
      return null;
    } catch (err) {
      return err.loc ? { line: err.loc.line, message: String(err.message).replace(/\s*\(\d+:\d+\)$/, '') } : null;
    }
  }
  function consoleLine(text, kind) { const c = $('console'); const d = el('div', 'line ' + (kind || ''), text); c.append(d); c.scrollTop = c.scrollHeight; }

  // ---------------------------------------------------------------------------
  // Running
  // ---------------------------------------------------------------------------
  // Run state goes through a token per run, so Stop can drop a run that stops responding and a
  // late result from it never overwrites a newer run
  function setRunUi(running) {
    $('runBtn').disabled = running;
    $('runBtn').textContent = running ? 'Running…' : 'Run';
    updateStopBtn();
  }
  // Stop turns into Reset field once a run's replay has reached its end (time is up)
  const atRunEnd = () => !state.running && !state.playing && state.lastRun && +$('time').value >= state.lastRun.samples.length - 1;
  function updateStopBtn() {
    const reset = atRunEnd();
    const b = $('stopBtn');
    if (b.textContent === 'Stopping…' && state.running) return;
    b.textContent = reset ? 'Reset field' : 'Stop';
    b.classList.toggle('reset', reset);
    b.title = reset ? 'Put every Scoring Object and Toggle back where they start (the run stays as Show last run)' : 'Stop the run or the replay (Esc)';
  }
  // Clears the run: the field goes back to its starting layout, and the run becomes the "last run" ghost
  function resetField() {
    state.prevRun = state.lastRun;
    state.lastRun = null;
    viewer.clearRun();
    viewer.setGhost($('ghostToggle').checked ? state.prevRun : null);
    setPlayback(null);
    $('liveScore').replaceChildren();
    previewStart();
    updateStopBtn();
  }
  function stop() {
    if (atRunEnd()) { resetField(); return; }
    pause();
    const token = state.runToken;
    if (!state.running || !token) return;
    token.stop = true;
    $('stopBtn').textContent = 'Stopping…';
    // Normally the run ends within a moment. If it doesn't, drop it and free the page.
    setTimeout(() => {
      if (state.runToken !== token || !state.running) return;
      token.dropped = true;
      state.runToken = null; state.running = false;
      setRunUi(false);
      consoleLine('Stopped. The run did not respond, so it was dropped.', 'err');
    }, 1500);
  }
  async function run() {
    if (state.running) return;
    if (!state.draft) return;
    readForm();
    const d = state.draft;
    clearErrors();
    const token = { stop: false, dropped: false };
    state.runToken = token;
    state.running = true;
    setRunUi(true);
    const route = { name: d.name, entry: d.entry, code: d.code, shared: state.shared, mode: d.mode, alliance: d.alliance, start: d.start };
    const realistic = $('realistic').checked, seed = Math.max(1, Math.round(+$('seed').value || 1));
    try {
      const result = await window.RWRunner.runRoute(route, {
        robot: robotForRuns(), field: state.field, realistic, seed,
        log: text => consoleLine(text, 'out'),
        onProgress: t => { if (!token.stop) $('runBtn').textContent = 'Running… ' + fmt(t, 0) + ' s'; },
        shouldStop: () => token.stop || token.dropped,
      });
      if (token.dropped) return;
      state.prevRun = state.lastRun || state.prevRun;
      state.lastRun = result;
      viewer.setData(result, $('ghostToggle').checked ? state.prevRun : null);
      setPlayback(result);
      renderResults(result);
      const score = d.mode === 'skills' ? fmt(result.game.score.skills, 0) + ' pts' : fmt(result.game.score.red, 0) + '–' + fmt(result.game.score.blue, 0);
      const endT = result.samples[result.samples.length - 1][0], lim = result.limit || Infinity;
      consoleLine(`Finished after ${fmt(Math.min(endT, lim), 2)} s (${result.reason})${endT > lim + 0.001 ? `, then the cascade dropped for ${fmt(endT - lim, 2)} s after the buzzer` : ''}. Score ${score}.`, 'ok');
      if (!state.readOnly) { d.lastScore = score; state.dirty = true; saveNow(); }
      play(true);
    } catch (e) {
      if (token.dropped) return;
      const off = e.lineOffset || 0;
      if (e.syntax && !e.problems) {
        const where = await locateSyntaxError(e.js);
        if (where) e.problems = [{ line: where.line, message: 'Syntax problem here (' + where.message + '). Check brackets, commas, semicolons and quotes on this line or the one before it.' }];
      }
      if (e.problems) for (const p of e.problems) { if (p.line > off) { markError(p.line - off); consoleLine('Line ' + (p.line - off) + ': ' + p.message, 'err'); } else consoleLine('Shared code line ' + p.line + ': ' + p.message, 'err'); }
      else {
        const m = /<anonymous>:(\d+):\d+/.exec(e.stack || '');
        const line = m ? +m[1] - 2 - off : 0;
        if (line > 0) markError(line);
        consoleLine((line > 0 ? 'Line ' + line + ': ' : '') + e.message, 'err');
      }
    } finally {
      if (state.runToken === token) {
        state.runToken = null; state.running = false;
        setRunUi(false);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Playback
  // ---------------------------------------------------------------------------
  function setPlayback(result) {
    const s = $('time');
    s.max = result ? result.samples.length - 1 : 0;
    s.value = 0; s.disabled = !result;
    $('playBtn').disabled = !result;
    state.simTime = 0; state.playing = false; $('playBtn').textContent = 'Play';
    showIndex(0);
  }
  // ---- Pose panel (beside the field) and the pinned-spot bubble ----
  const angle360 = a => ((a % 360) + 360) % 360;
  function updatePosePanel(i) {
    const r = state.lastRun, set = (id, v) => { $(id).textContent = v; };
    if (!r) {
      // Before a run the code's (0, 0) is the start pose, facing heading 0
      for (const id of ['pbX', 'pbY', 'pbBX', 'pbBY']) set(id, fmt(0, 1));
      set('pbH', fmt(0, 1) + '°'); set('pbBH', fmt(0, 1) + '°'); set('pbOff', '–');
      return;
    }
    const s = r.samples[i], f = viewer.frame();
    if (f) {
      const c = viewer.fieldToCode(s[1], s[2]);
      set('pbX', fmt(c[0], 1)); set('pbY', fmt(c[1], 1)); set('pbH', fmt(angle360(s[3] - f.t * 180 / Math.PI), 1) + '°');
    }
    set('pbBX', fmt(s[15], 1)); set('pbBY', fmt(s[16], 1)); set('pbBH', fmt(angle360(s[17]), 1) + '°');
    const dh = ((s[6] - s[3]) % 360 + 540) % 360 - 180;
    set('pbOff', fmt(Math.hypot(s[4] - s[1], s[5] - s[2]), 1) + '″ ' + fmt(Math.abs(dh), 1) + '°');
  }
  // Pins the bubble on a field spot (null removes it). Its code coordinates follow the frame of the
  // moment shown, so they change if a setPose re-anchors odometry during the replay.
  function pinAt(spot) {
    state.pin = spot;
    $('pinBubble').hidden = !spot; $('pinDot').hidden = !spot;
    if (spot) placePin();
  }
  function placePin() {
    const p = state.pin;
    if (!p || !viewer) return;
    const c = viewer.fieldToCode(p.x, p.y);
    $('pinCode').textContent = c ? `x ${fmt(c[0], 1)}, y ${fmt(c[1], 1)}` : `x ${fmt(p.x, 1)}, y ${fmt(p.y, 1)}`;
    $('pinCode').dataset.copy = c ? `${fmt(c[0], 1)}, ${fmt(c[1], 1)}` : `${fmt(p.x, 1)}, ${fmt(p.y, 1)}`;
    $('pinField').textContent = c ? `field ${fmt(p.x, 1)}, ${fmt(p.y, 1)}` : 'field coordinates';
    const [cx, cy] = viewer.toCanvas(p.x, p.y), b = $('pinBubble'), box = $('field');
    $('pinDot').style.left = cx + 'px'; $('pinDot').style.top = cy + 'px';
    b.classList.toggle('below', cy < 64);
    const halfW = (b.offsetWidth || 180) / 2;
    b.style.left = Math.max(halfW + 2, Math.min(box.clientWidth - halfW - 2, cx)) + 'px';
    b.style.top = cy + 'px';
  }
  // Time in the run; past the 15 / 60 s limit it's the cascade dropping after the buzzer
  function clockText(t, r) {
    const lim = r.limit || Infinity, end = r.samples[r.samples.length - 1][0];
    if (t > lim + 0.001) return `${fmt(lim, 2)} s + ${fmt(t - lim, 2)} s after the buzzer`;
    return fmt(t, 2) + ' / ' + fmt(Math.min(end, lim), 2) + ' s' + (end > lim + 0.001 ? ' +' : '');
  }
  // Low power (for school Chromebooks and other slow machines): lighter drawing, 30 fps playback
  function setLowPower(on, remember) {
    state.lowPower = !!on;
    $('lowPowerToggle').checked = state.lowPower;
    viewer.setLowPower(state.lowPower);
    if (remember) local('lowPower', state.lowPower ? '1' : '0');
  }
  function defaultLowPower() {
    const saved = local('lowPower');
    if (saved === '1' || saved === '0') return saved === '1';
    return /\bCrOS\b/.test(navigator.userAgent || '') || (navigator.hardwareConcurrency || 8) <= 4;
  }
  function showIndex(i) {
    const r = state.lastRun;
    if (!r) { $('clock').textContent = '0.00 s'; $('liveScore').replaceChildren(); setLine(0); updatePosePanel(0); if (state.pin) placePin(); return; }
    viewer.setIndex(i);
    $('time').value = i;
    updateStopBtn();
    updatePosePanel(i);
    if (state.pin) placePin();
    setLine(r.lines ? r.lines[i] : 0);
    const s = r.samples[i];
    $('clock').textContent = clockText(s[0], r);
    const live = $('liveScore');
    live.replaceChildren();
    const g = r.game;
    const atEnd = i >= r.samples.length - 1;
    let sc = null;
    for (const row of g.scoreTimeline) { if (row[0] <= s[0]) sc = row; else break; }
    if (g.mode === 'skills') live.append(el('span', 'chip', (atEnd ? g.score.skills : (sc ? sc[3] : 0)) + ' pts'));
    else { live.append(el('span', 'chip red', String(atEnd ? g.score.red : (sc ? sc[1] : 0)))); live.append(el('span', 'chip blue', String(atEnd ? g.score.blue : (sc ? sc[2] : 0)))); }
    live.append(el('span', 'chip', 'lift ' + fmt(s[13]) + ' in'));
    live.append(el('span', 'chip ' + (s[14] ? 'good' : ''), s[14] ? 'claw closed' : 'claw open'));
    if (g.mode === 'skills') {
      let left = g.loadsStart;
      for (const row of g.loadsLeft) if (row[0] <= s[0]) left = [row[1], row[2], row[3]];
      live.append(el('span', 'chip', `loads: ${left[0] + left[1]} pins, ${left[2]} cups`));
    }
    for (const li of $('events').children) {
      const t = +li.dataset.t;
      li.classList.toggle('past', t <= s[0] + 1e-9);
    }
  }
  function play(fromStart) {
    const r = state.lastRun;
    if (!r) return;
    if (fromStart) state.simTime = 0;
    if (+$('time').value >= r.samples.length - 1) state.simTime = 0;
    state.playing = true; state.lastTs = 0;
    $('playBtn').textContent = 'Pause';
    updateStopBtn();
    requestAnimationFrame(tick);
  }
  function pause() { state.playing = false; $('playBtn').textContent = 'Play'; updateStopBtn(); }
  function tick(ts) {
    if (!state.playing || !state.lastRun) return;
    const S = state.lastRun.samples;
    const dt = state.lastTs ? (ts - state.lastTs) / 1000 : 0;
    state.lastTs = ts;
    state.simTime += dt * parseFloat($('speed').value);
    const end = S[S.length - 1][0];
    if (state.simTime >= end) { state.simTime = end; pause(); }
    const skip = state.lowPower && state.playing && ts - (state.lastDrawTs || 0) < 33;
    if (!skip) {
      state.lastDrawTs = ts;
      let lo = 0, hi = S.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (S[mid][0] <= state.simTime) lo = mid; else hi = mid - 1; }
      showIndex(lo);
    }
    if (state.playing) requestAnimationFrame(tick);
  }

  // ---------------------------------------------------------------------------
  // Results
  // ---------------------------------------------------------------------------
  function renderResults(r) {
    $('resultsEmpty').hidden = true; $('resultsBody').hidden = false;
    const g = r.game, last = r.samples[r.samples.length - 1];
    const head = $('resultHead');
    head.replaceChildren();
    if (g.mode === 'skills') head.append(el('div', 'big', fmt(g.score.skills, 0)), el('div', 'muted', 'Skills points' + (g.score.midfield ? ', including 8 for ending in the Midfield' : '')));
    else {
      const row = el('div', 'scores');
      row.append(el('span', 'big red', fmt(g.score.red, 0)), el('span', 'big blue', fmt(g.score.blue, 0)));
      head.append(row);
      const bonus = g.score.red > g.score.blue ? 'Red gets the Autonomous Bonus' : g.score.blue > g.score.red ? 'Blue gets the Autonomous Bonus' : 'Tie: 6 points each';
      head.append(el('div', 'muted', bonus + (g.score.crossedLine ? ' (but crossing the Autonomous Line gives it to the other Alliance)' : '')));
      head.append(el('div', 'muted', `Autonomous Win Point (this robot): ${g.score.awpHalves}/${g.score.awpNeedHalves} Pin Halves, ${g.score.awpGoals}/${g.score.awpNeedGoals} Goals with 2+${g.score.perimeter ? ', touching the perimeter' : ''}`));
    }
    const lines = $('scoreLines');
    lines.replaceChildren();
    for (const l of g.score.lines) lines.append(el('li', null, l));
    if (!g.score.lines.length) lines.append(el('li', 'muted', 'No Pins Scored'));
    const pose = $('poseGrid');
    pose.replaceChildren();
    const add = (k, v, cls) => { pose.append(el('span', 'k', k), el('span', cls || '', v)); };
    add('Ended at', `x ${fmt(last[1])}  y ${fmt(last[2])}  ${fmt(((last[3] % 360) + 360) % 360)}°`);
    add('RW thought', `x ${fmt(last[4])}  y ${fmt(last[5])}  ${fmt(((last[6] % 360) + 360) % 360)}°`);
    add('Odometry error', fmt(r.endError, 2) + ' in at the end, ' + fmt(r.maxError, 2) + ' in at worst', r.endError > 2 ? 'warn' : '');
    add('RW\'s own numbers', `x_pos ${fmt(last[15])}  y_pos ${fmt(last[16])}  heading ${fmt(last[17])}`);
    add('Time', fmt(last[0], 2) + ' s (' + r.reason + ')');
    if (state.prevRun) {
      const p = state.prevRun.samples[state.prevRun.samples.length - 1];
      add('vs last run', `${fmt(Math.hypot(last[1] - p[1], last[2] - p[2]), 2)} in apart, ${fmt(last[0] - p[0], 2)} s ${last[0] >= p[0] ? 'longer' : 'shorter'}`);
    }
    const ev = $('events');
    ev.replaceChildren();
    for (const [t, text] of g.events) {
      const li = el('li');
      li.dataset.t = t;
      if (/^Start \(|SG\d|refused/.test(text)) li.classList.add('rule');
      li.append(el('span', 't', fmt(t, 2)), el('span', null, text));
      li.addEventListener('click', () => {
        const S = state.lastRun.samples;
        let i = S.findIndex(s => s[0] >= t);
        if (i < 0) i = S.length - 1;
        pause(); state.simTime = S[i][0]; showIndex(i);
      });
      ev.append(li);
    }
    if (!g.events.length) ev.append(el('li', 'muted', 'Nothing happened to the field.'));
  }

  // ---------------------------------------------------------------------------
  // Robot settings and shared code
  // ---------------------------------------------------------------------------
  function applyOverridesText(text, report) {
    const msg = $('overridesMsg');
    if (!text.trim()) { state.overrides = { settings: {}, mechanisms: {} }; msg.textContent = 'Using the robot\'s code as is.'; renderRobotSummary(); return true; }
    try {
      const o = JSON.parse(text);
      state.overrides = { settings: o.settings || {}, mechanisms: o.mechanisms || {} };
      msg.textContent = 'Overrides apply to every run.';
      renderRobotSummary();
      return true;
    } catch (e) { if (report) msg.textContent = 'That isn\'t valid JSON: ' + e.message; return false; }
  }
  function realTravelText(s, m) {
    const d = m.drive || {};
    if (+d.inches_per_motor_rev > 0) return `${fmt(+d.inches_per_motor_rev, 3)} in per motor turn (${fmt(d.inches_per_motor_rev / s.wheel_distance_in, 3)}× what the code commands)`;
    const k = +d.travel_scale > 0 ? +d.travel_scale : 1;
    return k === 1 ? 'same as the code (1.000×)' : `${fmt(k, 3)}× what the code commands (${fmt(s.wheel_distance_in * k, 3)} in per motor turn)`;
  }
  // Sets one mechanism setting in the override JSON (removing it when it's back to the robot's own
  // value) and saves it for every run
  async function setMechanismOverride(group, key, value, robotValue, doneText) {
    const cur = $('overrides').value;
    let o = {};
    try { o = cur.trim() ? JSON.parse(cur) : {}; } catch (e) { toast('Fix the JSON under "Try other values" first'); return; }
    o.mechanisms = o.mechanisms || {};
    o.mechanisms[group] = Object.assign({}, o.mechanisms[group] || {});
    if (value === robotValue) delete o.mechanisms[group][key]; else o.mechanisms[group][key] = value;
    if (!Object.keys(o.mechanisms[group]).length) delete o.mechanisms[group];
    if (!Object.keys(o.mechanisms).length) delete o.mechanisms;
    const text = Object.keys(o).length ? JSON.stringify(o, null, 2) : '';
    $('overrides').value = text; state.overridesText = text;
    applyOverridesText(text, true);
    try { await store.saveConfig('robot', { overrides: text }); state.overridesDirty = false; toast(doneText); }
    catch (e) { toast('Not saved: ' + (e.message || e.code)); }
  }
  // Puts drive.travel_scale into the override JSON (dropping any inches_per_motor_rev, which would win) and saves it
  async function setTravelScale(k) {
    let o = {};
    const cur = $('overrides').value;
    try { o = cur.trim() ? JSON.parse(cur) : {}; } catch (e) { toast('Fix the JSON under "Try other values" first'); return; }
    o.mechanisms = o.mechanisms || {};
    o.mechanisms.drive = Object.assign({}, o.mechanisms.drive || {});
    delete o.mechanisms.drive.inches_per_motor_rev;
    if (k === 1) delete o.mechanisms.drive.travel_scale; else o.mechanisms.drive.travel_scale = +k.toFixed(4);
    if (!Object.keys(o.mechanisms.drive).length) delete o.mechanisms.drive;
    if (!Object.keys(o.mechanisms).length) delete o.mechanisms;
    const text = Object.keys(o).length ? JSON.stringify(o, null, 2) : '';
    $('overrides').value = text; state.overridesText = text;
    applyOverridesText(text, true);
    try { await store.saveConfig('robot', { overrides: text }); state.overridesDirty = false; toast(k === 1 ? 'Drive travel reset to match the code' : `Drive travel set to ${fmt(k, 3)}× what the code commands`); }
    catch (e) { toast('Not saved: ' + (e.message || e.code)); }
  }
  function renderRobotSummary() {
    if (!state.robot) return;
    const r = robotForRuns(), s = r.settings, m = r.mechanisms || {};
    // The views draw the robot with the settings in use (e.g. the claw type), not just the code's
    if (viewer) viewer.setField(state.field, m);
    if ($('clawType')) $('clawType').value = (m.claw && m.claw.type) === 'ratchet' ? 'ratchet' : 'piston';
    const grid = $('robotGrid');
    grid.replaceChildren();
    const add = (k, v) => grid.append(el('span', 'k', k), el('span', null, v));
    add('Drive', `${r.devices[r.drive.left].members.length}+${r.devices[r.drive.right].members.length} motors, ${s.drive_motor_rpm || 600} rpm, track ${s.distance_between_wheels} in`);
    add('wheel_distance_in (code)', fmt(s.wheel_distance_in, 3) + ' in per motor turn');
    add('Real travel', realTravelText(s, m));
    add('Tracking wheels', `${s.using_vertical_tracker ? 'vertical' : ''}${s.using_vertical_tracker && s.using_horizontal_tracker ? ' + ' : ''}${s.using_horizontal_tracker ? 'horizontal' : ''}` || 'none');
    add('Drive PID', `${s.distance_kp} / ${s.distance_ki} / ${s.distance_kd}`);
    add('Turn PID', `${s.turn_kp} / ${s.turn_ki} / ${s.turn_kd}`);
    add('Heading PID', `${s.heading_correction_kp} / ${s.heading_correction_ki} / ${s.heading_correction_kd}`);
    add('Slew, min output', `${s.max_slew_accel_fwd} V/10 ms, ${s.min_output} V`);
    if (m.lift) add('Lift', `port ${m.lift.port}, ${m.lift.inches_per_deg} in per motor degree`);
    if (m.claw) add('Claw type', m.claw.type === 'ratchet' ? 'ratchet (grabs whatever it reaches while closed)' : 'piston (grabs when it closes)');
    if (m.claw) add('Claw', `3-wire ${m.claw.port}, ${m.claw.open_when ? 'set(true)' : 'set(false)'} opens, ${Math.abs(m.claw.y)} in behind center`);
    if (m.robot) add('Size', `${m.robot.length} × ${m.robot.width} in`);
  }

  // ---------------------------------------------------------------------------
  // Wire up
  // ---------------------------------------------------------------------------
  // ---------------------------------------------------------------------------
  // Driving practice: drive the robot live from the red driver station (3D), Match (1:45) or
  // Driver Skills (1:00), with keyboard and gamepad controls set in the Controls menu
  // ---------------------------------------------------------------------------
  const DRIVE_ACTIONS = [
    ['forward', 'Drive forward', 'arcade'], ['back', 'Drive backward', 'arcade'], ['turnLeft', 'Turn left', 'arcade'], ['turnRight', 'Turn right', 'arcade'],
    ['leftFwd', 'Left side forward', 'tank'], ['leftBack', 'Left side backward', 'tank'], ['rightFwd', 'Right side forward', 'tank'], ['rightBack', 'Right side backward', 'tank'],
    ['liftUp', 'Cascade up'], ['liftDown', 'Cascade down'],
    ['claw', 'Claw (intake / outtake)', 'one'], ['clawClose', 'Claw close (intake)', 'two'], ['clawOpen', 'Claw open (outtake)', 'two'],
    ['roller', 'Toggles (spin flaps)'], ['rollerRev', 'Toggles backward'],
    ['pinOnly', 'Next Match Load: Pin only'], ['pause', 'Pause / resume'], ['restart', 'Restart match'],
  ];
  // Actions that act once per press (the rest act while held)
  const PRESS_ACTIONS = ['claw', 'clawClose', 'clawOpen', 'pinOnly', 'pause', 'restart'];
  const DRIVE_DEFAULTS = {
    style: 'arcade', driveSpeed: 1, turnSpeed: 0.7, clawMode: 'toggle', clawKeys: 'one',
    keys: { forward: ['KeyW'], back: ['KeyS'], turnLeft: ['KeyA', 'ArrowLeft'], turnRight: ['KeyD', 'ArrowRight'],
      leftFwd: ['KeyW'], leftBack: ['KeyS'], rightFwd: ['KeyI'], rightBack: ['KeyK'],
      liftUp: ['ArrowUp'], liftDown: ['ArrowDown'], claw: ['KeyF'], clawClose: ['KeyF'], clawOpen: ['KeyC'],
      roller: ['KeyR'], rollerRev: [], pinOnly: ['KeyG'], pause: ['KeyP'], restart: ['KeyL'] },
    // Standard gamepad buttons: 0 A, 1 B, 2 X, 3 Y, 4 L1, 5 R1, 6 L2, 7 R2, 8 Back, 9 Start
    pad: { liftUp: 5, liftDown: 7, claw: 0, clawClose: 0, clawOpen: 1, roller: 4, rollerRev: 6, pinOnly: 2, pause: 9, restart: 8 },
  };
  // "My driver code": the robot runs runDriver() from user.cpp, and the keyboard and gamepad act as a
  // V5 Controller. Gamepads use their standard layout in the V5's places: shoulders L1 / R1 / L2 / R2,
  // D-pad Up / Down / Left / Right, face buttons A right, B bottom, X top, Y left.
  const V5_INPUTS = [
    ['Axis3+', 'Left stick up (Axis3)'], ['Axis3-', 'Left stick down (Axis3)'], ['Axis4-', 'Left stick left (Axis4)'], ['Axis4+', 'Left stick right (Axis4)'],
    ['Axis2+', 'Right stick up (Axis2)'], ['Axis2-', 'Right stick down (Axis2)'], ['Axis1-', 'Right stick left (Axis1)'], ['Axis1+', 'Right stick right (Axis1)'],
    ['R1', 'R1'], ['R2', 'R2'], ['L1', 'L1'], ['L2', 'L2'],
    ['A', 'A'], ['B', 'B'], ['X', 'X'], ['Y', 'Y'],
    ['Up', 'D-pad Up'], ['Down', 'D-pad Down'], ['Left', 'D-pad Left'], ['Right', 'D-pad Right'],
  ];
  const V5_KEY_DEFAULTS = {
    'Axis3+': ['KeyW'], 'Axis3-': ['KeyS'], 'Axis4-': [], 'Axis4+': [], 'Axis2+': [], 'Axis2-': [], 'Axis1-': ['KeyA', 'ArrowLeft'], 'Axis1+': ['KeyD', 'ArrowRight'],
    R1: ['ArrowUp'], R2: ['ArrowDown'], L1: ['KeyR'], L2: ['KeyQ'], A: ['KeyF'], B: ['KeyB'], X: ['KeyX'], Y: ['KeyY'],
    Up: ['Digit1'], Down: ['Space'], Left: ['KeyE'], Right: ['Digit2'],
  };
  // Standard gamepad button numbers for the V5 buttons, and for practice (Back restart, Start pause, left stick click: Pin only)
  const V5_PAD = { L1: 4, R1: 5, L2: 6, R2: 7, A: 1, B: 0, X: 3, Y: 2, Up: 12, Down: 13, Left: 14, Right: 15 };
  const V5_PRACTICE_PAD = { pause: 9, restart: 8, pinOnly: 10 };
  // A real V5 Controller plugged in by USB shows up as a gamepad ("V5 GAME PAD", USB 2888:0503): sticks X, Y, Z, Rz
  // and its buttons in VEX's order L1 L2 R1 R2 Up Down Left Right X B Y A
  const isV5Pad = p => !!p && /2888|V5 ?GAME ?PAD|VEX/i.test(p.id || '');
  const PAD_MAPS = {
    v5: { buttons: { L1: 0, L2: 1, R1: 2, R2: 3, Up: 4, Down: 5, Left: 6, Right: 7, X: 8, B: 9, Y: 10, A: 11 }, axes: { Axis1: [2, 1], Axis2: [3, -1], Axis3: [1, -1], Axis4: [0, 1] } },
    standard: { buttons: V5_PAD, axes: { Axis1: [2, 1], Axis2: [3, -1], Axis3: [1, -1], Axis4: [0, 1] } },
  };
  // Button setups the driver made (Controls: Set up controller), per controller id
  let padMaps = local('padMaps') || {};
  const savedMap = pad => (pad && padMaps[pad.id]) || null;
  const activePad = () => { const pads = navigator.getGamepads ? Array.from(navigator.getGamepads()).filter(Boolean) : []; return pads.find(isV5Pad) || pads[0] || null; };
  const PRACTICE_ACTIONS = ['pinOnly', 'pause', 'restart'];
  const driveCfg = (() => {
    const c = local('controls') || {}, keys = {};
    // Older saves kept one key per action (a string) and other actions
    const old = c.v === 2 ? (c.keys || {}) : {};
    for (const a of Object.keys(DRIVE_DEFAULTS.keys)) keys[a] = Array.isArray(old[a]) ? old[a].slice() : DRIVE_DEFAULTS.keys[a].slice();
    const pad = Object.assign({}, DRIVE_DEFAULTS.pad, c.v === 2 ? (c.pad || {}) : {});
    const v5keys = {};
    for (const [k] of V5_INPUTS) v5keys[k] = c.v5keys && Array.isArray(c.v5keys[k]) ? c.v5keys[k].slice() : V5_KEY_DEFAULTS[k].slice();
    return Object.assign({ driveWith: 'code' }, DRIVE_DEFAULTS, c.v === 2 ? c : {}, { v: 2, keys, pad, v5keys });
  })();
  const codeMode = () => driveCfg.driveWith !== 'lab';
  const saveDriveCfg = () => local('controls', driveCfg);
  const keyName = code => !code ? '—' : code.replace(/^Key/, '').replace(/^Digit/, '').replace('ArrowUp', '↑').replace('ArrowDown', '↓').replace('ArrowLeft', '←').replace('ArrowRight', '→');
  const keysName = list => (list && list.length ? list.map(keyName).join(' / ') : '—');
  const padName = b => (b === undefined || b === null || b < 0) ? '—' : (['A', 'B', 'X', 'Y', 'L1', 'R1', 'L2', 'R2', 'Back', 'Start', 'L3', 'R3', 'Up', 'Down', 'Left', 'Right'][b] || 'Button ' + b);
  // Is the action in use with the current drive style and claw setup?
  const actionUsed = only => !only || only === driveCfg.style || only === driveCfg.clawKeys;
  const held = new Set();
  // The driver's wishes that persist between frames
  const drv = { paused: false, restart: false, clawClosed: undefined, loadType: 'pin_cup', liveClaw: () => false };
  let padPrev = [], capture = null;

  // A press of a press-to-act action (key or gamepad button)
  function drivePress(a) {
    if (a === 'pause') { drv.paused = !drv.paused; held.clear(); return; }
    if (a === 'restart') { drv.restart = true; state.driveStop = true; return; }
    if (drv.paused) return;
    if (a === 'pinOnly') drv.loadType = drv.loadType === 'pin' ? 'pin_cup' : 'pin';
    else if (a === 'claw') { if (driveCfg.clawMode === 'hold') drv.clawClosed = true; else drv.clawClosed = !(drv.clawClosed !== undefined ? drv.clawClosed : drv.liveClaw()); }
    else if (a === 'clawClose') drv.clawClosed = true;
    else if (a === 'clawOpen') drv.clawClosed = false;
  }
  function driveRelease(a) {
    if (a === 'claw' && driveCfg.clawMode === 'hold' && driveCfg.clawKeys === 'one') drv.clawClosed = false;
  }
  // Gamepad buttons: new presses and releases (polled every frame and every robot step)
  function pollPad() {
    const pad = activePad();
    if (!pad) return null;
    const code = codeMode();
    if (code && isV5Pad(pad)) return pad;  // Every V5 button belongs to the driver code (P / L on the keyboard pause and restart)
    pad.buttons.forEach((b, i) => {
      for (const a of code ? PRACTICE_ACTIONS : PRESS_ACTIONS) {
        if (code ? V5_PRACTICE_PAD[a] !== i : (driveCfg.pad[a] !== i || !actionUsed((DRIVE_ACTIONS.find(x => x[0] === a) || [])[2]))) continue;
        if (b.pressed && !padPrev[i]) drivePress(a);
        if (!b.pressed && padPrev[i]) driveRelease(a);
      }
      padPrev[i] = b.pressed;
    });
    return pad;
  }

  // The driver's controls right now, for the robot (runner.js driveRun)
  function driveInput() {
    const pad = pollPad();
    if (drv.paused) return { left: 0, right: 0, paused: true, clawClosed: drv.clawClosed, loadType: drv.loadType };
    const k = a => (driveCfg.keys[a] || []).some(c => held.has(c));
    const dz = v => (Math.abs(v) < 0.08 ? 0 : v);
    const btn = a => !!(pad && driveCfg.pad[a] >= 0 && pad.buttons[driveCfg.pad[a]] && pad.buttons[driveCfg.pad[a]].pressed);
    let left = 0, right = 0;
    if (driveCfg.style === 'tank') {
      left = (k('leftFwd') ? 1 : 0) - (k('leftBack') ? 1 : 0);
      right = (k('rightFwd') ? 1 : 0) - (k('rightBack') ? 1 : 0);
      if (pad) { left += dz(-pad.axes[1] || 0); right += dz(-(pad.axes[3] || 0)); }
      left *= driveCfg.driveSpeed; right *= driveCfg.driveSpeed;
    } else {
      let f = (k('forward') ? 1 : 0) - (k('back') ? 1 : 0), t = (k('turnRight') ? 1 : 0) - (k('turnLeft') ? 1 : 0);
      if (pad) { f += dz(-pad.axes[1] || 0); t += dz(pad.axes[2] || 0); }
      f = Math.max(-1, Math.min(1, f)) * driveCfg.driveSpeed; t = Math.max(-1, Math.min(1, t)) * driveCfg.turnSpeed;
      left = f + t; right = f - t;
      const m = Math.max(1, Math.abs(left), Math.abs(right)); left /= m; right /= m;
    }
    return { left, right, paused: false, liftUp: k('liftUp') || btn('liftUp'), liftDown: k('liftDown') || btn('liftDown'),
      // "Toggles" spins the way that flips them (reverse, as in toggle.spinFor(reverse, ...)); "backward" the other way
      rollerRev: k('roller') || btn('roller'), rollerFwd: k('rollerRev') || btn('rollerRev'),
      clawClosed: drv.clawClosed, loadType: drv.loadType };
  }
  // The V5 Controller right now, for the driver's runDriver(): Axis1..Axis4 (-100..100) and the buttons
  function v5Pad() {
    const axes = [0, 0, 0, 0], buttons = {};
    if (drv.paused) return { axes, buttons };
    const k = name => (driveCfg.v5keys[name] || []).some(c => held.has(c));
    for (let n = 1; n <= 4; n++) axes[n - 1] = ((k('Axis' + n + '+') ? 100 : 0) - (k('Axis' + n + '-') ? 100 : 0));
    const pad = activePad(), v5 = isV5Pad(pad), map = pad && PAD_MAPS[v5 ? 'v5' : 'standard'];
    // The V5's right stick up/down is HID Rz: axis 5 where the browser lists axes by usage (Windows: 10 axes,
    // the D-pad's hat switch last), axis 3 where it lists only the axes there are (Chromebooks, Linux)
    const wide = v5 && pad.axes.length >= 10;
    const axisOf = n => (v5 && n === 2) ? [wide ? 5 : 3, -1] : map.axes['Axis' + n];
    const mine = savedMap(pad);
    if (pad) for (let n = 1; n <= 4; n++) { const [i, s] = (mine && mine.axes['Axis' + n]) || axisOf(n); axes[n - 1] += (+pad.axes[i] || 0) * s * 100; }
    for (let i = 0; i < 4; i++) axes[i] = Math.round(Math.max(-100, Math.min(100, axes[i])));
    // The V5's D-pad as a hat switch: one axis (-1 up, then clockwise in steps of 2/7; 1.29 when let go), or two (x, y)
    const hat = { Up: false, Down: false, Left: false, Right: false };
    if (mine) { /* the setup has every button */ } else if (v5 && wide) {
      const h = +pad.axes[9];
      if (h >= -1.05 && h <= 1.05) {
        const dir = Math.round((h + 1) / (2 / 7));  // 0 up, 1 up-right, 2 right, ... 7 up-left
        hat.Up = dir === 7 || dir <= 1; hat.Right = dir >= 1 && dir <= 3; hat.Down = dir >= 3 && dir <= 5; hat.Left = dir >= 5 && dir <= 7;
      }
    } else if (v5 && pad.axes.length >= 6) {
      const hx = +pad.axes[4] || 0, hy = +pad.axes[5] || 0;
      hat.Left = hx < -0.5; hat.Right = hx > 0.5; hat.Up = hy < -0.5; hat.Down = hy > 0.5;
    }
    for (const [name] of V5_INPUTS) {
      if (name.startsWith('Axis')) continue;
      const m = mine && mine.buttons[name];
      if (m !== undefined && m !== null) {
        // A button number, or a D-pad that's a hat switch: an axis at a value
        buttons[name] = k(name) || (typeof m === 'number' ? !!(pad.buttons[m] && pad.buttons[m].pressed) : Math.abs((+pad.axes[m.a]) - m.v) < 0.1);
        continue;
      }
      const b = pad && pad.buttons[map.buttons[name]];
      buttons[name] = k(name) || !!(b && b.pressed) || !!hat[name];
    }
    return { axes, buttons };
  }
  // The used actions a key belongs to, if any (with my driver code: practice actions and V5 inputs)
  function keyActions(code) {
    if (codeMode()) {
      return PRACTICE_ACTIONS.filter(a => (driveCfg.keys[a] || []).includes(code))
        .concat(V5_INPUTS.filter(([n]) => (driveCfg.v5keys[n] || []).includes(code)).map(x => 'v5:' + x[0]));
    }
    return DRIVE_ACTIONS.filter(([a, , only]) => actionUsed(only) && (driveCfg.keys[a] || []).includes(code)).map(x => x[0]);
  }
  // The driver code to run: user.cpp as last built, or an updated copy pasted in the Controls menu
  const driverCodeSource = () => local('driverCode') || (state.robot && state.robot.driver_code) || '';

  // Routes that can run the Autonomous Period first: each Match route's start function, and its other
  // functions without parameters (a route can hold several autons)
  function autonChoices() {
    const out = [];
    for (const r0 of state.routes || []) {
      const r = state.draft && state.draft.id === r0.id ? state.draft : r0;
      if (r.mode === 'skills' || !r.code) continue;
      let names = [];
      try { names = window.RWTranslate.splitFunctions(r.code).filter(f => new RegExp('void\\s+' + f.name + '\\s*\\(\\s*(?:void\\s*)?\\)').test(f.text)).map(f => f.name); } catch (e) { names = []; }
      if (r.entry) names = [r.entry].concat(names.filter(n => n !== r.entry));
      for (const fn of names) out.push({ value: r.id + '::' + fn, route: r.name, fn, main: fn === r.entry, r });
    }
    return out;
  }
  function fillAutonChoices() {
    const sel = $('driveAuton'), keep = sel.value || local('driveAuton') || '';
    sel.replaceChildren();
    const none = el('option', null, 'None (driver control only, 1:45)'); none.value = ''; sel.append(none);
    let group = null, groupName = null;
    for (const c of autonChoices()) {
      if (c.route !== groupName) { group = document.createElement('optgroup'); group.label = c.route; groupName = c.route; sel.append(group); }
      const o = el('option', null, c.fn + '()' + (c.main ? ' (start function)' : '')); o.value = c.value; group.append(o);
    }
    sel.value = [...sel.options].some(o => o.value === keep) ? keep : '';
    $('driveAutonWrap').hidden = $('driveMode').value === 'skills';
  }
  function chosenAuton() {
    if ($('driveMode').value === 'skills' || !$('driveAuton').value) return null;
    const c = autonChoices().find(x => x.value === $('driveAuton').value);
    if (!c) return null;
    return { name: c.route + ' ' + c.fn + '()', entry: c.fn, code: c.r.code, shared: state.shared, alliance: c.r.alliance, start: c.r.start };
  }

  async function startDriving() {
    if (state.running || state.driving) return;
    readForm();
    pause();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    const mode = $('driveMode').value, auton = chosenAuton();
    // The 3D view from the red driver station (the top view if 3D can't load)
    const in3d = await setView(true);
    if (in3d) { document.body.classList.add('driving3d'); viewer.setDriverView(true); $('drivePanel').scrollIntoView({ block: 'start' }); }
    state.driving = true; state.driveStop = false;
    held.clear();
    Object.assign(drv, { paused: false, restart: false, clawClosed: undefined, loadType: 'pin_cup' });
    $('driveStart').textContent = 'Stop'; $('runBtn').disabled = true;
    $('driveHud').textContent = 'Starting…';
    let live = null, game = null, raf = 0, lastDraw = 0, lastHud = '', phase = auton ? 'auton' : 'driver';
    const useCode = codeMode() && !!driverCodeSource();
    const padNow = activePad();
    if (useCode && padNow && !savedMap(padNow)) consoleLine('Your controller isn\'t set up yet, so its buttons may be mixed up: Controls… → Set up controller (about 20 seconds).', 'warn');
    let ctlScreen = () => null, lastScreen = '';
    $('v5screen').hidden = !useCode; $('v5screen').textContent = '';
    // Countdown: 3, 2, 1, GO! (with beeps), then the clock starts
    let countdownLeft = () => 0, shownCount = null, goUntil = 0, audio = null;
    function beep(freq, ms) {
      try {
        audio = audio || new (window.AudioContext || window.webkitAudioContext)();
        const o = audio.createOscillator(), g = audio.createGain();
        o.frequency.value = freq; o.type = 'square';
        g.gain.setValueAtTime(0.06, audio.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + ms / 1000);
        o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + ms / 1000);
      } catch (e) { /* no sound */ }
    }
    function updateCountdown(ts) {
      const box = $('countdown'), left = countdownLeft();
      let show = null;
      if (left > 0) show = String(Math.ceil(left / 1000));
      else if (shownCount && shownCount !== 'GO!' && shownCount !== '') { show = 'GO!'; goUntil = ts + 700; }
      else if (shownCount === 'GO!' && ts < goUntil) show = 'GO!';
      else show = '';
      if (show === shownCount) return;
      shownCount = show;
      box.hidden = !show;
      if (!show) return;
      box.textContent = show; box.classList.toggle('go', show === 'GO!');
      box.classList.remove('pop'); void box.offsetWidth; box.classList.add('pop');
      if (!drv.paused) beep(show === 'GO!' ? 880 : 440, show === 'GO!' ? 450 : 180);
    }
    // Scoreboard: Match: each Alliance's score. Driver Skills: the points from the red Quadrants and the
    // blue Quadrants, with the total (and the Midfield's part) under the clock.
    const setText = (id, t) => { const e = $(id); if (e.textContent !== t) e.textContent = t; };
    function updateScoreboard() {
      const s = lastSample();
      if (!s || !game) return;
      const end = phase === 'auton' ? 15 : (mode === 'skills' ? 60 : (auton ? 120 : 105)), left = Math.max(0, end - s[0]);
      const sc = game.scoreNow();
      setText('sbTime', `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')}`);
      setText('sbPeriod', phase === 'end' ? 'FINAL' : drv.paused ? 'PAUSED' : mode === 'skills' ? 'DRIVER SKILLS' : phase === 'auton' ? 'AUTONOMOUS' : 'DRIVER CONTROL');
      $('scoreboard').classList.toggle('paused', drv.paused);
      if (mode === 'skills') {
        const b = sc.bySide || { red: 0, blue: 0, mid: 0 };
        setText('sbRedLabel', 'RED SIDE'); setText('sbBlueLabel', 'BLUE SIDE');
        setText('sbRed', String(b.red)); setText('sbBlue', String(b.blue));
        setText('sbSub', `TOTAL ${sc.skills}` + (b.mid ? ` · MIDFIELD ${b.mid}` : ''));
      } else {
        setText('sbRedLabel', 'RED'); setText('sbBlueLabel', 'BLUE');
        setText('sbRed', String(sc.red)); setText('sbBlue', String(sc.blue));
        const lead = sc.red === sc.blue ? 'TIED' : (sc.red > sc.blue ? 'RED +' + (sc.red - sc.blue) : 'BLUE +' + (sc.blue - sc.red));
        setText('sbSub', lead);
      }
    }
    $('scoreboard').hidden = false;
    const lastSample = () => live && live.samples[live.samples.length - 1];
    drv.liveClaw = () => { const s = lastSample(); return !!(s && s[14]); };
    const frame = ts => {
      if (!state.driving) return;
      raf = requestAnimationFrame(frame);  // First, so a drawing error can't stop the loop
      pollPad();  // Pause / restart work while the robot's clock is held
      updateCountdown(ts);
      if (live && (!state.lowPower || ts - lastDraw >= 33)) {
        lastDraw = ts;
        viewer.setLive(live);
        const s = lastSample(), end = phase === 'auton' ? 15 : (mode === 'skills' ? 60 : (auton ? 120 : 105)), left = Math.max(0, end - s[0]);
        const sc = game.scoreNow(), m = Math.floor(left / 60), sec = Math.floor(left % 60), ml = game.loadsLeft();
        const hud = (drv.paused ? 'PAUSED (P to resume) · ' : '') + (phase === 'auton' ? 'AUTONOMOUS ' : (auton ? 'DRIVER ' : '')) + `${m}:${String(sec).padStart(2, '0')} left · ` +
          (mode === 'skills' ? `${sc.skills} pts` : `red ${sc.red} – blue ${sc.blue}`) + ` · lift ${fmt(s[13], 1)}″ · claw ${s[14] ? 'closed' : 'open'}` +
          ` · next load: ${drv.loadType === 'pin' ? 'Pin only (G)' : 'Pin + Cup'} (${ml.red + ml.blue} Pins, ${ml.cups} Cups left)`;
        if (hud !== lastHud) { $('driveHud').textContent = hud; lastHud = hud; updateScoreboard(); }
        // The V5 Controller's screen, as the driver code prints it
        const lines = ctlScreen();
        const scr = lines ? lines.map(x => x || ' ').join('\n') : '';
        if (scr !== lastScreen) { $('v5screen').textContent = scr; lastScreen = scr; }
      }
    };
    raf = requestAnimationFrame(frame);
    let timeUp = false, result = null;
    try {
      const d = state.draft;
      result = await window.RWRunner.driveRun({
        robot: robotForRuns(), field: state.field, realistic: $('realistic').checked, seed: Math.max(1, Math.round(+$('seed').value || 1)),
        mode, alliance: d ? d.alliance : 'red', start: d ? d.start : { x: -35, y: -60, heading: 0 },
        input: driveInput, isPaused: () => drv.paused, shouldStop: () => state.driveStop, auton,
        driverCode: useCode ? driverCodeSource() : null, pad: v5Pad,
        onPhase: p => { phase = p; held.clear();  },
        log: t => consoleLine(t),
        countdownMs: 3000,
        onStart: (l, g, c) => { live = l; live.live = true; game = g; if (c) { countdownLeft = c.countdownLeft; if (c.controllerScreen) ctlScreen = c.controllerScreen; } },
        onLoad: () => { drv.loadType = 'pin_cup'; },  // Pin only is for the next one
      });
      if (!drv.restart) {
        state.prevRun = state.lastRun || state.prevRun;
        state.lastRun = result;
        // Time ran out: the field stays as it ended, with the final score over it (Try again / Exit)
        timeUp = result.reason !== 'stopped by you';
        if (timeUp) { viewer.setLive(live); updateScoreboard(); }
        else { viewer.setData(result, null); setPlayback(result); }
        renderResults(result);
        const sc = result.game.score;
        consoleLine(`Driving practice (${mode === 'skills' ? 'Driver Skills' : auton ? auton.name + ' + driver control' : 'driver control'}) finished after ${fmt(Math.min(result.samples[result.samples.length - 1][0], result.limit), 2)} s. Score ${mode === 'skills' ? sc.skills + ' pts' : sc.red + '–' + sc.blue}. Press Play to watch it back.`, 'ok');
      }
    } catch (e) {
      consoleLine('Driving practice stopped: ' + (e.message || e) + (useCode ? ' (in your driver code: runDriver() from user.cpp)' : ''), 'err');
    } finally {
      cancelAnimationFrame(raf);
      state.driving = false;
      const again = drv.restart;
      $('countdown').hidden = true;
      $('driveStart').textContent = 'Start'; $('runBtn').disabled = false;
      $('driveHud').textContent = driveHint();
      updateStopBtn();
      if (timeUp && !again) setTimeout(() => showFinal(result, mode, auton), 700);
      else {
        if (!again) endDrivingView();
        if (again) setTimeout(startDriving, 0);
      }
    }
  }
  // Leaving driving practice's full-field view
  function endDrivingView() {
    $('v5screen').hidden = true; $('finalScore').hidden = true;
    document.body.classList.remove('driving3d'); $('scoreboard').hidden = true; viewer.setDriverView(false);
  }
  // The final score, over the field as the period ended: Try again (Enter) or Exit (Esc)
  let finalShown = null;
  function showFinal(result, mode, auton) {
    if (state.driving) return;
    const sc = result.game.score, box = $('finalScore');
    $('fsTitle').textContent = mode === 'skills' ? 'Driver Skills: final score' : (auton ? 'Match (' + auton.name + ' + driver control): final' : 'Match: final');
    const main = $('fsMain'), sub = $('fsSub');
    if (mode === 'skills') {
      const b = sc.bySide || {};
      main.replaceChildren(el('span', 'fs-total', String(sc.skills)), el('span', 'fs-unit', 'points'));
      sub.textContent = `Red side ${b.red ?? 0} · Blue side ${b.blue ?? 0}` + (b.mid ? ` · Midfield ${b.mid}` : '');
    } else {
      main.replaceChildren(el('span', 'fs-red', String(sc.red)), el('span', 'fs-dash', '–'), el('span', 'fs-blue', String(sc.blue)));
      sub.textContent = sc.red === sc.blue ? 'Tie' : (sc.red > sc.blue ? 'Red wins by ' + (sc.red - sc.blue) : 'Blue wins by ' + (sc.blue - sc.red));
    }
    box.hidden = false;
    finalShown = result;
    $('fsAgain').focus();
  }
  function closeFinal(again) {
    const result = finalShown;
    finalShown = null;
    $('finalScore').hidden = true;
    if (again) { startDriving(); return; }
    endDrivingView();
    if (result) { viewer.setData(result, null); setPlayback(result); }
  }

  function driveHint() {
    return codeMode()
      ? 'Click Start: your runDriver() from user.cpp drives. Plug in your V5 Controller by USB, or keys: WASD sticks, ↑ R1, ↓ R2, R L1, Q L2, F A, Space Down, E Left · P pause, L restart.'
      : 'Click Start, then drive: WASD, ↑↓ cascade, F claw, R toggles, P pause, L restart (Controls… to change).';
  }
  // A key button that rebinds an entry of a key list (keys or v5keys)
  function keyButtons(list, a, label) {
    const keys = el('span', 'ctl-keys');
    const capturing = capture && capture.a === a && capture.kind === 'key';
    const kb = el('button', 'ctl-key', capturing ? (capture.add ? 'Press another…' : 'Press a key…') : keysName(list[a]));
    kb.type = 'button'; kb.title = 'Click, then press the key for ' + label + ' (Esc: no key)';
    kb.addEventListener('click', () => { capture = { a, kind: 'key', add: false, list }; renderControlsMenu(); });
    const add = el('button', 'ctl-key ctl-add', '+');
    add.type = 'button'; add.title = 'Add another key for ' + label;
    add.addEventListener('click', () => { capture = { a, kind: 'key', add: true, list }; renderControlsMenu(); });
    keys.append(kb, add);
    return keys;
  }
  function renderControlsMenu() {
    const box = $('controlsList');
    box.replaceChildren();
    const code = codeMode();
    $('ctlDriveWith').value = code ? 'code' : 'lab';
    for (const id of ['ctlLabRow1', 'ctlLabRow2']) $(id).hidden = code;
    $('ctlCodeRow').hidden = !code;
    $('ctlCols').children[0].textContent = code ? 'V5 Controller' : 'Action';
    if (code) {
      const padOf = n => n.startsWith('Axis') ? ({ 'Axis3': 'left stick', 'Axis4': 'left stick', 'Axis1': 'right stick', 'Axis2': 'right stick' })[n.slice(0, 5)] : padName(V5_PAD[n]);
      for (const [n, label] of V5_INPUTS) {
        const row = el('div', 'ctl-row');
        row.append(el('span', null, label), keyButtons(driveCfg.v5keys, n, label), el('span', 'ctl-note', padOf(n)));
        box.append(row);
      }
      for (const a of PRACTICE_ACTIONS) {
        const label = DRIVE_ACTIONS.find(x => x[0] === a)[1];
        const row = el('div', 'ctl-row');
        row.append(el('span', null, label), keyButtons(driveCfg.keys, a, label), el('span', 'ctl-note', padName(V5_PRACTICE_PAD[a]) + (a === 'pinOnly' ? ' (L3)' : '')));
        box.append(row);
      }
      const pasted = !!local('driverCode');
      $('ctlCodeSrc').textContent = pasted ? 'Using the user.cpp you pasted here.' : 'Using user.cpp as of the last build.';
      $('ctlCodeClear').hidden = !pasted;
      $('ctlPadNote').textContent = 'Your runDriver() runs as it does on the robot, with the stick curve and deadband from robot-config.cpp. Plug your V5 Controller into this computer by USB (turned on, press a button once so the browser sees it) and drive with it as on the robot. Other gamepads (Xbox, PlayStation, …) work too, their buttons where the V5\'s are (A right, B bottom, X top, Y left), or use the keys. Match Loads go in on their own at an empty Loader.';
      return;
    }
    for (const [a, label, only] of DRIVE_ACTIONS) {
      if (!actionUsed(only)) continue;
      const row = el('div', 'ctl-row');
      row.append(el('span', null, label));
      const keys = el('span', 'ctl-keys');
      const capturing = capture && capture.a === a && capture.kind === 'key';
      const kb = el('button', 'ctl-key', capturing ? (capture.add ? 'Press another…' : 'Press a key…') : keysName(driveCfg.keys[a]));
      kb.type = 'button'; kb.title = 'Click, then press the key for this (Esc: no key)';
      kb.addEventListener('click', () => { capture = { a, kind: 'key', add: false }; renderControlsMenu(); });
      const add = el('button', 'ctl-key ctl-add', '+');
      add.type = 'button'; add.title = 'Add another key for this';
      add.addEventListener('click', () => { capture = { a, kind: 'key', add: true }; renderControlsMenu(); });
      keys.append(kb, add);
      row.append(keys);
      if (only !== 'arcade' && only !== 'tank') {
        const pb = el('button', 'ctl-key', capture && capture.a === a && capture.kind === 'pad' ? 'Press a button…' : padName(driveCfg.pad[a]));
        pb.type = 'button'; pb.title = 'Click, then press the gamepad button for this';
        pb.addEventListener('click', () => { capture = { a, kind: 'pad' }; renderControlsMenu(); pollPadCapture(); });
        row.append(pb);
      } else row.append(el('span', 'ctl-note', 'sticks'));
      box.append(row);
    }
    $('ctlStyle').value = driveCfg.style;
    $('ctlClawMode').value = driveCfg.clawMode; $('ctlClawKeys').value = driveCfg.clawKeys;
    $('ctlClawMode').disabled = driveCfg.clawKeys === 'two';
    $('ctlDrive').value = driveCfg.driveSpeed; $('ctlTurn').value = driveCfg.turnSpeed;
    $('ctlTurnWrap').hidden = driveCfg.style === 'tank';
    $('ctlPadNote').textContent = (driveCfg.style === 'tank' ? 'Gamepad: left stick drives the left side, right stick the right side.' : 'Gamepad: left stick forward/back, right stick left/right turns.') +
      ' Match Loads go in on their own when the robot is near its empty Loader (Pin + Cup; the Pin-only key changes just the next one).';
  }
  // Set up controller: push each stick and press each button when asked; saved for this controller
  const PAD_SETUP_STEPS = [
    ['Axis3', 'Push the LEFT stick UP (and hold it)'], ['Axis4', 'Push the LEFT stick RIGHT'], ['Axis2', 'Push the RIGHT stick UP'], ['Axis1', 'Push the RIGHT stick RIGHT'],
    ['R1', 'Press R1'], ['R2', 'Press R2'], ['L1', 'Press L1'], ['L2', 'Press L2'], ['A', 'Press A'], ['B', 'Press B'], ['X', 'Press X'], ['Y', 'Press Y'],
    ['Up', 'Press the D-pad UP arrow'], ['Down', 'Press the D-pad DOWN arrow'], ['Left', 'Press the D-pad LEFT arrow'], ['Right', 'Press the D-pad RIGHT arrow'],
  ];
  let padSetup = null;
  function startPadSetup() {
    const pad = activePad();
    if (!pad) { $('padSetupMsg').textContent = 'No controller seen yet: plug it in, turn it on, press any button on it, then click Set up again.'; return; }
    padSetup = { id: pad.id, i: 0, map: { buttons: {}, axes: {} }, rest: null, waitRelease: true };
    $('padSetupSkip').hidden = false; $('padSetupCancel').hidden = false;
    clearInterval(startPadSetup.timer); startPadSetup.timer = setInterval(stepPadSetup, 30); stepPadSetup();
  }
  function endPadSetup(text) {
    padSetup = null; clearInterval(startPadSetup.timer);
    $('padSetupSkip').hidden = true; $('padSetupCancel').hidden = true; $('padSetupMsg').textContent = text || '';
  }
  function nextPadStep() {
    const s = padSetup;
    s.i++; s.waitRelease = true;
    if (s.i < PAD_SETUP_STEPS.length) return;
    padMaps = Object.assign({}, padMaps, { [s.id]: s.map }); local('padMaps', padMaps);
    endPadSetup('Saved. Check it: press buttons and watch "your code reads" above. Set up again any time.');
  }
  function stepPadSetup() {
    const s = padSetup;
    if (!s) return;
    if ($('controlsMenu').hidden) { endPadSetup(); return; }
    const pad = (navigator.getGamepads ? Array.from(navigator.getGamepads()) : []).find(p => p && p.id === s.id);
    if (!pad) { $('padSetupMsg').textContent = 'The controller went away: plug it back in and press a button.'; return; }
    const axes = Array.from(pad.axes, v => +v || 0), pressed = pad.buttons.map(b => b.pressed);
    const [name, prompt] = PAD_SETUP_STEPS[s.i];
    const head = `Step ${s.i + 1} of ${PAD_SETUP_STEPS.length}: `;
    if (s.waitRelease) {
      const moved = s.rest && axes.some((v, i) => Math.abs(v - s.rest[i]) > 0.3);
      if (pressed.some(Boolean) || moved) { $('padSetupMsg').textContent = head + 'let go of everything…'; return; }
      if (!s.rest) s.rest = axes;
      s.waitRelease = false;
    }
    $('padSetupMsg').textContent = head + prompt;
    const sticks = Object.values(s.map.axes).map(x => x[0]);
    if (name.startsWith('Axis')) {
      let best = -1, far = 0;
      axes.forEach((v, i) => { if (Math.abs(s.rest[i]) > 1.01) return; const d = Math.abs(v - s.rest[i]); if (d > far) { far = d; best = i; } });
      if (far > 0.6) { s.map.axes[name] = [best, Math.sign(axes[best] - s.rest[best])]; nextPadStep(); }
      return;
    }
    const j = pressed.findIndex(Boolean);
    if (j >= 0) { s.map.buttons[name] = j; nextPadStep(); return; }
    // A D-pad sent as a hat switch: an axis that isn't a stick moves to a value
    const k = axes.findIndex((v, i) => !sticks.includes(i) && Math.abs(v - s.rest[i]) > 0.2);
    if (k >= 0) { s.map.buttons[name] = { a: k, v: +axes[k].toFixed(3) }; nextPadStep(); }
  }
  // Controls menu: what the controller sends right now, and what the driver code reads from it
  function watchPad() {
    clearInterval(watchPad.timer);
    const show = () => {
      if ($('controlsMenu').hidden) { clearInterval(watchPad.timer); return; }
      const pad = activePad(), box = $('padStatus');
      let t;
      if (!pad) t = 'No controller seen yet: plug it in (turned on) and press any button on it.';
      else {
        const raw = pad.buttons.map((b, i) => (b.pressed ? i : -1)).filter(i => i >= 0);
        const v = codeMode() ? v5Pad() : null;
        const reads = v ? Object.keys(v.buttons).filter(n => v.buttons[n]).concat(v.axes.map((x, i) => (Math.abs(x) >= 10 ? 'Axis' + (i + 1) + ' ' + x : null)).filter(Boolean)) : [];
        t = `${isV5Pad(pad) ? 'V5 Controller' : pad.id.replace(/\s*\(.*$/, '')} connected (${savedMap(pad) ? 'your setup' : 'not set up yet: click Set up controller'}) · buttons down: ${raw.length ? raw.join(', ') : 'none'}` + (v ? ` · your code reads: ${reads.length ? reads.join(', ') : 'nothing'}` : '');
      }
      if (box.textContent !== t) box.textContent = t;
    };
    show();
    watchPad.timer = setInterval(show, 100);
  }
  function pollPadCapture() {
    if (!capture || capture.kind !== 'pad') return;
    const pads = navigator.getGamepads ? Array.from(navigator.getGamepads()).filter(Boolean) : [];
    for (const p of pads) {
      const i = p.buttons.findIndex(b => b.pressed);
      if (i >= 0) { driveCfg.pad[capture.a] = i; capture = null; saveDriveCfg(); renderControlsMenu(); return; }
    }
    requestAnimationFrame(pollPadCapture);
  }

  function driveBind() {
    $('driveBtn').addEventListener('click', () => { $('drivePanel').hidden = !$('drivePanel').hidden; if (!$('drivePanel').hidden) fillAutonChoices(); });
    $('driveMode').addEventListener('change', fillAutonChoices);
    $('driveAuton').addEventListener('change', () => local('driveAuton', $('driveAuton').value));
    $('driveAuton').addEventListener('focus', () => { const v = $('driveAuton').value; fillAutonChoices(); $('driveAuton').value = v; });
    $('driveStart').addEventListener('click', () => { if (state.driving) { drv.restart = false; state.driveStop = true; } else { if (finalShown) { finalShown = null; $('finalScore').hidden = true; } startDriving(); } });
    $('fsAgain').addEventListener('click', () => closeFinal(true));
    $('padSetupBtn').addEventListener('click', startPadSetup);
    $('padSetupSkip').addEventListener('click', () => { if (padSetup) nextPadStep(); });
    $('padSetupCancel').addEventListener('click', () => endPadSetup('Setup canceled: nothing changed.'));
    $('fsExit').addEventListener('click', () => closeFinal(false));
    $('driveControls').addEventListener('click', () => { capture = null; renderControlsMenu(); $('controlsMenu').hidden = false; watchPad(); });
    $('controlsClose').addEventListener('click', () => { capture = null; $('controlsMenu').hidden = true; });
    $('controlsReset').addEventListener('click', () => { Object.assign(driveCfg, JSON.parse(JSON.stringify(DRIVE_DEFAULTS)), { v: 2, v5keys: JSON.parse(JSON.stringify(V5_KEY_DEFAULTS)) }); saveDriveCfg(); renderControlsMenu(); });
    $('ctlDriveWith').addEventListener('change', () => { driveCfg.driveWith = $('ctlDriveWith').value; saveDriveCfg(); capture = null; renderControlsMenu(); if (!state.driving) $('driveHud').textContent = driveHint(); });
    $('ctlCodePaste').addEventListener('click', () => { $('ctlCodeBox').hidden = !$('ctlCodeBox').hidden; if (!$('ctlCodeBox').hidden) { $('ctlCodeText').value = local('driverCode') || ''; $('ctlCodeText').focus(); } });
    $('ctlCodeUse').addEventListener('click', () => {
      const text = $('ctlCodeText').value;
      if (!/\bvoid\s+runDriver\s*\(/.test(text)) { toast('That has no runDriver(): paste all of user.cpp'); return; }
      local('driverCode', text); $('ctlCodeBox').hidden = true; renderControlsMenu(); toast('Driving practice will use this user.cpp');
    });
    $('ctlCodeClear').addEventListener('click', () => { try { localStorage.removeItem('route-lab:driverCode'); } catch (e) { /* none */ } renderControlsMenu(); toast('Back to user.cpp from the last build'); });
    $('driveHud').textContent = driveHint();
    $('ctlStyle').addEventListener('change', () => { driveCfg.style = $('ctlStyle').value; saveDriveCfg(); renderControlsMenu(); });
    $('ctlClawMode').addEventListener('change', () => { driveCfg.clawMode = $('ctlClawMode').value; saveDriveCfg(); renderControlsMenu(); });
    $('ctlClawKeys').addEventListener('change', () => { driveCfg.clawKeys = $('ctlClawKeys').value; saveDriveCfg(); renderControlsMenu(); });
    $('ctlDrive').addEventListener('input', () => { driveCfg.driveSpeed = +$('ctlDrive').value; saveDriveCfg(); });
    $('ctlTurn').addEventListener('input', () => { driveCfg.turnSpeed = +$('ctlTurn').value; saveDriveCfg(); });
    // Keys: captured first (before the editor's and playback's shortcuts) while driving or rebinding
    window.addEventListener('keydown', e => {
      if (capture && capture.kind === 'key') {
        e.preventDefault(); e.stopImmediatePropagation();
        const keys = capture.list || driveCfg.keys, list = keys[capture.a];
        if (e.code === 'Escape') { if (!capture.add) keys[capture.a] = []; }
        else if (capture.add) { if (!list.includes(e.code)) list.push(e.code); }
        else keys[capture.a] = [e.code];
        saveDriveCfg(); capture = null; renderControlsMenu(); return;
      }
      if (finalShown && !state.driving) {
        if (e.code === 'Escape' || e.code === 'Enter' || e.code === 'KeyL') { e.preventDefault(); e.stopImmediatePropagation(); closeFinal(e.code !== 'Escape'); }
        return;
      }
      if (!state.driving) return;
      if (e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); drv.restart = false; state.driveStop = true; return; }
      const acts = keyActions(e.code);
      if (!acts.length) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (!held.has(e.code) && !e.repeat) for (const a of acts) if (PRESS_ACTIONS.includes(a)) drivePress(a);
      if (!drv.paused) held.add(e.code);
    }, true);
    window.addEventListener('keyup', e => {
      if (!state.driving) return;
      held.delete(e.code); e.preventDefault();
      for (const a of keyActions(e.code)) driveRelease(a);
    }, true);
    window.addEventListener('blur', () => held.clear());
  }

  function bind() {
    driveBind();
    $('runBtn').addEventListener('click', run);
    $('stopBtn').addEventListener('click', stop);
    $('saveBtn').addEventListener('click', savePoint);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && (state.running || state.playing)) { e.preventDefault(); stop(); } });
    $('playBtn').addEventListener('click', () => (state.playing ? pause() : play(false)));
    $('time').addEventListener('input', () => { pause(); const i = +$('time').value; state.simTime = state.lastRun ? state.lastRun.samples[i][0] : 0; showIndex(i); });
    $('gridToggle').addEventListener('change', () => viewer.setGrid($('gridToggle').checked));
    $('gridLockToggle').addEventListener('change', () => { viewer.setGridLock($('gridLockToggle').checked); local('gridLock', $('gridLockToggle').checked ? '1' : '0'); if (state.lastRun) showIndex(+$('time').value); });
    $('lowPowerToggle').addEventListener('change', () => setLowPower($('lowPowerToggle').checked, true));
    $('field').addEventListener('mousemove', e => {
      const c = viewer.coordsAt(e.clientX, e.clientY);
      $('pbCX').textContent = c && c.code ? fmt(c.code[0], 1) : '–';
      $('pbCY').textContent = c && c.code ? fmt(c.code[1], 1) : '–';
      $('pbCF').textContent = c ? fmt(c.field[0], 1) + ', ' + fmt(c.field[1], 1) : '–';
    });
    $('field').addEventListener('mouseleave', () => { for (const id of ['pbCX', 'pbCY', 'pbCF']) $(id).textContent = '–'; });
    $('pinClose').addEventListener('click', () => pinAt(null));
    $('pinCopy').addEventListener('click', async () => {
      const t = $('pinCode').dataset.copy || '';
      try { await navigator.clipboard.writeText(t); toast('Copied ' + t); } catch (e) { showFallback(t, 'Copy these coordinates:'); }
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && state.pin && !state.running && !state.playing) pinAt(null); });
    window.addEventListener('resize', () => placePin());
    $('ghostToggle').addEventListener('change', () => viewer.setGhost($('ghostToggle').checked ? state.prevRun : null));
    for (const id of ['routeName', 'routeMode', 'routeAlliance', 'startX', 'startY', 'startH', 'routeEntry']) {
      $(id).addEventListener('input', () => { changed(); previewStart(); });
      $(id).addEventListener('change', () => { changed(); previewStart(); });
    }
    $('routeMode').addEventListener('change', () => { $('allianceWrap').hidden = $('routeMode').value === 'skills'; });
    const code = $('code');
    code.addEventListener('input', () => { updateGutter(); changed(); clearTimeout(code.entryTimer); code.entryTimer = setTimeout(() => refreshEntryChoices(), 600); });
    code.addEventListener('scroll', () => { $('gutter').scrollTop = code.scrollTop; placeLineMark(); });
    code.addEventListener('keydown', e => {
      if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); const s = code.selectionStart; code.setRangeText('  ', s, code.selectionEnd, 'end'); updateGutter(); changed(); }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); run(); }
      if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); savePoint(); }
    });
    $('placeBtn').addEventListener('click', () => {
      state.picking = !state.picking;
      $('placeBtn').setAttribute('aria-pressed', String(state.picking));
      $('placeBtn').textContent = state.picking ? 'Click the field…' : 'Place on field';
      viewer.setPicking(state.picking ? (x, y) => {
        $('startX').value = x; $('startY').value = y;
        state.picking = false; $('placeBtn').setAttribute('aria-pressed', 'false'); $('placeBtn').textContent = 'Place on field';
        viewer.setPicking(null);
        if (state.lastRun) { state.lastRun = null; viewer.clearRun(); setPlayback(null); setLine(0); }
        changed(); previewStart();
      } : null);
    });
    for (const [id, d] of [['turnLeft', -15], ['turnRight', 15]]) $(id).addEventListener('click', () => { $('startH').value = ((+$('startH').value + d) % 360 + 360) % 360; changed(); previewStart(); });
    $('newBtn').addEventListener('click', () => newRoute());
    $('dupBtn').addEventListener('click', () => { readForm(); if (state.draft) newRoute(state.draft); });
    $('deleteBtn').addEventListener('click', () => { $('confirmDelete').hidden = false; $('deleteName').textContent = state.draft ? state.draft.name : ''; });
    $('cancelDelete').addEventListener('click', () => { $('confirmDelete').hidden = true; });
    $('doDelete').addEventListener('click', async () => {
      $('confirmDelete').hidden = true;
      const id = state.currentId;
      state.dirty = false; state.currentId = null;
      try { await store.deleteRoute(id); toast('Route deleted'); } catch (e) { toast('Couldn\'t delete: ' + (e.message || e.code)); }
      if (state.store === 'local') { renderRoutes(); pickInitial(); }
      else setTimeout(pickInitial, 300);
    });
    $('downloadBtn').addEventListener('click', downloadRoute);
    $('openFileBtn').addEventListener('click', () => $('fileInput').click());
    $('copySaveBtn').addEventListener('click', copySavefile);
    $('pasteSaveBtn').addEventListener('click', () => { $('pastePanel').hidden = !$('pastePanel').hidden; if (!$('pastePanel').hidden) $('pasteText').focus(); });
    $('pasteOpen').addEventListener('click', openPasted);
    $('pasteCancel').addEventListener('click', () => { $('pastePanel').hidden = true; });
    $('fileInput').addEventListener('change', () => { const f = $('fileInput').files[0]; $('fileInput').value = ''; openFile(f); });
    $('importReplace').addEventListener('click', () => { if (pendingImport) addImported(pendingImport.route, pendingImport.existing.id); pendingImport = null; });
    $('importBoth').addEventListener('click', () => { if (pendingImport) addImported(pendingImport.route, false); pendingImport = null; });
    $('importCancel').addEventListener('click', () => { $('importConfirm').hidden = true; pendingImport = null; });
    // Drop a savefile anywhere on the routes panel
    const rail = document.querySelector('.rail');
    rail.addEventListener('dragover', e => { e.preventDefault(); });
    rail.addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) openFile(f); });
    $('seedBtn').addEventListener('click', loadSeeds);
    $('seedBtn2').addEventListener('click', loadSeeds);
    $('routePick').addEventListener('change', () => openRoute($('routePick').value));
    $('copyCpp').addEventListener('click', () => { readForm(); copy(state.draft.code, 'Copied the C++ for ' + state.draft.name); });
    $('copyStart').addEventListener('click', () => {
      readForm();
      const d = state.draft;
      const entry = { mode: d.mode, start: d.start };
      if (d.mode !== 'skills') entry.alliance = d.alliance;
      copy(`"${d.name}": ${JSON.stringify(entry)}`, 'Copied the sim/routes.json entry');
    });
    $('history').addEventListener('change', () => {
      const i = $('history').value;
      if (i === '' || !state.draft) return;
      const isSave = i[0] === 's';
      const v = (isSave ? state.draft.saves : state.draft.history)[+i.slice(1)];
      $('history').value = '';
      if (!v) return;
      // The current code goes into Autosaved first, so restoring never loses anything
      const d = state.draft;
      d.history = Array.isArray(d.history) ? d.history : [];
      if ($('code').value !== v.code) { d.history.push({ at: new Date().toISOString(), code: $('code').value }); while (d.history.length > 20) d.history.shift(); }
      $('code').value = v.code;
      if (isSave) {
        if (v.mode) { $('routeMode').value = v.mode; $('allianceWrap').hidden = v.mode === 'skills'; }
        if (v.alliance) $('routeAlliance').value = v.alliance;
        if (v.start) { $('startX').value = v.start.x; $('startY').value = v.start.y; $('startH').value = v.start.heading; previewStart(); }
      }
      updateGutter(); refreshEntryChoices(isSave && v.entry ? v.entry : undefined); changed();
      toast('Restored ' + (isSave ? 'your save' : 'the version') + ' from ' + new Date(v.at).toLocaleString() + '. What you had is under Autosaved.');
    });
    $('overrides').addEventListener('input', () => { state.overridesDirty = true; });
    $('saveOverrides').addEventListener('click', async () => {
      const text = $('overrides').value;
      if (!applyOverridesText(text, true)) return;
      try { await store.saveConfig('robot', { overrides: text }); state.overridesText = text; state.overridesDirty = false; toast('Robot settings saved'); }
      catch (e) { toast('Not saved: ' + (e.message || e.code)); }
    });
    const calPreview = () => {
      const c = +$('calCommanded').value, r = +$('calMeasured').value;
      $('calMsg').textContent = c > 0 && r > 0 ? `The robot drives ${fmt(r / c, 3)}× what the code commands.` : 'Enter both distances.';
    };
    $('calCommanded').addEventListener('input', calPreview);
    $('calMeasured').addEventListener('input', calPreview);
    $('calApply').addEventListener('click', () => {
      const c = +$('calCommanded').value, r = +$('calMeasured').value;
      if (!(c > 0 && r > 0)) { $('calMsg').textContent = 'Enter both distances.'; return; }
      setTravelScale(r / c);
    });
    $('calReset').addEventListener('click', () => setTravelScale(1));
    $('clawType').addEventListener('change', () => {
      const v = $('clawType').value, own = (state.robot.mechanisms.claw && state.robot.mechanisms.claw.type) || 'piston';
      setMechanismOverride('claw', 'type', v, own, v === 'ratchet' ? 'Ratchet claw: it grabs whatever it reaches while closed' : 'Piston claw: it grabs when it closes');
    });
    $('resetOverrides').addEventListener('click', () => { $('overrides').value = ''; state.overridesDirty = true; applyOverridesText('', true); });
    $('sharedCode').addEventListener('input', () => { state.sharedDirty = true; });
    $('saveShared').addEventListener('click', async () => {
      state.shared = $('sharedCode').value;
      try { await store.saveConfig('shared', { code: state.shared }); state.sharedDirty = false; toast('Shared code saved'); }
      catch (e) { toast('Not saved: ' + (e.message || e.code)); }
    });
    // Tabs
    for (const b of document.querySelectorAll('[role="tab"]')) {
      b.addEventListener('click', () => {
        for (const t of document.querySelectorAll('[role="tab"]')) { const on = t === b; t.setAttribute('aria-selected', String(on)); $(t.getAttribute('aria-controls')).hidden = !on; }
        local('tab', b.id);
        if (b.id === 'tabCode') updateGutter();
      });
    }
    const savedTab = local('tab');
    if (savedTab && $(savedTab)) $(savedTab).click();
    // Views
    $('view2d').addEventListener('click', () => setView(false));
    $('view3d').addEventListener('click', () => setView(true));
    window.addEventListener('resize', () => viewer.resize());
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => viewer.redraw());
    window.addEventListener('beforeunload', () => { if (state.dirty) saveNow(); });
    document.addEventListener('keydown', e => { if (e.code === 'Space' && e.target === document.body && state.lastRun) { e.preventDefault(); state.playing ? pause() : play(false); } });
  }
  async function setView(want3d) {
    if (want3d && !window.THREE) { toast('The 3D view is still loading'); return false; }
    const on = await viewer.setView(want3d);
    $('view2d').setAttribute('aria-pressed', String(!on));
    $('view3d').setAttribute('aria-pressed', String(on));
    $('viewHint').textContent = on ? 'Drag to orbit, scroll to zoom' : (state.picking ? '' : '');
    local('view', on ? '3d' : '2d');
    // The pinned spot and its bubble belong to the top view
    $('pinBubble').hidden = $('pinDot').hidden = on || !state.pin;
    if (!on && state.pin) placePin();
    if (state.lastRun) showIndex(+$('time').value);
    return on;
  }

  async function boot() {
    try {
      const [robot, field, seeds] = await Promise.all(['robot.json', 'override.json', 'routes.seed.json'].map(f => fetch(f).then(r => { if (!r.ok) throw new Error(f + ' ' + r.status); return r.json(); })));
      state.robot = robot; state.field = field; state.seeds = seeds;
    } catch (e) {
      $('bootError').hidden = false;
      $('bootError').textContent = 'Route Lab couldn\'t load its robot and field data (' + e.message + '). Reload the page.';
      return;
    }
    viewer = window.RWViewer.create({ canvas: $('field'), host3d: $('view3dHost'), field: state.field, mechanisms: robotForRuns().mechanisms, onClickField: (x, y) => pinAt({ x, y }) });
    setLowPower(defaultLowPower(), false);  // Also sizes the field
    $('gridLockToggle').checked = local('gridLock') !== '0';
    viewer.setGridLock($('gridLockToggle').checked);
    // Autocomplete and parameter hints in the code editor (registered before bind() so it sees keys first)
    window.RWHighlight.create({ textarea: $('code'), host: document.querySelector('.editor'), robot: () => state.robot, shared: () => state.shared });
    window.RWComplete.create({ textarea: $('code'), host: document.querySelector('.editor'), robot: () => state.robot, shared: () => state.shared, lowPower: () => state.lowPower });
    bind();
    renderRobotSummary();
    $('seedList').textContent = state.seeds.map(s => s.name).join(', ') || 'none';
    $('seedList2').textContent = $('seedList').textContent + '.';
    // Downloads, for savefiles (null where this view can't save files)
    try { state.downloads = window.claude && window.claude.use ? await window.claude.use('downloads') : null; } catch (e) { state.downloads = null; }
    await store.init();
    if (local('view') === '3d') {
      const wait = setInterval(() => { if (window.THREE && window.THREE.OrbitControls) { clearInterval(wait); setView(true); } }, 200);
      setTimeout(() => clearInterval(wait), 10000);
    }
  }
  boot();
})();
