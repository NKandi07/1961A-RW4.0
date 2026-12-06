// Route Lab: syntax colors for the route editor, modeled on VS Code's Dark+ / Light+ themes.
// The <textarea> stays the real editor (its own text is transparent); a <pre> with the same font,
// padding and scroll position sits right under it and shows the colored code.
(function (root) {
  'use strict';

  const TYPES = new Set(['void', 'double', 'int', 'bool', 'float', 'long', 'unsigned', 'char', 'auto', 'static', 'const', 'inline', 'extern', 'struct', 'enum', 'class', 'namespace', 'using', 'std']);
  const CONTROL = new Set(['if', 'else', 'while', 'for', 'do', 'return', 'break', 'continue', 'switch', 'case', 'default']);
  const WAITS = new Set(['wait', 'waitUntil', 'waitForMotion', 'waitUntilTraveled', 'waitUntilTurned', 'waitUntilNear', 'sleep', 'sleep_for']);
  const ASYNC = new Set(['runAsync', 'cancelMotion', 'isMotionRunning', 'thread', 'task']);
  const VALUES = new Set(['true', 'false', 'nullptr', 'NULL', 'deg', 'degrees', 'rev', 'turns', 'msec', 'sec', 'seconds', 'pct', 'percent', 'rpm', 'dps', 'volt', 'mV',
    'forward', 'fwd', 'reverse', 'hold', 'brake', 'coast', 'clockwise', 'counterclockwise', 'shortest', 'M_PI', 'inches', 'mm']);
  const MATH = new Set(['fabs', 'abs', 'sqrt', 'hypot', 'sin', 'cos', 'tan', 'atan', 'atan2', 'asin', 'acos', 'pow', 'fmin', 'fmax', 'min', 'max', 'round', 'floor', 'ceil', 'fmod', 'exp', 'log', 'printf']);

  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  function create(opts) {
    const ta = opts.textarea, host = opts.host;
    const pre = document.createElement('pre');
    pre.className = 'hl-pre'; pre.setAttribute('aria-hidden', 'true');
    host.insertBefore(pre, ta);
    ta.classList.add('hl-on');

    // Names that change with the robot and the code
    let commandNames = null, deviceNames = null;
    function known() {
      const robot = opts.robot() || {};
      if (!commandNames) {
        commandNames = new Set(((robot.api && robot.api.functions) || []).map(f => f.name));
        for (const n of ['stopChassis', 'driveChassis', 'setPose', 'matchLoad', 'getInertialHeading']) commandNames.add(n);
        for (const n of WAITS) commandNames.delete(n);
        for (const n of ASYNC) commandNames.delete(n);
        deviceNames = new Set(Object.keys(robot.devices || {}));
      }
    }
    let customKey = null, customSet = null;
    function customNames(src) {
      if (src === customKey) return customSet;
      const out = new Set();
      const re = /^[ \t]*(?:static\s+|inline\s+)*(?:void|double|int|bool|float)\s+(\w+)\s*\([^)]*\)\s*\{/gm;
      let m;
      while ((m = re.exec(src))) if (!CONTROL.has(m[1])) out.add(m[1]);
      customKey = src; customSet = out;
      return out;
    }

    // Lines in view: only those (and a margin) get colored. The rest of the <pre> is empty lines of the
    // same height, so a long route costs about the same as a short one on every keystroke.
    const MARGIN = 60;
    let lineH = 0, padT = 8, shown = [0, -1];
    function viewLines() {
      if (!lineH) { const cs = getComputedStyle(ta); lineH = parseFloat(cs.lineHeight) || 19.375; padT = parseFloat(cs.paddingTop) || 8; }
      const first = Math.max(0, Math.floor((ta.scrollTop - padT) / lineH));
      return [first, first + Math.ceil(ta.clientHeight / lineH) + 1];
    }

    function render(full) {
      known();
      const custom = customNames((opts.shared() || '') + '\n' + full);
      // Line starts, and the window of lines to color
      const starts = [0];
      for (let i = full.indexOf('\n'); i >= 0; i = full.indexOf('\n', i + 1)) starts.push(i + 1);
      const [v0, v1] = viewLines();
      let a = Math.max(0, v0 - MARGIN);
      const b = Math.min(starts.length - 1, v1 + MARGIN);
      // Start before a /* comment that's still open at the window's top
      const open = full.lastIndexOf('/*', starts[a]);
      if (open >= 0 && full.lastIndexOf('*/', starts[a]) < open) { while (a > 0 && starts[a] > open) a--; }
      shown = [a, b];
      const end = b + 1 < starts.length ? starts[b + 1] - 1 : full.length;
      const text = full.slice(starts[a], end);
      // Comments, strings, preprocessor lines, numbers, member names after '.', identifiers
      const re = /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|(?![\s\S])))|("(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?)|(^[ \t]*#[^\n]*)|(\b\d+(?:\.\d*)?(?:[eE][-+]?\d+)?[fF]?\b|\.\d+\b)|(\.)([A-Za-z_]\w*)|([A-Za-z_]\w*)/gm;
      let out = '', last = 0, m;
      const span = (cls, s) => `<span class="hl-${cls}">${esc(s)}</span>`;
      while ((m = re.exec(text))) {
        out += esc(text.slice(last, m.index));
        last = re.lastIndex;
        if (m[1] !== undefined) out += span('comment', m[1]);
        else if (m[2] !== undefined) out += span('string', m[2]);
        else if (m[3] !== undefined) out += span('directive', m[3]);
        else if (m[4] !== undefined) out += span('number', m[4]);
        else if (m[5] !== undefined) {
          // device.method(...) is a command; other members stay plain
          const name = m[6], call = /^\s*\(/.test(text.slice(last, last + 40));
          out += '.' + (call ? span(WAITS.has(name) ? 'wait' : 'command', name) : esc(name));
        } else {
          const w = m[7], call = /^\s*\(/.test(text.slice(last, last + 40));
          let cls = null;
          if (TYPES.has(w)) cls = 'type';
          else if (CONTROL.has(w)) cls = 'control';
          else if (WAITS.has(w)) cls = 'wait';
          else if (ASYNC.has(w)) cls = 'async';
          else if (custom.has(w)) cls = 'custom';
          else if (commandNames.has(w)) cls = 'command';
          else if (deviceNames.has(w)) cls = 'device';
          else if (VALUES.has(w) || /^[A-Z][A-Z0-9_]+$/.test(w)) cls = 'value';
          else if (call && MATH.has(w)) cls = 'command';
          else if (call) cls = 'command';
          out += cls ? span(cls, w) : esc(w);
        }
      }
      out += esc(text.slice(last));
      // A trailing newline needs a character after it for the <pre> to keep the same height
      pre.innerHTML = '\n'.repeat(a) + out + '\n'.repeat(starts.length - 1 - b) + '\n ';
    }

    function syncBox() {
      pre.style.left = ta.offsetLeft + 'px';
      pre.style.top = ta.offsetTop + 'px';
      pre.style.width = ta.clientWidth + 'px';
      pre.style.height = ta.clientHeight + 'px';
    }
    function syncScroll() { pre.scrollTop = ta.scrollTop; pre.scrollLeft = ta.scrollLeft; }

    // Code also changes without an input event (opening a route, restoring a version), so check the
    // value a few times a second; typing re-colors right away through the input event
    let lastText = null;
    function frame() {
      const v = ta.value;
      if (v !== lastText) { lastText = v; render(v); syncScroll(); }
    }
    // Scrolling past the colored lines colors the new ones (once per frame at most)
    let scrollQueued = false;
    ta.addEventListener('scroll', () => {
      syncScroll();
      if (scrollQueued) return;
      const [v0, v1] = viewLines();
      if (v0 >= shown[0] && v1 <= shown[1]) return;
      scrollQueued = true;
      requestAnimationFrame(() => { scrollQueued = false; render(ta.value); syncScroll(); });
    });
    ta.addEventListener('input', () => { lastText = ta.value; render(lastText); syncScroll(); });
    if (window.ResizeObserver) new ResizeObserver(() => { syncBox(); syncScroll(); if (lastText !== null) render(ta.value); syncScroll(); }).observe(ta);
    window.addEventListener('resize', syncBox);
    syncBox();
    frame();
    setInterval(frame, 300);
    return { refresh() { commandNames = null; lastText = null; lineH = 0; } };
  }

  root.RWHighlight = { create };
})(typeof window !== 'undefined' ? window : globalThis);
