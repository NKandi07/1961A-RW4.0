// Route Lab: turns the C++ that autonomous routines are written in into JavaScript that runs on
// the simulated robot. It handles what routes use: functions, variables (double/int/bool/auto,
// static), if/for/while, math, lambdas ([]{ ... }), device calls, enums like vex::fwd, and comments.
// Every line stays on the same line number, so errors point at the C++ the user wrote.
(function (root) {
  'use strict';

  // Functions and methods that wait (become `await`)
  const ASYNC_FUNCS = ['wait', 'waitUntil', 'driveTo', 'turnToAngle', 'moveToPoint', 'boomerang', 'swing', 'curveCircle', 'turnToPoint',
    'waitForMotion', 'waitUntilTraveled', 'waitUntilTurned', 'waitUntilNear', 'runAsync', 'correctHeading',
    'driveProfiled', 'turnProfiled', 'followPath', 'followPathRamsete', 'strafe', 'strafeToPose', 'join'];
  const ASYNC_METHODS = ['spinToPosition', 'spinFor', 'spinTo', 'rotateTo', 'rotateFor', 'join', 'sleep'];
  const TYPES = 'double|float|int|long|short|unsigned|bool|auto|char|size_t|uint32_t|int32_t|int64_t|std::string|string|vex::thread|thread';
  const ENUM_SCOPES = ['vex', 'std', 'directionType', 'brakeType', 'velocityUnits', 'rotationUnits', 'timeUnits', 'voltageUnits',
    'percentUnits', 'distanceUnits', 'TurnDirection', 'this_thread', 'ledState', 'analogUnits', 'currentUnits', 'torqueUnits', 'temperatureUnits'];

  // Splits code into segments that are code, strings or comments, so rewrites only touch code
  function segments(src) {
    const out = [];
    let i = 0, start = 0;
    const push = (end, kind) => { if (end > start) out.push({ kind, text: src.slice(start, end) }); start = end; };
    while (i < src.length) {
      const c = src[i], n = src[i + 1];
      if (c === '/' && n === '/') { push(i, 'code'); while (i < src.length && src[i] !== '\n') i++; push(i, 'comment'); continue; }
      if (c === '/' && n === '*') { push(i, 'code'); i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; push(Math.min(i, src.length), 'comment'); continue; }
      if (c === '"' || c === "'") {
        push(i, 'code');
        const q = c; i++;
        while (i < src.length && src[i] !== q && src[i] !== '\n') { if (src[i] === '\\') i++; i++; }
        i++;
        push(Math.min(i, src.length), 'string');
        continue;
      }
      i++;
    }
    push(src.length, 'code');
    return out;
  }
  const mapCode = (src, fn) => segments(src).map(s => (s.kind === 'code' ? fn(s.text) : s.text)).join('');
  // Comments become blank (keeping newlines) so they can't hide anything from the checks
  const blankComments = src => segments(src).map(s => (s.kind === 'comment' ? s.text.replace(/[^\n]/g, ' ') : s.text)).join('');

  // Comments and string contents blank (same length and lines), for reading the code's structure
  const blankAll = src => segments(src).map(s => (s.kind === 'code' ? s.text : s.text.replace(/[^\n]/g, ' '))).join('');

  // Puts __ln(N); at the start of each statement line inside a function, so a run can record
  // which line ran last. Only where a statement can start (after ; { or } and directly inside a
  // block), so it never splits an if without braces, an else, or a multi-line expression.
  function addLineMarks(code) {
    const lines = code.split('\n'), plain = blankAll(code).split('\n');
    const stack = [];
    let prevEnd = '';
    for (let i = 0; i < lines.length; i++) {
      const p = plain[i], t = p.trim();
      if (t && stack.length && stack[stack.length - 1] === '{' && (prevEnd === ';' || prevEnd === '{' || prevEnd === '}') &&
          !/^(?:\}|else\b|case\b|default\b|\)|\.|&&|\|\||\?|:|,)/.test(t) && !(prevEnd === '}' && /^while\b/.test(t))) {
        const ind = lines[i].match(/^[ \t]*/)[0];
        lines[i] = ind + `__ln(${i + 1}); ` + lines[i].slice(ind.length);
      }
      for (const c of p) {
        if (c === '{' || c === '(' || c === '[') stack.push(c);
        else if (c === '}' || c === ')' || c === ']') stack.pop();
      }
      if (t) prevEnd = t[t.length - 1];
    }
    return lines.join('\n');
  }

  // Index of the bracket that closes the one at `open`
  function matchClose(code, open) {
    const pair = { '(': ')', '{': '}', '[': ']' }[code[open]];
    let depth = 0;
    for (let i = open; i < code.length; i++) {
      if (code[i] === code[open]) depth++;
      else if (code[i] === pair) { depth--; if (depth === 0) return i; }
    }
    return -1;
  }
  const lineOf = (code, index) => code.slice(0, index).split('\n').length;

  function translate(cpp) {
    const problems = [];
    // Preprocessor lines (#include "vex.h") go first, keeping the line
    let code = cpp.replace(/\r\n?/g, '\n').replace(/^[ \t]*#.*$/gm, '');
    const plain = blankComments(code);

    // Things it can't run, with the line they're on
    const checks = [
      [/->/, 'pointers (->) aren\'t supported'],
      [/\bnew\s+\w/, '"new" isn\'t supported'],
      [/\b(class|struct|template|typedef|union|goto)\b/, '"$1" isn\'t supported in route code'],
      [/\b(?:double|int|float|bool)\s+\w+\s*\[/, 'arrays aren\'t supported; use separate variables'],
      [/\b(?:double|int|float|bool)\s*&\s*\w+/, 'reference parameters (&) aren\'t supported'],
    ];
    plain.split('\n').forEach((line, i) => {
      if (/^\s*#/.test(line)) return;
      for (const [re, msg] of checks) {
        const m = re.exec(line);
        if (m) problems.push({ line: i + 1, message: msg.replace('$1', m[1] || '') });
      }
    });

    // Function names defined in this code (they await like the motion functions)
    const userFuncs = [];
    const fnRe = new RegExp(`^[ \\t]*(?:static\\s+|inline\\s+)*(?:void|${TYPES})\\s+(\\w+)\\s*\\(([^)]*)\\)\\s*\\{`, 'gm');
    let m;
    while ((m = fnRe.exec(plain))) if (!['if', 'while', 'for', 'switch'].includes(m[1])) userFuncs.push(m[1]);
    // Lambdas stored in variables: auto f = []{...};
    const lambdaVarRe = /\b(?:auto|std::function<[^>]*>)\s+(\w+)\s*=\s*\[[^\]]*\]/g;
    while ((m = lambdaVarRe.exec(plain))) userFuncs.push(m[1]);
    const asyncNames = new Set(ASYNC_FUNCS.concat(userFuncs));

    code = mapCode(code, c => {
      // Preprocessor and using lines: keep the line, drop the content
      c = c.replace(/^[ \t]*#.*$/gm, '').replace(/^[ \t]*using\s+namespace\s+\w+\s*;/gm, '');
      // Forward declarations: void foo(); / double bar(double x);
      c = c.replace(new RegExp(`^[ \\t]*(?:extern\\s+)?(?:void|${TYPES})\\s+\\w+\\s*\\([^)]*\\)\\s*;`, 'gm'), '');
      // Scoped enums and namespaces: vex::fwd, directionType::rev (the direction), brakeType::hold
      c = c.replace(/\b(?:vex::)?directionType::rev\b/g, 'reverse');
      for (let k = 0; k < 3; k++) c = c.replace(new RegExp(`\\b(?:${ENUM_SCOPES.join('|')})::`, 'g'), '');
      // Function definitions
      c = c.replace(new RegExp(`^([ \\t]*)(?:static\\s+|inline\\s+)*(?:void|${TYPES})\\s+(\\w+)\\s*\\(([^)]*)\\)(\\s*)\\{`, 'gm'), (all, ind, name, params, sp) => {
        if (['if', 'while', 'for', 'switch'].includes(name)) return all;
        const ps = params.trim() === 'void' ? '' : params.split(',').map(p => p.trim()).filter(Boolean)
          .map(p => p.replace(new RegExp(`^(?:const\\s+)?(?:${TYPES})\\s+`), '')).join(', ');
        return `${ind}async function ${name}(${ps})${sp}{`;
      });
      // Lambdas: []{ ... }, [&]() { ... }
      c = c.replace(/\[[^\]\n]*\]\s*(?:\(\s*\))?\s*(?:->\s*\w+\s*)?\{/g, 'async () => {');
      // Declarations: (static|const) double a = 1, b;  for (int i = 0; ...)
      c = c.replace(new RegExp(`(^|[;{(]\\s*|\\n\\s*)(?:static\\s+)?(?:const\\s+)?(?:std::function<[^>]*>|${TYPES})\\s+(?=[A-Za-z_])`, 'g'), '$1let ');
      // C-style casts and static_cast
      c = c.replace(/\((?:int|double|float|bool|long|unsigned)\)\s*/g, '').replace(/static_cast<\w+>/g, '');
      // Numbers like 1.0f
      c = c.replace(/\b(\d+\.?\d*)[fF]\b/g, '$1');
      c = c.replace(/\bnullptr\b|\bNULL\b/g, 'null');
      c = c.replace(/\bstd::/g, '').replace(/\b(?:this_thread::sleep_for|task::sleep)\s*\(/g, 'await task.sleep(');
      // await everything that waits
      c = c.replace(/(\.)?\b([A-Za-z_]\w*)\s*\(/g, (all, dot, name) => {
        if (dot) return ASYNC_METHODS.includes(name) ? all : all;
        return asyncNames.has(name) ? `await ${name}(` : all;
      });
      c = c.replace(/\b([A-Za-z_][\w.\[\]]*)\.(spinToPosition|spinFor|spinTo|rotateTo|rotateFor|join)\s*\(/g, 'await $1.$2(');
      c = c.replace(/\bawait\s+await\b/g, 'await');
      c = c.replace(/\bfunction\s+await\s+/g, 'function ');
      return c;
    });

    // waitUntil(cond) is a macro: its condition is checked again and again
    let idx;
    let guard = 0;
    while ((idx = code.indexOf('await waitUntil(')) >= 0 && guard++ < 500) {
      const open = idx + 'await waitUntil'.length;
      const close = matchClose(code, open);
      if (close < 0) break;
      const inner = code.slice(open + 1, close);
      code = code.slice(0, idx) + `await __waitUntil(() => (${inner}))` + code.slice(close + 1);
    }

    // Loops get a guard so one that never waits stops with a message instead of freezing the page
    const loopRe = /\b(while|for)\s*\(/g;
    let out = '', last = 0;
    const codeOnly = blankComments(code);
    while ((m = loopRe.exec(codeOnly))) {
      const open = m.index + m[0].length - 1;
      const close = matchClose(codeOnly, open);
      if (close < 0) continue;
      let j = close + 1;
      while (j < codeOnly.length && /\s/.test(codeOnly[j])) j++;
      if (codeOnly[j] === '{') {
        out += code.slice(last, j + 1) + ' __guard();';
        last = j + 1;
      }
    }
    code = out + code.slice(last);
    code = addLineMarks(code);

    return { js: code, functions: userFuncs.filter(f => !/^[A-Z]/.test(f)), problems };
  }

  // Builds the runnable module: function name -> async function, run against the runtime object
  function compile(cpp, rt) {
    const { js, functions, problems } = translate(cpp);
    if (problems.length) {
      const err = new Error(problems.map(p => `Line ${p.line}: ${p.message}`).join('\n'));
      err.problems = problems;
      throw err;
    }
    const names = functions.filter(f => /^[A-Za-z_]\w*$/.test(f));
    const body = `with (rt) {${js}\nreturn { ${names.map(n => `${n}: typeof ${n} === 'function' ? ${n} : undefined`).join(', ')} };\n}`;
    let factory;
    try {
      // eslint-disable-next-line no-new-func
      factory = new Function('rt', body);
    } catch (e) {
      const err = new Error('The route has a syntax problem: ' + e.message + '. Check brackets, semicolons and parentheses.');
      err.syntax = true;
      throw err;
    }
    if (!rt.__ln) rt.__ln = () => {};
    rt.__waitUntil = async cond => { while (!cond()) await rt.wait(5, rt.msec); };
    return { functions: factory(rt), names, js };
  }

  // Pulls each top-level function (with the comment block above it) out of a C++ file
  function splitFunctions(cpp) {
    const src = cpp.replace(/\r\n?/g, '\n');
    const plain = blankComments(src);
    const re = new RegExp(`^[ \\t]*(?:static\\s+|inline\\s+)*(?:void|${TYPES})\\s+(\\w+)\\s*\\([^)]*\\)\\s*\\{`, 'gm');
    const found = [];
    let m;
    while ((m = re.exec(plain))) {
      if (['if', 'while', 'for', 'switch'].includes(m[1])) continue;
      const open = plain.indexOf('{', m.index + m[0].length - 1);
      const close = matchClose(plain, open);
      if (close < 0) continue;
      // Include a comment block right above
      let start = m.index;
      const before = src.slice(0, start);
      // Only the one comment block directly above, and not commented-out code
      const cm = /(\/\*(?:(?!\*\/)[\s\S])*\*\/[ \t]*\n|(?:[ \t]*\/\/[^\n]*\n)+)$/.exec(before);
      if (cm && !/[{}]/.test(cm[0])) start -= cm[0].length;
      found.push({ name: m[1], start, end: close + 1, text: src.slice(start, close + 1) });
      re.lastIndex = close;
    }
    return found;
  }

  root.RWTranslate = { translate, compile, splitFunctions };
})(typeof window !== 'undefined' ? window : globalThis);
