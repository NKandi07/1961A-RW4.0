// Route Lab: autocomplete and parameter hints for the route editor (a plain <textarea>).
// While you type a name it lists the known commands that start with it (RW functions from the
// headers, the robot's devices and their methods, units and constants, and the route's own
// functions). Inside a call's parentheses it shows the parameters, with the one you're on in bold.
(function (root) {
  'use strict';

  // Short explanations for the commands routes use most (the headers have few comments)
  const DOCS = {
    driveTo: 'Drive straight this many inches (negative = backward). Gives up after time_limit_msec. exit = false flows into the next motion without settling; max_output caps the volts (12 = full).',
    turnToAngle: 'Turn in place to a heading in degrees (the shortest way, or clockwise / counterclockwise). exit = false flows into the next motion; max_output caps the volts.',
    moveToPoint: 'Drive to (x, y) in inches. dir 1 = forward, -1 = backward. exit = false flows into the next motion; overturn lets it turn past 90° to reach the point.',
    boomerang: 'Drive to (x, y) and finish facing heading a. dlead (0–1) sets how wide the curve is.',
    turnToPoint: 'Turn in place to face (x, y). dir 1 = front faces it, -1 = back faces it.',
    swing: 'Turn to swing_angle by driving one side only. drive_direction 1 = forward, -1 = backward.',
    curveCircle: 'Drive an arc around a circle of center_radius inches until the heading is result_angle_deg.',
    setPose: 'Tell odometry where the robot is now (x, y in inches, heading in degrees). Use it to re-anchor against a wall or Goal.',
    runAsync: 'Start a motion in the background, like runAsync([]{ driveTo(24, 2000); }); then wait with waitForMotion() or waitUntilTraveled().',
    waitForMotion: 'Wait until the background motion from runAsync() finishes.',
    waitUntilTraveled: 'Wait until the background motion has driven this many inches.',
    waitUntilTurned: 'Wait until the background motion has turned this many degrees.',
    waitUntilNear: 'Wait until the robot is within radius_in inches of (x, y).',
    cancelMotion: 'Stop the background motion now.',
    driveChassis: 'Drive each side at a voltage (-12 to 12) until something else drives.',
    stopChassis: 'Stop the drive, with a brake type (hold, brake or coast).',
    matchLoad: 'Skills only: puts a Match Load into a red Loader (a Pin, a Cup, or a Pin in a Cup).',
    wait: 'Wait this long, like wait(250, msec).',
    waitUntil: 'Wait until the condition is true, checking it again and again.',
    getInertialHeading: 'The robot\'s heading in degrees from the IMU.',
    spinFor: 'Spin this far, like spinFor(reverse, 2, rev). waitForCompletion = false keeps the route going while it spins.',
    spinToPosition: 'Spin to a position, like spinToPosition(1000, deg). waitForCompletion = false keeps the route going while it moves.',
    setVelocity: 'Set the speed for spinFor / spinToPosition / spin, like setVelocity(80, pct).',
    setPosition: 'Say what position the motor is at now, like setPosition(0, deg).',
    set: 'Set the 3-wire output: true or false.',
  };

  const P = (type, name, def) => ({ type, name, def });
  // Things that aren't in RW's headers
  const EXTRA = [
    { name: 'wait', ret: 'void', params: [P('double', 'time'), P('timeUnits', 'units')] },
    { name: 'waitUntil', ret: 'void', params: [P('bool', 'condition')] },
    { name: 'stopChassis', ret: 'void', params: [P('brakeType', 'mode', 'brake')] },
    { name: 'runAsync', ret: 'void', params: [P('lambda', 'motion')], snippet: 'runAsync([]{ ' },
    { name: 'printf', ret: 'int', params: [P('const char*', 'format'), P('...', 'values')] },
  ];
  const MOTOR = [
    { name: 'spinToPosition', ret: 'void', params: [P('double', 'rotation'), P('rotationUnits', 'units'), P('bool', 'waitForCompletion', 'true')] },
    { name: 'spinFor', ret: 'void', params: [P('directionType', 'dir'), P('double', 'rotation'), P('rotationUnits', 'units'), P('bool', 'waitForCompletion', 'true')] },
    { name: 'spin', ret: 'void', params: [P('directionType', 'dir'), P('double', 'velocity', undefined), P('velocityUnits', 'units', undefined)] },
    { name: 'setVelocity', ret: 'void', params: [P('double', 'velocity'), P('percentUnits', 'units')] },
    { name: 'setPosition', ret: 'void', params: [P('double', 'value'), P('rotationUnits', 'units')] },
    { name: 'resetPosition', ret: 'void', params: [] },
    { name: 'position', ret: 'double', params: [P('rotationUnits', 'units')] },
    { name: 'stop', ret: 'void', params: [P('brakeType', 'mode')] },
    { name: 'setStopping', ret: 'void', params: [P('brakeType', 'mode')] },
  ];
  const METHODS = {
    motor: MOTOR, motor_group: MOTOR,
    digital_out: [{ name: 'set', ret: 'void', params: [P('bool', 'value')] }, { name: 'value', ret: 'int', params: [] }],
    inertial: [
      { name: 'heading', ret: 'double', params: [] }, { name: 'rotation', ret: 'double', params: [] },
      { name: 'setHeading', ret: 'void', params: [P('double', 'value'), P('rotationUnits', 'units')] },
      { name: 'setRotation', ret: 'void', params: [P('double', 'value'), P('rotationUnits', 'units')] },
      { name: 'resetRotation', ret: 'void', params: [] },
    ],
    rotation: [
      { name: 'position', ret: 'double', params: [P('rotationUnits', 'units')] }, { name: 'angle', ret: 'double', params: [] },
      { name: 'setPosition', ret: 'void', params: [P('double', 'value'), P('rotationUnits', 'units')] }, { name: 'resetPosition', ret: 'void', params: [] },
    ],
    distance: [{ name: 'objectDistance', ret: 'double', params: [P('distanceUnits', 'units')] }, { name: 'isObjectDetected', ret: 'bool', params: [] }],
    optical: [{ name: 'hue', ret: 'double', params: [] }, { name: 'isNearObject', ret: 'bool', params: [] }],
  };
  // Values that fit each parameter type, offered as soon as you reach that parameter
  const VALUES = {
    rotationUnits: ['deg', 'rev', 'degrees', 'turns'],
    timeUnits: ['msec', 'sec', 'seconds'],  // msec first: routes almost always use it
    percentUnits: ['pct', 'percent'],
    velocityUnits: ['pct', 'rpm', 'dps'],
    directionType: ['forward', 'reverse', 'fwd'],
    brakeType: ['hold', 'brake', 'coast'],
    TurnDirection: ['clockwise', 'counterclockwise'],
    MatchLoadType: ['LOAD_PIN', 'LOAD_PIN_CUP', 'LOAD_CUP'],
    MatchLoader: ['LOADER_RED_BOTTOM', 'LOADER_RED_TOP'],
    MatchLoadPinColor: ['PIN_ANY', 'PIN_RED', 'PIN_BLUE'],
    bool: ['true', 'false'],
    distanceUnits: ['inches', 'mm'],
  };
  const CONSTANTS = [...new Set(Object.values(VALUES).flat())];
  const VARIABLES = ['x_pos', 'y_pos', 'correct_angle', 'motion_running', 'odom_traveled_in'];
  const KEYWORDS = ['double', 'int', 'bool', 'void', 'static', 'const', 'auto', 'if', 'else', 'while', 'for', 'return', 'break', 'continue'];

  const sigText = f => `${f.name}(${f.params.map(p => `${p.type} ${p.name}${p.def !== undefined ? ' = ' + p.def : ''}`).join(', ')})`;

  function create(opts) {
    const ta = opts.textarea, host = opts.host;
    const pop = document.createElement('div');
    pop.className = 'ac-pop'; pop.hidden = true; pop.setAttribute('role', 'listbox');
    const hint = document.createElement('div');
    hint.className = 'ac-hint'; hint.hidden = true;
    host.append(pop, hint);
    let items = [], sel = 0, wordStart = 0, open = false;

    // ---- What's known ----
    function functions() {
      const api = (opts.robot() && opts.robot().api && opts.robot().api.functions) || [];
      return api.filter(f => !(f.doc || '').startsWith('---')).concat(EXTRA);
    }
    function devices() { return (opts.robot() && opts.robot().devices) || {}; }
    let ufKey = null, ufList = [];
    function userFunctions() {
      const src = (opts.shared() || '') + '\n' + ta.value;
      if (src === ufKey) return ufList;
      const out = [];
      ufKey = src; ufList = out;
      const re = /^[ \t]*(?:static\s+|inline\s+)*(void|double|int|bool|float)\s+(\w+)\s*\(([^)]*)\)\s*\{/gm;
      let m;
      while ((m = re.exec(src))) {
        if (['if', 'while', 'for', 'switch'].includes(m[2])) continue;
        const params = m[3].split(',').map(s => s.trim()).filter(s => s && s !== 'void').map(s => {
          const [decl, def] = s.split('=').map(x => x.trim());
          const nm = (decl.match(/(\w+)$/) || [, ''])[1];
          return P(decl.slice(0, decl.length - nm.length).trim(), nm, def);
        });
        out.push({ name: m[2], ret: m[1], params, own: true });
      }
      return out;
    }
    function lookup(callee) {
      const dot = callee.lastIndexOf('.');
      if (dot > 0) {
        const dev = devices()[callee.slice(0, dot)];
        const list = dev ? METHODS[dev.type] || [] : [];
        return list.filter(f => f.name === callee.slice(dot + 1));
      }
      return userFunctions().concat(functions()).filter(f => f.name === callee);
    }

    // ---- Where the caret is ----
    function context() {
      const pos = ta.selectionStart, text = ta.value;
      let s = pos;
      while (s > 0 && /\w/.test(text[s - 1])) s--;
      const word = text.slice(s, pos);
      let obj = null;
      if (s > 0 && text[s - 1] === '.') { let o = s - 1; while (o > 0 && /\w/.test(text[o - 1])) o--; obj = text.slice(o, s - 1); }
      // Innermost open call: walk back over balanced brackets, stopping at a statement boundary
      let depth = 0, commas = 0, call = null;
      for (let i = pos - 1; i >= 0; i--) {
        const c = text[i];
        if (c === ')' || c === ']') depth++;
        else if (c === '(' || c === '[') {
          if (depth === 0) {
            if (c === '[') break;
            let e = i; while (e > 0 && /\s/.test(text[e - 1])) e--;
            let b = e; while (b > 0 && /[\w.]/.test(text[b - 1])) b--;
            const name = text.slice(b, e);
            if (name && !/^(if|while|for|switch|return)$/.test(name)) call = { name, arg: commas };
            break;
          }
          depth--;
        } else if (depth === 0 && c === ',') commas++;
        else if (depth === 0 && (c === ';' || c === '{' || c === '}')) break;
        else if (c === '\n' && depth === 0 && i < pos - 400) break;
      }
      return { pos, wordStart: s, word, obj, call };
    }
    function inComment(pos) {
      const v = ta.value, line = v.slice(v.lastIndexOf('\n', pos - 1) + 1, pos);
      if (/\/\//.test(line.replace(/"[^"]*"/g, ''))) return true;
      return v.lastIndexOf('/*', pos - 2) > v.lastIndexOf('*/', pos - 2) || (line.split('"').length - 1) % 2 === 1;
    }

    // ---- Pixel position of a text index (monospace) ----
    let charW = 0, met = null;
    function metrics() {
      if (!met) {
        const cs = getComputedStyle(ta);
        if (!charW) { const c = document.createElement('canvas').getContext('2d'); c.font = cs.font; charW = c.measureText('0'.repeat(50)).width / 50; }
        met = { lh: parseFloat(cs.lineHeight) || 19.4, padL: parseFloat(cs.paddingLeft) || 10, padT: parseFloat(cs.paddingTop) || 8 };
      }
      return met;
    }
    function coords(index) {
      const { lh, padL, padT } = metrics();
      const v = ta.value;
      let line = 0;
      for (let i = v.indexOf('\n'); i >= 0 && i < index; i = v.indexOf('\n', i + 1)) line++;
      const lastLine = v.slice(v.lastIndexOf('\n', index - 1) + 1, index);
      let col = 0;
      for (const ch of lastLine) col = ch === '\t' ? col + 2 - (col % 2) : col + 1;
      return { x: ta.offsetLeft + padL + col * charW - ta.scrollLeft, y: ta.offsetTop + padT + line * lh - ta.scrollTop, lh };
    }
    function place(el, index, below) {
      const c = coords(index);
      el.style.left = Math.max(4, Math.min(c.x, host.clientWidth - el.offsetWidth - 4)) + 'px';
      const yBelow = c.y + c.lh + 2, yAbove = c.y - el.offsetHeight - 2;
      el.style.top = (below ? (yBelow + el.offsetHeight > host.clientHeight && yAbove > 0 ? yAbove : yBelow) : (yAbove > 0 ? yAbove : yBelow)) + 'px';
    }

    // ---- Suggestions ----
    function candidates(ctx) {
      const out = [];
      if (ctx.obj) {
        const dev = devices()[ctx.obj];
        for (const f of (dev && METHODS[dev.type]) || []) out.push({ label: f.name, kind: 'method', fn: f });
        return out;
      }
      const sig = ctx.call && lookup(ctx.call.name)[0];
      const p = sig && sig.params[Math.min(ctx.call.arg, sig.params.length - 1)];
      const fits = p && VALUES[p.type.replace(/^const\s+|[&*]$/g, '')];
      if (fits) for (const v of fits) out.push({ label: v, kind: 'value', detail: p.type, boost: true });
      // Nothing typed yet at a parameter with fixed values: just those values
      if (fits && !ctx.word) return out;
      for (const f of userFunctions()) out.push({ label: f.name, kind: 'yours', fn: f });
      const seen = new Set();
      for (const f of functions()) { if (seen.has(f.name)) continue; seen.add(f.name); out.push({ label: f.name, kind: f.unsupported ? 'unsupported' : 'rw', fn: f }); }
      for (const [name, d] of Object.entries(devices())) out.push({ label: name, kind: 'device', detail: d.type.replace('_', ' ') });
      for (const v of VARIABLES) out.push({ label: v, kind: 'variable', detail: 'double' });
      for (const c of CONSTANTS) if (!fits || !fits.includes(c)) out.push({ label: c, kind: 'value' });
      for (const k of KEYWORDS) out.push({ label: k, kind: 'keyword' });
      return out;
    }
    function filter(list, word) {
      const w = word.toLowerCase();
      const scored = [];
      for (const [idx, it] of list.entries()) {
        const l = it.label.toLowerCase();
        let s = l.startsWith(w) ? 0 : l.includes(w) ? 1 : -1;
        if (s < 0 && w) {
          // Initials, like "wut" for waitUntilTraveled
          const caps = it.label.replace(/[a-z0-9_]/g, '').toLowerCase();
          s = (it.label[0].toLowerCase() + caps).startsWith(w) ? 2 : -1;
        }
        if (s < 0 || (w && l === w && !it.fn)) continue;
        scored.push([s - (it.boost ? 0.5 : 0) + (it.kind === 'keyword' ? 0.4 : 0) + (it.kind === 'unsupported' ? 0.3 : 0), it, idx]);
      }
      // Best match first; among equals, shorter names when you've typed something, else the listed order
      scored.sort((a, b) => a[0] - b[0] || (w && !(a[1].boost && b[1].boost) ? a[1].label.length - b[1].label.length : 0) || a[2] - b[2]);
      const uniq = [], seen = new Set();
      for (const [, it] of scored) if (!seen.has(it.label)) { seen.add(it.label); uniq.push(it); }
      return uniq.slice(0, 9);
    }
    function render() {
      pop.replaceChildren();
      items.forEach((it, i) => {
        const row = document.createElement('div');
        row.className = 'ac-item' + (i === sel ? ' sel' : '') + ' k-' + it.kind;
        row.setAttribute('role', 'option');
        const name = document.createElement('span'); name.className = 'ac-name'; name.textContent = it.label;
        const det = document.createElement('span'); det.className = 'ac-detail';
        det.textContent = it.fn ? '(' + it.fn.params.map(p => p.type + ' ' + p.name).join(', ') + ')' + (it.kind === 'unsupported' ? '  not in Route Lab yet' : '')
          : (it.detail || it.kind);
        row.append(name, det);
        row.addEventListener('mousedown', e => { e.preventDefault(); sel = i; accept(); });
        pop.append(row);
      });
      const cur = items[sel];
      if (cur && cur.fn) {
        const doc = DOCS[cur.fn.name] || cur.fn.doc;
        if (doc) { const d = document.createElement('div'); d.className = 'ac-doc'; d.textContent = doc; pop.append(d); }
      }
    }
    function show(force) {
      const ctx = context();
      if (inComment(ctx.pos)) { close(); return; }
      if (!force && !ctx.word && !ctx.obj) {
        // Right after "(" or ", " in a call whose parameter takes fixed values (units, directions...)
        const sig = ctx.call && lookup(ctx.call.name)[0];
        const p = sig && sig.params[Math.min(ctx.call.arg, sig.params.length - 1)];
        const prev = ta.value.slice(0, ctx.pos).replace(/[ \t]+$/, '').slice(-1);
        if (!(p && VALUES[p.type] && (prev === '(' || prev === ','))) { close(); return; }
      }
      wordStart = ctx.wordStart;
      items = filter(candidates(ctx), ctx.word);
      if (!items.length) { close(); return; }
      sel = 0; open = true; pop.hidden = false;
      render();
      place(pop, wordStart, true);
    }
    function close() { open = false; pop.hidden = true; }
    function accept() {
      const it = items[sel];
      if (!it) return;
      const pos = ta.selectionStart, text = ta.value;
      let end = pos;
      while (end < text.length && /\w/.test(text[end])) end++;
      let insert = it.label;
      const hasParen = text[end] === '(';
      if (it.fn && !hasParen) insert = it.fn.snippet || (it.label + (it.fn.params.length ? '(' : '()'));
      ta.setRangeText(insert, wordStart, end, 'end');
      close();
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.focus();
      updateHint();
    }

    // ---- Parameter hint ----
    function updateHint() {
      const ctx = context();
      const sigs = ctx.call && !inComment(ctx.pos) ? lookup(ctx.call.name) : [];
      if (!sigs.length) { hint.hidden = true; return; }
      hint.replaceChildren();
      // Overloads: the ones that can take this many arguments first
      const fitting = sigs.filter(f => f.params.length > ctx.call.arg || f.params.some(p => p.type === '...'));
      for (const f of (fitting.length ? fitting : sigs).slice(0, 3)) {
        const line = document.createElement('div');
        line.className = 'ac-sig';
        line.append(document.createTextNode((f.ret ? f.ret + ' ' : '') + ctx.call.name + '('));
        f.params.forEach((p, i) => {
          if (i) line.append(document.createTextNode(', '));
          const s = document.createElement('span');
          if (i === ctx.call.arg) s.className = 'ac-cur';
          if (p.def !== undefined) s.classList.add('ac-opt');
          s.textContent = `${p.type} ${p.name}${p.def !== undefined ? ' = ' + p.def : ''}`;
          line.append(s);
        });
        line.append(document.createTextNode(')'));
        hint.append(line);
      }
      const f = (fitting.length ? fitting : sigs)[0];
      const p = f.params[ctx.call.arg];
      if (p && VALUES[p.type]) {
        const d = document.createElement('div'); d.className = 'ac-doc'; d.textContent = p.name + ': ' + VALUES[p.type].join(', ');
        hint.append(d);
      } else if (ctx.call.arg >= f.params.length && !f.params.some(q => q.type === '...')) {
        const d = document.createElement('div'); d.className = 'ac-doc ac-warn'; d.textContent = 'Too many arguments: ' + ctx.call.name + ' takes ' + f.params.length + '.';
        hint.append(d);
      }
      hint.hidden = false;
      place(hint, ctx.pos, false);
    }

    // ---- Events ----
    ta.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key === ' ') { e.preventDefault(); show(true); updateHint(); return; }
      if (pending && ['Enter', 'Tab', 'ArrowDown', 'ArrowUp', 'Escape'].includes(e.key)) flush();
      if (!open) { if (e.key === 'Escape' && !hint.hidden) { hint.hidden = true; e.stopImmediatePropagation(); } return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); e.stopImmediatePropagation();
        sel = (sel + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length; render(); return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (e.ctrlKey || e.metaKey) return;
        e.preventDefault(); e.stopImmediatePropagation(); accept(); return;
      }
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); }
    }, true);
    // After a change: the popup and the hint. On a slow computer (low power) this waits until typing
    // pauses for a moment, so each key only costs the textarea's own work.
    let pending = null, pendingTimer = 0;
    function afterInput(e) {
      if (e.inputType && e.inputType.startsWith('delete') && !open) { updateHint(); return; }
      const c = ta.value[ta.selectionStart - 1];
      if (c && /[\w.]/.test(c)) show(false);
      else if (c === '(' || c === ',' || c === ' ') { close(); show(false); }
      else close();
      updateHint();
    }
    function flush() { clearTimeout(pendingTimer); if (pending) { const e = pending; pending = null; afterInput(e); } }
    ta.addEventListener('input', e => {
      if (!(opts.lowPower && opts.lowPower())) { afterInput(e); return; }
      pending = { inputType: e.inputType };
      clearTimeout(pendingTimer);
      pendingTimer = setTimeout(flush, 140);
    });
    ta.addEventListener('click', () => { close(); updateHint(); });
    ta.addEventListener('keyup', e => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) || (!open && /^Arrow/.test(e.key))) updateHint(); });
    ta.addEventListener('scroll', () => { if (open) place(pop, wordStart, true); if (!hint.hidden) updateHint(); });
    ta.addEventListener('blur', () => { setTimeout(() => { if (document.activeElement !== ta) { close(); hint.hidden = true; } }, 120); });

    return { close, refresh: () => { charW = 0; met = null; } };
  }

  root.RWComplete = { create, sigText };
})(typeof window !== 'undefined' ? window : globalThis);
