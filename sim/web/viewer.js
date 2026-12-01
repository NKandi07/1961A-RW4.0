// Route Lab: the field view (top-down canvas and optional 3D), adapted from sim/viewer.html.
// Shows a run's replay data, the last run as a faint ghost, or a start-pose preview.
(function (root) {
  'use strict';
  const D2R = Math.PI / 180;

  function create(opts) {
    const canvas = opts.canvas, host3d = opts.host3d;
    const ctx = canvas.getContext('2d');
    const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    let field = opts.field, mech = opts.mechanisms;
    let SIM = null, ghost = null, index = 0, preview = null;
    let objTrack = [], toggleTrack = [];
    let mode3d = false, three = null;
    let onPick = null;

    const half = () => field.field.half;
    const colorVar = c => css(c === 'red' ? '--red' : c === 'blue' ? '--blue' : c === 'yellow' ? '--yellow' : '--goal-black');
    function lastAt(list, sample) {
      let lo = 0, hi = list.length - 1, found = -1;
      while (lo <= hi) { const mid = (lo + hi) >> 1; if (list[mid][0] <= sample) { found = mid; lo = mid + 1; } else hi = mid - 1; }
      return found < 0 ? null : list[found];
    }
    function index_(data) {
      objTrack = []; toggleTrack = [];
      if (!data || !data.game) return;
      data.game.objects.forEach(() => objTrack.push([]));
      for (const f of data.game.frames) objTrack[f[1]].push(f);
      field.toggles.forEach(() => toggleTrack.push([]));
      for (const f of data.game.toggles) toggleTrack[f[1]].push(f);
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
      const ratio = window.devicePixelRatio || 1;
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
    let gridOn = true;
    function codeFrame() {
      if (SIM && SIM.samples.length && SIM.samples[0].length > 17) {
        const s = SIM.samples[Math.min(index, SIM.samples.length - 1)];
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
      const renderer = new T.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(window.devicePixelRatio || 1);
      host3d.appendChild(renderer.domElement);
      const scene = new T.Scene();
      const camera = new T.PerspectiveCamera(42, 1, 1, 2000);
      camera.position.set(0, 150, 170);
      const controls = new T.OrbitControls(camera, renderer.domElement);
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
      const robot = new T.Group();
      const rh = (mech && mech.robot && mech.robot.height) || 14;
      const bodyMat = mat(css('--true'), { transparent: true, opacity: 0.55 });
      for (const r of shapeRects()) {
        const box = new T.Mesh(new T.BoxGeometry(r.x1 - r.x0, rh * 0.55, r.y1 - r.y0), bodyMat);
        box.position.set((r.x0 + r.x1) / 2, rh * 0.55 / 2 + 0.6, -(r.y0 + r.y1) / 2);
        robot.add(box);
      }
      const frontY = Math.max(...shapeRects().map(r => r.y1));
      const nose = new T.Mesh(new T.ConeGeometry(1.2, 3, 12), mat(css('--true')));
      nose.rotation.x = -Math.PI / 2; nose.position.set(0, rh * 0.55 + 1.2, -frontY + 1.5);
      robot.add(nose);
      const clawY = mech && mech.claw ? mech.claw.y : -7, grip = mech && mech.claw ? mech.claw.grip_height : 2;
      const carriage = new T.Mesh(new T.BoxGeometry(5, 0.8, 1.2), mat('#555b66'));
      robot.add(carriage);
      const clawMark = new T.Mesh(new T.TorusGeometry(1.4, 0.3, 6, 16), mat(css('--good')));
      clawMark.rotation.x = Math.PI / 2;
      robot.add(clawMark);
      scene.add(robot);
      let meshes = [], pathLine = null, ghostLine = null, built = null;
      function rebuild() {
        for (const m of meshes) scene.remove(m);
        meshes = [];
        if (pathLine) { scene.remove(pathLine); pathLine = null; }
        if (ghostLine) { scene.remove(ghostLine); ghostLine = null; }
        if (SIM && SIM.game) {
          meshes = SIM.game.objects.map(o => { const d = { pin: o[0] === 1, bottom: o[1], top: o[2], opaqueUp: o[3] === 1 }; const m = d.pin ? makePin(d) : makeCup(d); m.visible = false; scene.add(m); return m; });
          pathLine = new T.Line(new T.BufferGeometry().setFromPoints(SIM.samples.map(s => P(s[1], s[2], 0.3))), new T.LineBasicMaterial({ color: css('--true') }));
          scene.add(pathLine);
        }
        if (ghost) {
          ghostLine = new T.Line(new T.BufferGeometry().setFromPoints(ghost.samples.map(s => P(s[1], s[2], 0.25))), new T.LineBasicMaterial({ color: css('--ghost') }));
          scene.add(ghostLine);
        }
        built = SIM;
      }
      function update() {
        if (built !== SIM) rebuild();
        const s = SIM ? SIM.samples[index] : null;
        const pose = s ? [s[1], s[2], s[3]] : preview ? [preview.x, preview.y, preview.heading] : [0, 0, 0];
        robot.position.copy(P(pose[0], pose[1], 0));
        robot.rotation.y = -pose[2] * D2R;
        const lift = s ? s[13] : 0;
        carriage.position.set(0, lift + grip, -clawY);
        clawMark.position.set(mech && mech.claw ? mech.claw.x || 0 : 0, lift + grip, -clawY);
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
            m.position.copy(P(o.x - Math.sin(a) * pin.height / 2, o.y - Math.cos(a) * pin.height / 2, pin.lying_radius));
          } else { m.quaternion.identity(); m.position.copy(P(o.x, o.y, o.z)); }
        }
        meshes.forEach((m, id) => { if (!visible.has(id)) m.visible = false; });
        toggleMeshes.forEach((pv, i) => { pv.userData.spin.rotation.x = pv.userData.base + (SIM ? toggleAngle(i, index) : 0) * D2R; });
      }
      function size() { const w = host3d.clientWidth || 560; renderer.setSize(w, w, false); camera.aspect = 1; camera.updateProjectionMatrix(); }
      let running = false;
      function loop() {
        if (!mode3d) { running = false; return; }
        update(); controls.update(); renderer.render(scene, camera);
        requestAnimationFrame(loop);
      }
      three = { size, start() { if (!running) { running = true; requestAnimationFrame(loop); } } };
    }

    function draw() { if (!mode3d) draw2d(); }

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
      setGhost(previous) { ghost = previous || null; draw(); },
      setPreview(p) { preview = p; if (!SIM) draw(); },
      clearRun() { SIM = null; objTrack = []; toggleTrack = []; draw(); },
      setIndex(i) { index = i; draw(); },
      get index() { return index; },
      get data() { return SIM; },
      setPicking(fn) { onPick = fn; canvas.style.cursor = fn ? 'crosshair' : ''; },
      setGrid(on) { gridOn = on; draw(); },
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
