// Route Lab: the field view (top-down canvas and optional 3D), adapted from sim/viewer.html.
// Shows a run's replay data, the last run as a faint ghost, or a start-pose preview.
(function (root) {
  'use strict';
  const D2R = Math.PI / 180;

  function create(opts) {
    const canvas = opts.canvas, host3d = opts.host3d;
    const ctx = canvas.getContext('2d');
    // Theme colors, looked up once and kept until the theme changes (reading them from the page on
    // every draw was the top view's biggest cost on slow machines)
    const cssCache = new Map();
    const css = n => { let c = cssCache.get(n); if (c === undefined) { c = getComputedStyle(document.documentElement).getPropertyValue(n).trim(); cssCache.set(n, c); } return c; };
    const themeChanged = () => { cssCache.clear(); draw(); };
    if (window.matchMedia) { const mq = window.matchMedia('(prefers-color-scheme: dark)'); if (mq.addEventListener) mq.addEventListener('change', themeChanged); }
    if (window.MutationObserver) new MutationObserver(themeChanged).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    // Low power: draw at 1 pixel per CSS pixel and keep the 3D view light
    let lowPower = false;
    const pixelRatio = () => lowPower ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    let field = opts.field, mech = opts.mechanisms;
    let SIM = null, ghost = null, index = 0, preview = null;
    let objTrack = [], toggleTrack = [];
    let mode3d = false, three = null, dirty3d = true;
    let onPick = null;

    const half = () => field.field.half;
    const colorVar = c => css(c === 'red' ? '--red' : c === 'blue' ? '--blue' : c === 'yellow' ? '--yellow' : '--goal-black');
    function lastAt(list, sample) {
      let lo = 0, hi = list.length - 1, found = -1;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (list[mid][0] <= sample) { found = mid; lo = mid + 1; } else hi = mid - 1; }
      return found < 0 ? null : list[found];
    }
    let indexedFrames = 0, indexedToggles = 0;
    function index_(data) {
      objTrack = []; toggleTrack = []; indexedFrames = 0; indexedToggles = 0;
      if (!data || !data.game) return;
      data.game.objects.forEach(() => objTrack.push([]));
      field.toggles.forEach(() => toggleTrack.push([]));
      indexMore(data);
    }
    // A live run's frames keep growing: index only the new ones
    function indexMore(data) {
      const fr = data.game.frames, tg = data.game.toggles;
      while (objTrack.length < data.game.objects.length) objTrack.push([]);  // Match Loads add objects
      for (; indexedFrames < fr.length; indexedFrames++) objTrack[fr[indexedFrames][1]].push(fr[indexedFrames]);
      for (; indexedToggles < tg.length; indexedToggles++) toggleTrack[tg[indexedToggles][1]].push(tg[indexedToggles]);
    }
    function objectsAt(sample) {
      if (!SIM || !SIM.game) return [];
      const out = [];
      for (let id = 0; id < objTrack.length; id++) {
        const f = lastAt(objTrack[id], sample);
        if (!f || f[7] === 4) continue;
        const o = SIM.game.objects[id];
        out.push({ id, pin: o[0] === 1, bottom: o[1], top: o[2], opaqueUp: o[3] === 1, x: f[2], y: f[3], z: f[4], angle: f[5], lying: f[6] === 1, state: f[7] });
      }
      return out;
    }
    const toggleAngle = (i, sample) => { const f = toggleTrack[i] && lastAt(toggleTrack[i], sample); return f ? f[2] : 0; };
    const touchUnsets = () => !!(mech && mech.toggle_roller && mech.toggle_roller.touch_unsets_toggle === true);
    const toggleTouched = (i, sample) => { const f = toggleTrack[i] && lastAt(toggleTrack[i], sample); return !!(f && f[3]); };
    // The color it counts as: a Toggle a Robot touches isn't set to any color (SC4b), so yellow
    function toggleColor(i, sample) {
      if (toggleTouched(i, sample) && touchUnsets()) return 'yellow';
      const a = toggleAngle(i, sample), n = Math.round(a / 120);
      if (Math.abs(a - n * 120) > (field.toggle_shape.set_tolerance_deg || 12)) return 'yellow';
      return field.toggles[i].faces[((n % 3) + 3) % 3];
    }

    // ---- Top view ----
    let scale = 1;
    const pad = 6;
    const px = (x, y) => [(x + half()) * scale + pad, (half() - y) * scale + pad];
    const unpx = (cx, cy) => [(cx - pad) / scale - half(), half() - (cy - pad) / scale];
    function resize() {
      const w = canvas.clientWidth || 560;
      const ratio = pixelRatio();
      canvas.width = w * ratio; canvas.height = w * ratio;
      canvas.style.height = w + 'px';
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      scale = (w - 2 * pad) / (2 * half());
      if (three) three.size();
      draw();
    }
    function line(points, color, width, dash = []) {
      ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash); ctx.lineJoin = 'round';
      ctx.beginPath();
      points.forEach((p, i) => { const [x, y] = px(p[0], p[1]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.stroke(); ctx.restore();
    }
    function octagon(x, y, r, fill) {
      ctx.beginPath();
      for (let k = 0; k < 8; k++) { const a = (k + 0.5) * Math.PI / 4; const [qx, qy] = px(x + r * Math.cos(a), y + r * Math.sin(a)); k ? ctx.lineTo(qx, qy) : ctx.moveTo(qx, qy); }
      ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
    }
    function drawField(sample) {
      const w = canvas.clientWidth || 560, H = half();
      ctx.fillStyle = css('--field-edge'); ctx.fillRect(0, 0, w, w);
      const tile = 2 * H / 6;
      for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) {
        const [x, y] = px(-H + i * tile, H - j * tile);
        ctx.fillStyle = css('--tile'); ctx.fillRect(x + 0.5, y + 0.5, tile * scale - 1, tile * scale - 1);
      }
      const tape = css('--tape'), m = field.field.midfield_half_diagonal, c = m / 2, lz = H - field.field.load_zone_size;
      ctx.save(); ctx.globalAlpha = 0.9;
      line([[0, m], [m, 0], [0, -m], [-m, 0], [0, m]], tape, 1.5);
      for (const off of [-0.9, 0.9]) {
        const o = off / Math.SQRT2;
        line([[-lz + o, lz + o], [-c + o, c + o]], tape, 1.2);
        line([[c + o, -c + o], [lz + o, -lz + o]], tape, 1.2);
      }
      line([[-lz, -lz], [-c, -c]], tape, 1.2);
      line([[c, c], [lz, lz]], tape, 1.2);
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) line([[sx * H, sy * lz], [sx * lz, sy * lz], [sx * lz, sy * H]], css(sx < 0 ? '--red' : '--blue'), 2);
      ctx.restore();
      const r = field.goal_base.across_flats / 2 / Math.cos(Math.PI / 8);
      for (const g of field.goals) { octagon(g.x, g.y, r, colorVar(g.color)); octagon(g.x, g.y, field.goal_base.opening_diameter / 2, css('--tile')); }
      const ls = field.loader_shape;
      for (const l of field.loaders) {
        const [bx, by] = px(l.x - ls.depth / 2, l.y + ls.width / 2);
        ctx.strokeStyle = css(l.alliance === 'red' ? '--red' : '--blue'); ctx.lineWidth = 2;
        ctx.strokeRect(bx, by, ls.depth * scale, ls.width * scale);
      }
      ctx.strokeStyle = css('--wall'); ctx.lineWidth = 3;
      const [x0, y0] = px(-H, H);
      ctx.strokeRect(x0, y0, 2 * H * scale, 2 * H * scale);
      field.toggles.forEach((t, i) => drawToggleBar(t, colorVar(SIM ? toggleColor(i, sample) : 'yellow'), SIM && touchUnsets() && toggleTouched(i, sample)));
    }
    // Toggle as a wide bar along its wall (drawn bigger than life so its color is easy to read)
    // touched: a Robot is touching it, so it counts as yellow whatever face shows (SC4b): dashed stripes
    function drawToggleBar(t, color, touched) {
      const L = field.toggle_shape.length / 2, inset = 1.6, sx = Math.sign(t.x), sy = Math.sign(t.y);
      const pts = t.axis === 'x' ? [[t.x - L, t.y - sy * inset], [t.x + L, t.y - sy * inset]]
                                 : [[t.x - sx * inset, t.y - L], [t.x - sx * inset, t.y + L]];
      const w = Math.max(9, 3.4 * scale);
      ctx.save(); ctx.lineCap = 'round';
      line(pts, css('--wall'), w + 3);
      line(pts, color, w);
      if (touched) { ctx.lineCap = 'butt'; line(pts, css('--wall'), w * 0.45, [5, 5]); }
      ctx.restore();
    }
    // Little bubble next to each Goal: how many Pin halves of each color show on it
    function drawPinBubbles(objs) {
      // Count what SHOWS, like the scoring does: a half sitting in the Goal or inside an opaque-up
      // Cup below is hidden, and so is a top half under a clear-side-up Cup
      const stacks = new Map();
      for (const o of objs) {
        if (o.state !== 2) continue;
        const g = field.goals.find(g => Math.hypot(g.x - o.x, g.y - o.y) < 1.5);
        if (!g) continue;
        if (!stacks.has(g)) stacks.set(g, []);
        stacks.get(g).push(o);
      }
      const counts = new Map();
      for (const [g, chain] of stacks) {
        chain.sort((a, b) => a.z - b.z);
        const k = { red: 0, blue: 0, yellow: 0 };
        chain.forEach((o, i) => {
          if (!o.pin) return;
          const bottomHidden = i === 0 || (!chain[i - 1].pin && chain[i - 1].opaqueUp);
          const topHidden = i + 1 < chain.length && !chain[i + 1].pin && !chain[i + 1].opaqueUp;
          if (!bottomHidden) k[o.bottom] = (k[o.bottom] || 0) + 1;
          if (!topHidden) k[o.top] = (k[o.top] || 0) + 1;
        });
        if (k.red + k.blue + k.yellow) counts.set(g, k);
      }
      const R = (field.goal_base.across_flats / 2 / Math.cos(Math.PI / 8));
      ctx.save();
      ctx.font = '700 12.5px ui-monospace, SFMono-Regular, Consolas, monospace';
      ctx.textBaseline = 'middle';
      for (const [g, k] of counts) {
        const parts = ['red', 'blue', 'yellow'].filter(c => k[c] > 0);
        const widths = parts.map(c => 14 + ctx.measureText(String(k[c])).width);
        const bw = widths.reduce((a, b) => a + b, 0) + 8 + (parts.length - 1) * 5, bh = 21;
        let [gx, gy] = px(g.x, g.y);
        // Toward the field's center, so bubbles by the walls stay on the canvas
        const dx = g.x > 0 ? -1 : 1, dy = g.y > 0 ? 1 : -1;
        let bx = gx + dx * (R * scale + 4) - (dx < 0 ? bw : 0), by = gy + dy * (R * scale * 0.4) - bh / 2;
        ctx.beginPath();
        const rr = bh / 2;
        ctx.moveTo(bx + rr, by); ctx.lineTo(bx + bw - rr, by); ctx.arc(bx + bw - rr, by + rr, rr, -Math.PI / 2, Math.PI / 2);
        ctx.lineTo(bx + rr, by + bh); ctx.arc(bx + rr, by + rr, rr, Math.PI / 2, Math.PI * 1.5); ctx.closePath();
        ctx.fillStyle = css('--panel'); ctx.globalAlpha = 0.94; ctx.fill(); ctx.globalAlpha = 1;
        ctx.strokeStyle = css('--line'); ctx.lineWidth = 1; ctx.stroke();
        let x = bx + 6;
        parts.forEach((c, i) => {
          ctx.beginPath(); ctx.arc(x + 5, by + bh / 2, 5, 0, Math.PI * 2); ctx.fillStyle = colorVar(c); ctx.fill();
          if (c === 'yellow') { ctx.strokeStyle = css('--muted'); ctx.lineWidth = 0.75; ctx.stroke(); }
          ctx.fillStyle = css('--text'); ctx.fillText(String(k[c]), x + 13, by + bh / 2 + 0.5);
          x += widths[i] + 5;
        });
      }
      ctx.restore();
    }
    function drawStartingObjects() {
      // Before any run: the layout from the field file
      const L = field.layout, pinR = field.pin.flange_diameter / 2;
      const isMode = e => !e.modes || e.modes.includes(preview ? preview.mode : 'match');
      for (const s of L.stacks) {
        const [cx, cy] = px(s.x, s.y), top = s.items[s.items.length - 1];
        ctx.beginPath(); ctx.arc(cx, cy, field.cup.diameter / 2 * scale, 0, 7);
        ctx.fillStyle = css(s.items[0].up === 'clear' ? '--cup-clear' : '--cup-opaque'); ctx.fill();
        if (top.type === 'pin') { ctx.beginPath(); ctx.arc(cx, cy, pinR * 0.7 * scale, 0, 7); ctx.fillStyle = colorVar(top.top); ctx.fill(); }
      }
      for (const g of L.lying_pins) for (const p of g.pins) {
        const a = p.angle * D2R, cx = g.around[0] + Math.sin(a) * g.offset, cy = g.around[1] + Math.cos(a) * g.offset, ux = Math.sin(a), uy = Math.cos(a), len = 2.8;
        ctx.save(); ctx.lineCap = 'round';
        line([[cx - ux * len, cy - uy * len], [cx, cy]], colorVar(p.bottom), field.pin.lying_radius * 2 * scale);
        line([[cx, cy], [cx + ux * len, cy + uy * len]], colorVar(p.top), field.pin.lying_radius * 2 * scale);
        ctx.restore();
      }
      for (const gp of L.goal_pins) {
        if (!isMode(gp)) continue;
        const g = field.goals.find(x => x.id === gp.goal);
        const [cx, cy] = px(g.x, g.y);
        ctx.beginPath(); ctx.arc(cx, cy, pinR * 0.7 * scale, 0, 7); ctx.fillStyle = colorVar('yellow'); ctx.fill();
      }
    }
    function drawObjects(sample) {
      const pinR = field.pin.flange_diameter / 2;
      for (const o of objectsAt(sample).sort((a, b) => a.z - b.z)) {
        if (o.state === 6) continue;
        const [cx, cy] = px(o.x, o.y);
        if (!o.pin && o.lying) {
          // A Cup on its side: a band along its length, opaque half toward its top
          const a = o.angle * D2R, L = field.cup.height / 2, ux = Math.sin(a), uy = Math.cos(a), w = field.cup.diameter * 0.85 * scale;
          ctx.save(); ctx.lineCap = 'butt';
          line([[o.x - ux * L, o.y - uy * L], [o.x, o.y]], css(o.opaqueUp ? '--cup-clear' : '--cup-opaque'), w);
          line([[o.x, o.y], [o.x + ux * L, o.y + uy * L]], css(o.opaqueUp ? '--cup-opaque' : '--cup-clear'), w);
          ctx.restore();
          continue;
        }
        if (!o.pin) {
          ctx.beginPath(); ctx.arc(cx, cy, field.cup.diameter / 2 * scale, 0, 7);
          ctx.fillStyle = css(o.opaqueUp ? '--cup-opaque' : '--cup-clear'); ctx.fill();
          ctx.strokeStyle = css('--cup-opaque'); ctx.lineWidth = 1; ctx.stroke();
          continue;
        }
        if (o.lying) {
          const a = o.angle * D2R, L = (field.pin.lying_half_length + field.pin.lying_radius) * 0.85, ux = Math.sin(a), uy = Math.cos(a);
          ctx.save(); ctx.lineCap = 'round';
          line([[o.x - ux * L, o.y - uy * L], [o.x, o.y]], colorVar(o.bottom), field.pin.lying_radius * 2 * scale);
          line([[o.x, o.y], [o.x + ux * L, o.y + uy * L]], colorVar(o.top), field.pin.lying_radius * 2 * scale);
          ctx.restore();
          continue;
        }
        ctx.beginPath(); ctx.arc(cx, cy, pinR * scale, 0, 7); ctx.fillStyle = colorVar(o.bottom); ctx.fill();
        ctx.beginPath(); ctx.arc(cx, cy, pinR * 0.7 * scale, 0, 7); ctx.fillStyle = colorVar(o.top); ctx.fill();
      }
    }
    const shapeRects = () => (mech && mech.robot && mech.robot.shape) || [{ x0: -7, y0: -7, x1: 7, y1: 7 }];
    function robotShape(x, y, h, stroke, fill, dash, alpha = 1) {
      const [cx, cy] = px(x, y);
      ctx.save(); ctx.globalAlpha = alpha;
      ctx.translate(cx, cy); ctx.rotate(h * D2R); ctx.setLineDash(dash);
      ctx.lineWidth = 2; ctx.strokeStyle = stroke;
      for (const r of shapeRects()) {
        const bx = r.x0 * scale, by = -r.y1 * scale, bw = (r.x1 - r.x0) * scale, bh = (r.y1 - r.y0) * scale;
        if (fill) { ctx.fillStyle = fill; ctx.fillRect(bx, by, bw, bh); }
        ctx.strokeRect(bx, by, bw, bh);
      }
      ctx.setLineDash([]);
      const front = Math.max(...shapeRects().map(r => r.y1));
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -front * 1.3 * scale); ctx.stroke();
      ctx.restore();
    }
    function path(data, toIndex, xi, yi, color, dash, width, alpha) {
      const S = data.samples;
      ctx.save(); ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash); ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i <= Math.min(toIndex, S.length - 1); i++) { const [x, y] = px(S[i][xi], S[i][yi]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
      ctx.stroke(); ctx.restore();
    }
    // ---- Code coordinate grid ----
    // The frame the route's own coordinates (x_pos, y_pos, moveToPoint targets) live in. During a
    // replay it comes from the moment shown (each sample has RW's pose in both code and field terms),
    // so it's right whatever the route's setPose says, and it moves when a setPose re-anchors
    // odometry partway through. Before a run, it's the start pose with setPose(0, 0, 0).
    // Locked (the default), the grid keeps the frame the route set up at its start (after its own first
    // setPose), so later heading resets don't turn it; unlocked, it follows every reset.
    let gridOn = true, gridLock = true;
    function lockedIndex() {
      let i = 0;
      while (i + 1 < SIM.samples.length && SIM.samples[i + 1][0] <= 0.05) i++;
      return i;
    }
    function codeFrame() {
      if (SIM && SIM.samples.length && SIM.samples[0].length > 17) {
        const s = SIM.samples[gridLock ? lockedIndex() : Math.min(index, SIM.samples.length - 1)];
        const t = (s[6] - s[17]) * D2R, rx = s[15], ry = s[16];
        return { t, x: s[4] - (rx * Math.cos(t) + ry * Math.sin(t)), y: s[5] - (-rx * Math.sin(t) + ry * Math.cos(t)) };
      }
      if (preview) return { t: preview.heading * D2R, x: preview.x, y: preview.y };
      return null;
    }
    const codeToField = (f, cx, cy) => [f.x + cx * Math.cos(f.t) + cy * Math.sin(f.t), f.y - cx * Math.sin(f.t) + cy * Math.cos(f.t)];
    const fieldToCode = (f, fx, fy) => { const dx = fx - f.x, dy = fy - f.y; return [dx * Math.cos(f.t) - dy * Math.sin(f.t), dx * Math.sin(f.t) + dy * Math.cos(f.t)]; };
    function drawCodeGrid() {
      const f = codeFrame();
      if (!f) return;
      const H = half(), step = 6, reach = 200;
      const [x0, y0] = px(-H, H);
      ctx.save();
      ctx.beginPath(); ctx.rect(x0, y0, 2 * H * scale, 2 * H * scale); ctx.clip();
      const seg = (ax, ay, bx, by, color, width, alpha) => {
        const [p, q] = [codeToField(f, ax, ay), codeToField(f, bx, by)];
        ctx.globalAlpha = alpha; line([p, q], color, width);
      };
      const muted = css('--muted');
      for (let k = -reach; k <= reach; k += step) {
        if (k === 0) continue;
        const major = k % 24 === 0;
        seg(k, -reach, k, reach, muted, major ? 1 : 0.6, major ? 0.42 : 0.2);
        seg(-reach, k, reach, k, muted, major ? 1 : 0.6, major ? 0.42 : 0.2);
      }
      // Axes: +x and +y of the code, through its (0, 0)
      const xc = css('--hl-wait') || css('--warn'), yc = css('--good');
      seg(-reach, 0, reach, 0, xc, 1.6, 0.9);
      seg(0, -reach, 0, reach, yc, 1.6, 0.9);
      ctx.globalAlpha = 1;
      ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Consolas, monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const label = (cx, cy, text, color) => {
        const [fx, fy] = codeToField(f, cx, cy);
        if (Math.abs(fx) > H - 2 || Math.abs(fy) > H - 2) return;
        const [qx, qy] = px(fx, fy), w = ctx.measureText(text).width + 6;
        ctx.fillStyle = css('--panel'); ctx.globalAlpha = 0.8; ctx.fillRect(qx - w / 2, qy - 7, w, 14); ctx.globalAlpha = 1;
        ctx.fillStyle = color; ctx.fillText(text, qx, qy);
      };
      for (let k = -144; k <= 144; k += 24) {
        if (!k) continue;
        label(k, 0, String(k), xc);
        label(0, k, String(k), yc);
      }
      label(0, 0, '0,0', css('--text'));
      // Which way is +x / +y, near the origin
      label(13, -3.5, '+x', xc);
      label(-3.5, 13, '+y', yc);
      ctx.restore();
    }

    function draw2d() {
      drawField(index);
      if (gridOn) drawCodeGrid();
      if (ghost) {
        path(ghost, ghost.samples.length - 1, 1, 2, css('--ghost'), [3, 4], 2, 0.9);
        const g = ghost.samples[ghost.samples.length - 1];
        robotShape(g[1], g[2], g[3], css('--ghost'), null, [3, 3], 0.9);
      }
      if (!SIM) {
        drawStartingObjects();
        if (preview) robotShape(preview.x, preview.y, preview.heading, css('--true'), css('--robot'), []);
        return;
      }
      const s = SIM.samples[index];
      path(SIM, SIM.samples.length - 1, 1, 2, css('--true'), [], 2, 0.2);
      path(SIM, index, 1, 2, css('--true'), [], 2.5, 1);
      path(SIM, index, 4, 5, css('--belief'), [7, 5], 2, 1);
      drawObjects(index);
      robotShape(s[4], s[5], s[6], css('--belief'), null, [5, 4]);
      robotShape(s[1], s[2], s[3], css('--true'), css('--robot'), []);
      if (mech && mech.claw) {
        const h = s[3] * D2R, lx = mech.claw.x || 0, ly = mech.claw.y;
        const [cx, cy] = px(s[1] + lx * Math.cos(h) + ly * Math.sin(h), s[2] - lx * Math.sin(h) + ly * Math.cos(h));
        ctx.beginPath(); ctx.arc(cx, cy, 0.9 * scale, 0, 7); ctx.strokeStyle = css(s[14] ? '--good' : '--muted'); ctx.lineWidth = 2; ctx.stroke();
      }
      drawPinBubbles(objectsAt(index));
    }

    // ---- 3D view (three.js) ----
    function build3d() {
      const T = window.THREE;
      const renderer = new T.WebGLRenderer({ antialias: !lowPower, powerPreference: lowPower ? 'low-power' : 'default' });
      renderer.setPixelRatio(pixelRatio());
      host3d.appendChild(renderer.domElement);
      const scene = new T.Scene();
      const camera = new T.PerspectiveCamera(42, 1, 1, 2000);
      camera.position.set(0, 150, 170);
      const controls = new T.OrbitControls(camera, renderer.domElement);
      // Driver station: behind the middle of the red (left) wall, about 50 in up, looking across the field.
      // A wide picture (4:3) with a wide lens, as far back as it takes to see the whole field.
      let savedCam = null, driverOn = false;
      const DRIVER_FOV = 58, DRIVER_UP = 56, DRIVER_ASPECT = 4 / 3;
      function fitDriver() {
        const H = half(), wall = 12, pts = [];
        for (const x of [-H, H]) for (const y of [-H, H]) pts.push(P(x, y, 0));
        for (const y of [-H, 0, H]) pts.push(P(H, y, wall * 2));  // Above the far wall too (stacks, lifted robots)
        camera.clearViewOffset();
        camera.fov = DRIVER_FOV; camera.updateProjectionMatrix();
        const fits = () => {
          camera.updateMatrixWorld();
          return pts.every(p => { const q = p.clone().project(camera); return Math.abs(q.x) <= 0.98 && Math.abs(q.y) <= 0.94 && q.z < 1; });
        };
        for (let d = 6; d <= 240; d += 2) {
          camera.position.copy(P(-H - d, 0, DRIVER_UP));
          // Aim from the near wall to the far one: the first aim that fits everything, nearest the middle
          for (const tx of [0, -0.1, 0.1, -0.2, 0.2, -0.3, 0.3, -0.45, 0.45]) {
            controls.target.copy(P(tx * H, 0, 0)); camera.lookAt(controls.target);
            if (fits()) return pts;
          }
        }
        return pts;
      }
      function driverView(on) {
        if (on && !savedCam) {
          savedCam = { pos: camera.position.clone(), target: controls.target.clone(), fov: camera.fov };
          driverOn = true; host3d.classList.add('driver'); size();
          controls.enabled = false;
        } else if (!on && savedCam) {
          driverOn = false; host3d.classList.remove('driver');
          camera.position.copy(savedCam.pos); controls.target.copy(savedCam.target); camera.fov = savedCam.fov; savedCam = null;
          size();
          controls.enabled = true;
        }
        controls.update(); dirty3d = true;
      }
      controls.addEventListener('change', () => { dirty3d = true; });
      controls.maxPolarAngle = Math.PI / 2 - 0.05;
      controls.enableDamping = true;
      scene.add(new T.HemisphereLight(0xffffff, 0x445566, 0.85));
      const sun = new T.DirectionalLight(0xffffff, 0.7);
      sun.position.set(60, 160, 90);
      scene.add(sun);
      const P = (x, y, z = 0) => new T.Vector3(x, z, -y);
      const mat = (color, o = {}) => new T.MeshStandardMaterial(Object.assign({ color, roughness: 0.75, metalness: 0.05 }, o));
      const pal = { red: css('--red'), blue: css('--blue'), yellow: css('--yellow'), black: '#2b2f36' };
      const H = half();
      const floor = new T.Mesh(new T.PlaneGeometry(2 * H, 2 * H), mat('#8d939c', { roughness: 0.95 }));
      floor.rotation.x = -Math.PI / 2;
      scene.add(floor);
      const grid = new T.GridHelper(2 * H, 6, 0x6c727c, 0x6c727c);
      grid.position.y = 0.02;
      scene.add(grid);
      const wallH = field.field.wall_height;
      for (const [w, d, x, z] of [[2 * H + 4, 2, 0, -H - 1], [2 * H + 4, 2, 0, H + 1], [2, 2 * H, -H - 1, 0], [2, 2 * H, H + 1, 0]]) {
        const wall = new T.Mesh(new T.BoxGeometry(w, wallH, d), mat('#c9ced6', { transparent: true, opacity: 0.55 }));
        wall.position.set(x, wallH / 2, z);
        scene.add(wall);
      }
      function strip(a, b, width, color) {
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const m = new T.Mesh(new T.PlaneGeometry(l, width), new T.MeshBasicMaterial({ color }));
        m.rotation.x = -Math.PI / 2; m.rotation.z = Math.atan2(b[1] - a[1], b[0] - a[0]);
        m.position.copy(P((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0.04));
        scene.add(m);
      }
      {
        const m = field.field.midfield_half_diagonal, c = m / 2, lz = H - field.field.load_zone_size, tw = field.field.tape_width || 1;
        const d = [[0, m], [m, 0], [0, -m], [-m, 0], [0, m]];
        for (let i = 0; i < 4; i++) strip(d[i], d[i + 1], tw, '#f4f6f8');
        for (const off of [-0.9, 0.9]) { const o = off / Math.SQRT2; strip([-lz + o, lz + o], [-c + o, c + o], 0.7, '#f4f6f8'); strip([c + o, -c + o], [lz + o, -lz + o], 0.7, '#f4f6f8'); }
        strip([-lz, -lz], [-c, -c], tw, '#f4f6f8'); strip([c, c], [lz, lz], tw, '#f4f6f8');
        for (const sx of [-1, 1]) for (const sy of [-1, 1]) { const col = sx < 0 ? pal.red : pal.blue; strip([sx * H, sy * lz], [sx * lz, sy * lz], tw, col); strip([sx * lz, sy * lz], [sx * lz, sy * H], tw, col); }
      }
      const gb = field.goal_base, rBase = gb.across_flats / 2 / Math.cos(Math.PI / 8), rTop = gb.top_width / 2 / Math.cos(Math.PI / 8);
      for (const g of field.goals) {
        const h = field.goal_types[g.type].height;
        const mesh = new T.Mesh(new T.CylinderGeometry(rTop, rBase, h, 8, 1, false, Math.PI / 8), mat(g.color === 'black' ? pal.black : pal[g.color]));
        mesh.position.copy(P(g.x, g.y, h / 2));
        scene.add(mesh);
      }
      const ls = field.loader_shape;
      for (const l of field.loaders) {
        const tube = new T.Mesh(new T.CylinderGeometry(ls.tube_diameter / 2, ls.tube_diameter / 2, 22.97 - ls.bottom_opening_height, 16, 1, true), mat('#dfe7ef', { transparent: true, opacity: 0.25, side: T.DoubleSide }));
        tube.position.copy(P(l.x, l.y, ls.bottom_opening_height + (22.97 - ls.bottom_opening_height) / 2));
        scene.add(tube);
        const rim = new T.Mesh(new T.TorusGeometry(ls.tube_diameter / 2 + 0.2, 0.25, 6, 20), mat(pal[l.alliance]));
        rim.rotation.x = Math.PI / 2; rim.position.copy(P(l.x, l.y, 22.97));
        scene.add(rim);
      }
      const toggleMeshes = field.toggles.map(t => {
        const ts = field.toggle_shape, r = ts.triangle_height * 2 / 3 * 1.8; // Drawn 1.8x thicker so it's easy to see
        const pivot = new T.Group();
        pivot.position.copy(P(t.axis === 'x' ? t.x : t.x + Math.sign(t.x), t.axis === 'x' ? t.y + Math.sign(t.y) : t.y, ts.axis_height));
        const spin = new T.Group();
        pivot.add(spin);
        t.faces.forEach((color, k) => {
          const face = new T.Mesh(new T.PlaneGeometry(ts.length, r * Math.sqrt(3)), mat(pal[color], { side: T.DoubleSide }));
          const holder = new T.Group();
          holder.rotation.x = -k * 2 * Math.PI / 3;
          face.position.set(0, r / 2, 0); face.rotation.x = -Math.PI / 2;
          holder.add(face); spin.add(holder);
        });
        if (t.axis === 'y') pivot.rotation.y = Math.PI / 2;
        const inward = t.axis === 'x' ? -Math.sign(t.y) : -Math.sign(t.x);
        // The counted face points up and into the field, where it's seen from inside (base rotation about the wall)
      pivot.userData = { spin, base: -inward * (t.axis === 'x' ? 1 : -1) * Math.PI / 4 };
        scene.add(pivot);
        return pivot;
      });
      const pin = field.pin, cup = field.cup, pinTopH = pin.height - pin.flange_top;
      function makePin(o) {
        const g = new T.Group();
        const b = new T.Mesh(new T.CylinderGeometry(pin.body_diameter / 2, pin.tip_diameter / 2, pin.nest_depth, 6), mat(pal[o.bottom]));
        b.position.y = pin.nest_depth / 2;
        const fl = new T.Mesh(new T.CylinderGeometry(pin.flange_diameter / 2, pin.flange_diameter / 2, pin.flange_top - pin.nest_depth, 6), mat(pal[o.bottom]));
        fl.position.y = (pin.nest_depth + pin.flange_top) / 2;
        const tp = new T.Mesh(new T.CylinderGeometry(pin.tip_diameter / 2, pin.body_diameter / 2, pinTopH, 6), mat(pal[o.top]));
        tp.position.y = pin.flange_top + pinTopH / 2;
        g.add(b, fl, tp);
        return g;
      }
      function makeCup(o) {
        const g = new T.Group(), hh = cup.height / 2;
        const opaque = mat('#3d424a', { side: T.DoubleSide }), clear = mat('#e8eef5', { transparent: true, opacity: 0.35, depthWrite: false, side: T.DoubleSide });
        const lower = new T.Mesh(new T.CylinderGeometry(cup.waist_diameter / 2, cup.diameter / 2, hh, 12, 1, true), o.opaqueUp ? clear : opaque);
        lower.position.y = hh / 2;
        const upper = new T.Mesh(new T.CylinderGeometry(cup.diameter / 2, cup.waist_diameter / 2, hh, 12, 1, true), o.opaqueUp ? opaque : clear);
        upper.position.y = hh * 1.5;
        g.add(lower, upper);
        return g;
      }
      // ---- The robot: 1961A's cascade bot (purple drive with omni wheels and green gears, black
      // polycarb front plate and aligner fins, a three-stage silver/black cascade at the back with the
      // claw (piston or ratchet) mounted on its last stage, and a fixed front frame with the red air tank
      // and the Toggle flaps).
      // Robot frame: x right, P's y forward, z up. The claw is at the back, where the sim's claw is.
      const rh = (mech && mech.robot && mech.robot.height) || 14;
      const RL = (mech && mech.robot && mech.robot.length) || 12.6, RW = (mech && mech.robot && mech.robot.width) || 12.6;
      const clawX = mech && mech.claw ? mech.claw.x || 0 : 0, clawY = mech && mech.claw ? mech.claw.y : -7, grip = mech && mech.claw ? mech.claw.grip_height : 2;
      const robot = new T.Group();
      const mPurple = mat('#5b3a9e', { roughness: 0.5, metalness: 0.08 });
      const mSilver = mat('#d3d7dc', { roughness: 0.42, metalness: 0.12 });
      const mBlack = mat('#25272c', { roughness: 0.55, metalness: 0.05 });
      const mPoly = mat('#0d0e10', { roughness: 0.15, metalness: 0.1 });
      const mRed = mat('#d42d2d', { roughness: 0.35, metalness: 0.1 });
      const mGreen = mat('#2f6a46', { roughness: 0.6 }), mBumper = mat('#2a4f3c', { roughness: 0.7 });
      const mRoller = mat('#b9b8ae', { roughness: 0.8 }), mRubber = mat('#141517', { roughness: 0.95 }), mWhite = mat('#eceae4', { roughness: 0.6 });
      // Box in robot inches: size (sx along x, sy along y, sz up), center (x, y, z)
      const box = (sx, sy, sz, x, y, z, m, parent = robot) => {
        const b = new T.Mesh(new T.BoxGeometry(sx, sz, sy), m); b.position.set(x, z, -y); parent.add(b); return b;
      };
      // Cylinder along x (axle-like), radius r, length len, center (x, y, z)
      const cylX = (r, len, x, y, z, m, parent = robot, seg = 18) => {
        const c = new T.Mesh(new T.CylinderGeometry(r, r, len, seg), m); c.rotation.z = Math.PI / 2; c.position.set(x, z, -y); parent.add(c); return c;
      };
      // A bar between two points (robot inches), thickness w x d
      const bar = (a, b, w, d, m, parent = robot) => {
        const from = new T.Vector3(a[0], a[2], -a[1]), to = new T.Vector3(b[0], b[2], -b[1]);
        const mesh = new T.Mesh(new T.BoxGeometry(w, from.distanceTo(to), d), m);
        mesh.position.copy(from).add(to).multiplyScalar(0.5);
        mesh.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), to.clone().sub(from).normalize());
        parent.add(mesh); return mesh;
      };
      const hx = RW / 2, hy = RL / 2;

      // Drive: purple C-channel sides with crossbars, three wheels a side (omni, traction, omni) and
      // their green gears, green bumper rollers at the corners
      for (const sx of [-1, 1]) {
        box(1.0, RL, 1.5, sx * (hx - 0.5), 0, 1.75, mPurple);
        box(0.25, RL - 1, 1.1, sx * (hx - 1.2), 0, 1.9, mPurple);
        for (const [wy, omni] of [[hy - 2.3, true], [0, false], [-(hy - 2.3), true]]) {
          cylX(1.6, 1.0, sx * (hx - 2.05), wy, 1.6, omni ? mRoller : mSilver);
          cylX(1.45, 1.06, sx * (hx - 2.05), wy, 1.6, mRubber, robot, 12);
          cylX(1.7, 0.2, sx * (hx - 2.75), wy, 1.6, mGreen, robot, 24);
        }
        cylX(0.6, 0.2, sx * (hx - 2.75), (hy - 2.3) / 2, 1.6, mRed, robot, 12);
        for (const sy of [-1, 1]) {
          const bump = new T.Mesh(new T.CylinderGeometry(0.75, 0.75, 0.5, 18), mBumper);
          bump.position.set(sx * (hx + 0.1), 1.9, -sy * (hy + 0.05)); robot.add(bump);
        }
      }
      for (const sy of [-1, 1]) box(RW - 2, 0.9, 1.2, 0, sy * (hy - 0.6), 1.6, mPurple);
      // Black polycarbonate: front plate, and the aligner fins at the back that guide a Goal to the claw
      box(RW - 4.5, 0.15, 3.4, 0, hy - 0.3, 2.6, mPoly);
      for (const sx of [-1, 1]) {
        const fin = new T.Mesh(new T.BoxGeometry(0.15, 2.6, 3.4), mPoly);
        fin.position.set(sx * 3.1, 1.6, -(-(hy - 0.4))); fin.rotation.y = sx * 0.5; robot.add(fin);
      }
      // Electronics: brain and battery
      box(4.4, 3.0, 1.0, 1.2, 1.4, 3.0, mBlack);
      box(2.2, 4.6, 1.6, -2.6, 1.2, 3.2, mBlack);
      // Red team plate on the side
      const tex = (() => {
        const c = document.createElement('canvas'); c.width = 256; c.height = 128;
        const g = c.getContext('2d'); g.fillStyle = '#cf2a2a'; g.fillRect(0, 0, 256, 128);
        g.fillStyle = '#ffffff'; g.font = 'bold 66px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('1961A', 128, 66);
        return new T.CanvasTexture(c);
      })();
      const mPlate = new T.MeshStandardMaterial({ map: tex, roughness: 0.5, side: T.DoubleSide });
      for (const sx of [-1, 1]) {
        const plate = new T.Mesh(new T.PlaneGeometry(4.6, 2.3), mPlate);
        plate.position.set(sx * (hx + 0.05), 3.6, -2.6); plate.rotation.y = sx * Math.PI / 2; robot.add(plate);
      }

      // Cascade at the back: a fixed stage and three moving stages standing side by side, one behind the
      // other, all the same width, alternating silver and black C-channel, each topped with a black
      // perforated crossbar. The last (back) stage is short, barely taller than the claw mounted on it.
      // Each stage rises a third of the lift height, so the last one moves the full lift height.
      const stageDepth = 1.45, lastStageY = clawY + 1.6;
      const towerY = lastStageY + 3 * stageDepth, baseH = Math.max(rh + 3, 16);
      const stageW = [4.4, 4.4, 4.4, 4.4], lastStageH = 4.5;
      const stageMat = [mSilver, mBlack, mSilver, mBlack];
      const stages = [];
      for (let k = 0; k < 4; k++) {
        const s = new T.Group(); robot.add(s);
        const h = k === 3 ? lastStageH : baseH - k * 0.4, z0 = 2.4 + k * 0.2, y0 = towerY - k * stageDepth;
        for (const sx of [-1, 1]) {
          box(0.9, 1.4, h, sx * stageW[k], y0, z0 + h / 2, stageMat[k], s);
          box(0.2, 1.0, h, sx * (stageW[k] - 0.55), y0, z0 + h / 2, k % 2 ? mSilver : mBlack, s);
        }
        box(2 * stageW[k] + 0.9, 1.1, 0.9, 0, y0, z0 + h - 0.45, k % 2 ? mSilver : mBlack, s);
        box(2 * stageW[k] - 0.4, 0.3, 0.3, 0, y0, z0 + h * 0.55, mSilver, s);
        if (k === 0) for (const sx of [-1, 1]) for (const dx of [-0.5, 0.5]) {
          const str = new T.Mesh(new T.CylinderGeometry(0.05, 0.05, h - 3, 4), mRubber);
          str.position.set(sx * (stageW[k] - 1.6) + dx, z0 + h / 2, -(y0 - 0.9)); s.add(str);
        }
        if (k > 0) stages.push(s);
      }
      // The claw, mounted directly on the last stage: a bracket from its rails back to the claw point
      // at the grip height, and two black jaws with red tips that close on the held object
      const last = stages[stages.length - 1], lastY = lastStageY, lastZ0 = 2.4 + 3 * 0.2;
      for (const sx of [-1, 1]) box(0.7, 0.7, lastZ0 - grip + 0.8, sx * stageW[3], lastY, grip + (lastZ0 - grip + 0.8) / 2 - 0.4, mBlack, last);
      box(2 * stageW[3] + 0.7, 0.8, 0.7, 0, lastY, grip, mSilver, last);
      box(3.2, Math.abs(clawY - lastY) + 0.6, 0.6, clawX, (clawY + lastY) / 2, grip, mSilver, last);
      // The claw, mounted on the last stage. Piston claw: two black jaws with red tips. Ratchet claw
      // (from 1961A's): a curved black bracket with red gears and chain, and two upright shafts either
      // side of the held object, each with stacked light grey spoked wheels. Rebuilt when the type changes.
      const mWheel = mat('#d9dadb', { roughness: 0.7 }), mHub = mat('#9fa3a8', { roughness: 0.4, metalness: 0.3 });
      const clawType = () => (mech && mech.claw && mech.claw.type === 'ratchet' ? 'ratchet' : 'piston');
      let clawPart = null, clawPartType = null, fingers = [], shafts = [];
      // A spoked flex wheel lying flat (vertical axle) at robot (x, y, z)
      function flexWheel(parent, x, y, z) {
        const g = new T.Group(); g.position.set(x, z, -y); parent.add(g);
        const tire = new T.Mesh(new T.CylinderGeometry(1.15, 1.15, 0.55, 22), mWheel); g.add(tire);
        for (let k = 0; k < 6; k++) {
          const hole = new T.Mesh(new T.CylinderGeometry(0.22, 0.22, 0.57, 8), mHub);
          const a = k * Math.PI / 3; hole.position.set(Math.cos(a) * 0.62, 0, Math.sin(a) * 0.62); g.add(hole);
        }
        const hub = new T.Mesh(new T.CylinderGeometry(0.28, 0.28, 0.62, 10), mHub); g.add(hub);
        return g;
      }
      function buildClaw() {
        if (clawPart) last.remove(clawPart);
        clawPart = new T.Group(); last.add(clawPart);
        clawPartType = clawType(); fingers = []; shafts = [];
        if (clawPartType === 'piston') {
          for (const sx of [-1, 1]) {
            const f = new T.Group(); f.position.set(clawX + sx * 1.3, grip, -clawY); clawPart.add(f);
            const jaw = new T.Mesh(new T.BoxGeometry(0.45, 1.3, 2.6), mBlack); jaw.position.set(0, 0, 0.5); f.add(jaw);
            const tip = new T.Mesh(new T.BoxGeometry(0.5, 1.3, 0.5), mRed); tip.position.set(-sx * 0.35, 0, 1.7); f.add(tip);
            fingers.push({ f, sx });
          }
          return;
        }
        // Curved bracket: black bars bending from the stage around behind the claw point
        const arcZ = grip + 2.3, spread = 2.5;
        bar([-spread - 0.6, lastY - 0.2, arcZ], [-1.0, clawY + 1.9, arcZ + 0.3], 0.7, 0.7, mBlack, clawPart);
        bar([spread + 0.6, lastY - 0.2, arcZ], [1.0, clawY + 1.9, arcZ + 0.3], 0.7, 0.7, mBlack, clawPart);
        bar([-1.0, clawY + 1.9, arcZ + 0.3], [1.0, clawY + 1.9, arcZ + 0.3], 0.7, 0.7, mBlack, clawPart);
        // Red gears and a chain run in the middle
        for (const gx of [-0.7, 0.7]) {
          const gear = new T.Mesh(new T.CylinderGeometry(0.75, 0.75, 0.25, 20), mRed);
          gear.position.set(clawX + gx, arcZ - 0.1, -(clawY + 1.5)); clawPart.add(gear);
        }
        box(2.8, 0.25, 0.35, clawX, clawY + 1.5, arcZ - 0.35, mRubber, clawPart);
        // Two upright shafts either side of the object, two wheels low and one high on each
        for (const sx of [-1, 1]) {
          const s = new T.Group(); s.position.set(clawX + sx * spread, 0, -(clawY + 0.6)); clawPart.add(s);
          const shaft = new T.Mesh(new T.CylinderGeometry(0.2, 0.2, 5.6, 8), mBlack); shaft.position.set(0, grip + 1.6, 0); s.add(shaft);
          const wheels = new T.Group(); s.add(wheels);
          for (const wz of [grip - 0.6, grip + 0.25, grip + 3.6]) flexWheel(wheels, 0, 0, wz);
          box(0.8, 1.4, 0.5, 0, 0.7, arcZ, mBlack, s);
          shafts.push({ s, sx, wheels });
        }
      }
      buildClaw();
      // Braces from the front of the drive up to the fixed stage
      for (const sx of [-1, 1]) bar([sx * (hx - 1.2), hy - 1.5, 2.4], [sx * stageW[0], towerY + 0.4, 2.4 + baseH * 0.55], 0.7, 1.0, mSilver);

      // Front frame (fixed): silver bars angled forward from the drive, carrying the red air tank, black
      // pistons and rubber rollers, with the Toggle flaps on its top at the Toggle's height
      const flapZ = (field.toggle_shape && field.toggle_shape.axis_height) || 12;
      const frameBase = [hy - 4.5, 3.0], frameTop = [hy + 0.6, flapZ - 0.6];
      for (const sx of [-1, 1]) {
        bar([sx * (hx - 1.3), frameBase[0], frameBase[1]], [sx * (hx - 1.3), frameTop[0], frameTop[1]], 0.9, 0.9, mSilver);
        bar([sx * (hx - 1.3), frameBase[0] - 2.2, frameBase[1]], [sx * (hx - 1.3), frameTop[0] - 2.6, frameTop[1] - 0.6], 0.6, 0.6, mSilver);
        const roller = cylX(0.6, 1.0, sx * (hx - 0.4), frameTop[0] + 0.2, frameTop[1] + 0.2, mRubber, robot, 14);
        roller.rotation.z = 0; roller.rotation.x = Math.PI / 2;
      }
      box(RW - 2.2, 0.8, 0.7, 0, frameTop[0], frameTop[1], mSilver);
      box(RW - 2.6, 0.7, 0.6, 0, (frameBase[0] + frameTop[0]) / 2 - 0.4, (frameBase[1] + frameTop[1]) / 2 - 0.4, mPurple);
      cylX(0.85, 7.4, 0, (frameBase[0] + frameTop[0]) / 2 + 0.6, (frameBase[1] + frameTop[1]) / 2 + 0.9, mRed, robot, 20);
      for (const sx of [-1, 1]) cylX(0.88, 0.5, sx * 3.7, (frameBase[0] + frameTop[0]) / 2 + 0.6, (frameBase[1] + frameTop[1]) / 2 + 0.9, mWhite, robot, 20);
      for (const sx of [-1, 1]) box(1.4, 1.2, 1.1, sx * 4.4, frameTop[0] - 1.6, frameTop[1] - 1.4, mBlack);
      const flaps = new T.Group(); flaps.position.set(0, flapZ, -(hy + 0.9)); robot.add(flaps);
      cylX(0.22, RW - 0.6, 0, 0, 0, mSilver, flaps, 10);
      for (const sx of [-0.62, 0.62]) for (const a of [0, Math.PI]) {
        const arm = new T.Group(); arm.position.x = sx * (RW / 2 - 1.6); arm.rotation.x = a + 0.4; flaps.add(arm);
        const stem = new T.Mesh(new T.BoxGeometry(0.4, 2.6, 0.4), mSilver); stem.position.y = 1.3; arm.add(stem);
        const flap = new T.Mesh(new T.BoxGeometry(1.8, 1.8, 0.15), mBlack); flap.position.y = 3.2; arm.add(flap);
      }
      // Lift height (in) and claw state from the run
      function poseRobot(lift, closed, rollerTurns) {
        // Each stage rises a third of the lift; the last stage (with the claw) rises all of it
        stages.forEach((s, i) => { s.position.y = lift * (i + 1) / stages.length; });
        if (clawType() !== clawPartType) buildClaw();
        for (const { f, sx } of fingers) f.rotation.y = closed ? 0 : sx * 0.45;
        // Ratchet: set(true) swings the shafts apart to let go
        for (const { s, sx } of shafts) s.position.x = clawX + sx * (2.5 + (closed ? 0 : 0.9));
        flaps.rotation.x = -rollerTurns;  // The flaps turn with the toggle motor (one turn per motor turn)
      }
      scene.add(robot);
      let meshes = [], pathLine = null, ghostLine = null, built = null;
      function rebuild() {
        for (const m of meshes) scene.remove(m);
        meshes = [];
        if (pathLine) { scene.remove(pathLine); pathLine = null; }
        if (ghostLine) { scene.remove(ghostLine); ghostLine = null; }
        if (SIM && SIM.game) {
          meshes = SIM.game.objects.map(o => { const d = { pin: o[0] === 1, bottom: o[1], top: o[2], opaqueUp: o[3] === 1 }; const m = d.pin ? makePin(d) : makeCup(d); m.visible = false; scene.add(m); return m; });
          if (!SIM.live) { pathLine = new T.Line(new T.BufferGeometry().setFromPoints(SIM.samples.map(s => P(s[1], s[2], 0.3))), new T.LineBasicMaterial({ color: css('--true') })); scene.add(pathLine); }
        }
        if (ghost) {
          ghostLine = new T.Line(new T.BufferGeometry().setFromPoints(ghost.samples.map(s => P(s[1], s[2], 0.25))), new T.LineBasicMaterial({ color: css('--ghost') }));
          scene.add(ghostLine);
        }
        built = SIM;
      }
      function update() {
        if (built !== SIM) rebuild();
        // A live run's Match Loads: meshes for the new objects
        if (SIM && SIM.game) for (let id = meshes.length; id < SIM.game.objects.length; id++) {
          const o = SIM.game.objects[id], d = { pin: o[0] === 1, bottom: o[1], top: o[2], opaqueUp: o[3] === 1 };
          const m = d.pin ? makePin(d) : makeCup(d); m.visible = false; scene.add(m); meshes.push(m);
        }
        const s = SIM ? SIM.samples[index] : null;
        const pose = s ? [s[1], s[2], s[3]] : preview ? [preview.x, preview.y, preview.heading] : [0, 0, 0];
        robot.position.copy(P(pose[0], pose[1], 0));
        robot.rotation.y = -pose[2] * D2R;
        const lift = s ? s[13] : 0;
        poseRobot(lift, s ? s[14] === 1 : true, s && s.length > 18 ? s[18] * D2R : 0);
        if (pathLine) pathLine.geometry.setDrawRange(0, index + 1);
        const visible = new Set();
        for (const o of objectsAt(index)) {
          const m = meshes[o.id];
          if (!m) continue;
          visible.add(o.id);
          m.visible = true;
          if (o.lying) {
            const a = o.angle * D2R;
            m.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), P(Math.sin(a), Math.cos(a), 0).normalize());
            const len3 = o.pin ? pin.height : field.cup.height, rest3 = o.pin ? pin.lying_radius : field.cup.diameter * 0.425;
            m.position.copy(P(o.x - Math.sin(a) * len3 / 2, o.y - Math.cos(a) * len3 / 2, rest3));
          } else { m.quaternion.identity(); m.position.copy(P(o.x, o.y, o.z)); }
        }
        meshes.forEach((m, id) => { if (!visible.has(id)) m.visible = false; });
        toggleMeshes.forEach((pv, i) => { pv.userData.spin.rotation.x = pv.userData.base + (SIM ? toggleAngle(i, index) : 0) * D2R; });
      }
      function size() {
        const w = host3d.clientWidth || 560;
        renderer.setPixelRatio(pixelRatio());
        if (driverOn) {
          // Fit the whole field across the width, then keep only the rows the field covers (a crop of
          // the same picture, so nothing is stretched): no empty bands above and below
          const full = Math.round(w / DRIVER_ASPECT);
          camera.aspect = w / full;
          const pts = fitDriver();
          const ys = pts.map(p => p.clone().project(camera).y);
          const yMax = Math.min(1, Math.max(...ys) + 0.04), yMin = Math.max(-1, Math.min(...ys) - 0.04);
          const y0 = Math.max(0, Math.floor((1 - yMax) / 2 * full)), h = Math.min(full - y0, Math.ceil((yMax - yMin) / 2 * full));
          camera.setViewOffset(w, full, 0, y0, w, h);
          renderer.setSize(w, h, false);
          host3d.style.aspectRatio = w + ' / ' + h;
        } else {
          camera.clearViewOffset();
          host3d.style.aspectRatio = '';
          renderer.setSize(w, w, false);
          camera.aspect = 1; camera.updateProjectionMatrix();
        }
        dirty3d = true;
      }
      // Draws only when the replay moved or the camera did (it used to redraw every frame, even idle);
      // in low power, at most 30 times a second
      let running = false, lastDraw = 0;
      function loop(ts) {
        if (!mode3d) { running = false; return; }
        const camMoved = controls.update();
        if ((dirty3d || camMoved) && (!lowPower || ts - lastDraw >= 33)) { update(); renderer.render(scene, camera); dirty3d = false; lastDraw = ts; }
        requestAnimationFrame(loop);
      }
      three = { size, driverView, start() { dirty3d = true; if (!running) { running = true; requestAnimationFrame(loop); } } };
    }

    function draw() { dirty3d = true; if (!mode3d) draw2d(); }

    canvas.addEventListener('click', e => {
      const rect = canvas.getBoundingClientRect();
      const [x, y] = unpx(e.clientX - rect.left, e.clientY - rect.top);
      if (onPick) { onPick(Math.round(x * 10) / 10, Math.round(y * 10) / 10); return; }
      if (opts.onClickField && Math.abs(x) <= half() && Math.abs(y) <= half()) opts.onClickField(x, y);
    });

    return {
      resize,
      setField(f, m) { field = f; mech = m; draw(); },
      setData(data, previous) { SIM = data; ghost = previous || null; index_(data); index = data ? 0 : 0; draw(); },
      // A run in progress (driving practice): show its latest moment, indexing only what's new
      setLive(data) {
        if (SIM !== data) { SIM = data; ghost = null; index_(data); } else indexMore(data);
        index = Math.max(0, data.samples.length - 1);
        draw();
      },
      // Driver station camera in the 3D view (needs the 3D view open)
      setDriverView(on) { if (three) three.driverView(on); },
      setGhost(previous) { ghost = previous || null; draw(); },
      setPreview(p) { preview = p; if (!SIM) draw(); },
      clearRun() { SIM = null; objTrack = []; toggleTrack = []; draw(); },
      setIndex(i) { index = i; draw(); },
      get index() { return index; },
      get data() { return SIM; },
      setPicking(fn) { onPick = fn; canvas.style.cursor = fn ? 'crosshair' : ''; },
      setGrid(on) { gridOn = on; draw(); },
      setGridLock(on) { gridLock = !!on; draw(); },
      setLowPower(on) { lowPower = !!on; resize(); if (three) three.size(); },
      get lowPower() { return lowPower; },
      // The code frame in use at the moment shown (null before a run without a start pose)
      frame: () => codeFrame(),
      fieldToCode: (x, y) => { const f = codeFrame(); return f ? fieldToCode(f, x, y) : null; },
      // Where a field point is on the canvas, in CSS pixels from its top-left
      toCanvas: (x, y) => px(x, y),
      // Field and code coordinates under a point on the canvas (code ones null without a frame)
      coordsAt(clientX, clientY) {
        const rect = canvas.getBoundingClientRect();
        const [x, y] = unpx(clientX - rect.left, clientY - rect.top);
        if (Math.abs(x) > half() || Math.abs(y) > half()) return null;
        const f = codeFrame();
        return { field: [x, y], code: f ? fieldToCode(f, x, y) : null };
      },
      toggleColor, toggleTouched, objectsAt,
      async setView(want3d) {
        if (want3d && !three) {
          try { build3d(); } catch (e) { console.error(e); return false; }
        }
        mode3d = want3d && !!three;
        canvas.hidden = mode3d;
        host3d.hidden = !mode3d;
        if (mode3d) { three.size(); three.start(); } else resize();
        return mode3d;
      },
      redraw: draw,
    };
  }

  root.RWViewer = { create };
})(typeof window !== 'undefined' ? window : globalThis);
