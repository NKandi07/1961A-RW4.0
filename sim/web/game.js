// Route Lab: the Override game world, a JavaScript port of sim/game-sim.cpp.
// Keep the two in step: same shapes, same order of operations, same events.
(function (root) {
  'use strict';
  const PI = Math.PI;
  const FLOOR = 0, HELD = 1, IN_GOAL = 2, IN_LOADER = 3, HIDDEN = 4, STACKED = 5, IN_TUBE = 6;

  const len = (x, y) => Math.sqrt(x * x + y * y);
  const compass = h => [Math.sin(h), Math.cos(h)];
  const clampT = t => (t < 0 ? 0 : t > 1 ? 1 : t);
  const fmt2 = v => (Math.round(v * 100) / 100).toFixed(2);

  function createGame(field, mech, config) {
    mech = mech || {};
    // driverPeriod: driving practice (the game has a Driver Controlled Period). withAuton: it starts with
    // the 0:15 Autonomous Period, and Match Loads wait for driver control (SG11a)
    const cfg = { mode: config.mode || 'match', alliance: config.alliance || 'red', driverPeriod: !!config.driverPeriod };
    cfg.driverNow = cfg.driverPeriod && !config.withAuton;
    const f = field.field;
    const half = f.half ?? 70.2;
    const wallHeight = f.wall_height ?? 11.54;
    const midfieldL1 = (f.midfield_half_diagonal ?? 23.55) - (f.tape_width ?? 1) / 2 * Math.SQRT2;
    const autoLineHalf = (f.autonomous_line_width ?? 2.5) / 2;
    const pinH = field.pin.height, pinNest = field.pin.nest_depth, pinFlangeTop = field.pin.flange_top;
    const pinR = field.pin.flange_diameter / 2, lyingR = field.pin.lying_radius, lyingHalf = field.pin.lying_half_length;
    const knockSpeed = field.pin.knock_over_speed ?? 18;
    // Ratchet intake: with the claw closed and empty and the cascade this low (in), a Pin on its own on
    // the floor within reach is pulled in, stood up and slid up into the claw
    const INTAKE_MAX_LIFT = 1.0;
    const cupH = field.cup.height, cupR = field.cup.diameter / 2;
    // A Cup lying on its side: a little narrower than its rim on average (the waist), along its length
    const cupLyingR = cupR * 0.85, cupLyingHalf = cupH / 2 - cupR * 0.85;
    const goalR = field.goal_base.collision_radius;
    const loaderWidth = field.loader_shape.width, loaderCollisionDepth = field.loader_shape.collision_depth;
    const toggleLen = field.toggle_shape.length, toggleSetTol = field.toggle_shape.set_tolerance_deg;
    const dropDelayMs = (field.match_loads.drop_delay_s ?? 0.3) * 1000;
    const sc = field.scoring;
    const points = {
      alliance_half: sc.alliance_pin_half, yellow_half: sc.yellow_pin_half, midfield: sc.robot_in_midfield,
      awp_halves: sc.awp.pin_halves, awp_goals: sc.awp.goals, awp_per_goal: sc.awp.halves_per_goal,
      auton_bonus: sc.autonomous_bonus ?? 12, auton_bonus_tie: sc.autonomous_bonus_tie ?? 6,
    };
    // A whole match (Autonomous then Driver Controlled): the score when the Autonomous Period ended
    let autonScore = null;

    // Robot and mechanisms
    const r = mech.robot || {};
    const robotLength = r.length ?? 12.625, robotWidth = r.width ?? 12.625, robotHeight = r.height ?? 14;
    const shape = (r.shape && r.shape.length) ? r.shape.map(s => ({ ...s })) : [{ x0: -robotWidth / 2, y0: -robotLength / 2, x1: robotWidth / 2, y1: robotLength / 2 }];
    const ports = { lift: -1, claw: -1, clawOpenWhen: true, roller: -1 };
    const hasLift = !!mech.lift, hasClaw = !!mech.claw, hasRoller = !!mech.toggle_roller;
    let liftInPerDeg = 0.0082, liftMax = 22;
    if (hasLift) { ports.lift = (mech.lift.port ?? 0) - 1; liftInPerDeg = mech.lift.inches_per_deg ?? 0.0082; liftMax = mech.lift.max_height ?? 22; }
    let clawX = 0, clawY = -6.9, clawReach = 1.8, clawGrip = 2, placeTol = 1, clawStartsHolding = true, clawType = 'piston';
    if (hasClaw) {
      const c = mech.claw;
      ports.claw = (c.port || 'A').toUpperCase().charCodeAt(0) - 65;
      ports.clawOpenWhen = c.open_when ?? true;
      clawX = c.x ?? 0; clawY = c.y ?? -6.9; clawReach = c.reach ?? 1.8; clawGrip = c.grip_height ?? 2;
      placeTol = c.place_tolerance ?? 1; clawStartsHolding = c.starts_holding_preload ?? true;
      clawType = c.type === 'ratchet' ? 'ratchet' : 'piston';
    }
    let rollerReach = 3, rollerMaxOff = 35 * PI / 180, rollerRatio = -0.1667, touchUnsetsToggle = false;
    if (hasRoller) {
      const t = mech.toggle_roller;
      ports.roller = (t.port ?? 0) - 1;
      rollerReach = t.reach ?? 3; rollerMaxOff = (t.max_angle_off_deg ?? 35) * PI / 180; rollerRatio = t.motor_revs_per_flip > 0 ? -120 / (360 * t.motor_revs_per_flip) : (t.toggle_deg_per_motor_deg ?? -1 / 3);
      touchUnsetsToggle = t.touch_unsets_toggle === true;  // SC4b, only if this robot's mechanism rests on the Toggle
    }

    // World
    const objs = [], goals = [], toggles = [], loaders = [], quadrants = [];
    // What each object looks like, for the replay: one list that grows as Match Loads come in, so a live
    // run's viewer sees new objects too
    const objLooks = [];
    let held = -1, heldDz = 0, clawWasOpen = false, lastRollerDeg = 0, liftH = 0;
    // End of the period: every motor stops, so the cascade falls (its motors no longer hold it up).
    // Fall speed: from rest, LIFT_FALL_ACCEL in/s^2 up to LIFT_FALL_MAX in/s (estimates; friction slows it).
    const LIFT_FALL_ACCEL = 150, LIFT_FALL_MAX = 60;
    let periodOver = false, liftFallV = 0, lastStepMs = 0;
    let robotX = 0, robotY = 0, robotH = 0, now = 0, crossedLine = false;
    const lastTouch = {};

    // Recording
    const frames = [], toggleFrames = [], events = [], scoreLine = [], loadLine = [];
    let lastScoreSample = -1000;
    let loadsRed = 0, loadsBlue = 0, loadsCups = 0, loadsStart = [0, 0, 0];
    const skillsLoaders = [];

    function event(text) { events.push([Math.round(now / 10) / 100, text]); }

    function objName(o) {
      if (!o.pin) return o.opaqueUp ? 'Cup' : 'Cup (clear side up)';
      let a = o.bottom, b = o.top;
      if (a === 'yellow' && b !== 'yellow') [a, b] = [b, a];
      if (a === b) return a + '/' + b + ' Pin';
      return a + '/' + b + ' Pin, ' + o.top + ' up';
    }

    // ---- Geometry ----
    function robotPolys(x, y, h) {
      const c = Math.cos(h), s = Math.sin(h);
      return shape.map(rc => {
        const local = [[rc.x0, rc.y0], [rc.x1, rc.y0], [rc.x1, rc.y1], [rc.x0, rc.y1]];
        return local.map(([lx, ly]) => [x + lx * c + ly * s, y - lx * s + ly * c]);
      });
    }
    function robotPoint(lx, ly) {
      const c = Math.cos(robotH), s = Math.sin(robotH);
      return [robotX + lx * c + ly * s, robotY - lx * s + ly * c];
    }
    // Push for a circle out of a convex polygon, or null
    function circlePoly(poly, cx, cy, rad) {
      const n = poly.length;
      let mx = 0, my = 0;
      for (const p of poly) { mx += p[0] / n; my += p[1] / n; }
      let inside = true, bestSep = -1e9, bnx = 0, bny = 0, qx = cx, qy = cy, closestD2 = 1e18;
      for (let i = 0; i < n; i++) {
        const a = poly[i], b = poly[(i + 1) % n];
        const ex = b[0] - a[0], ey = b[1] - a[1];
        let nx = ey, ny = -ex;
        const l = len(nx, ny);
        if (l < 1e-12) continue;
        nx /= l; ny /= l;
        if (nx * (a[0] - mx) + ny * (a[1] - my) < 0) { nx = -nx; ny = -ny; }
        const sep = (cx - a[0]) * nx + (cy - a[1]) * ny;
        if (sep > 0) inside = false;
        if (sep > bestSep) { bestSep = sep; bnx = nx; bny = ny; }
        const t = clampT(((cx - a[0]) * ex + (cy - a[1]) * ey) / Math.max(ex * ex + ey * ey, 1e-12));
        const px = a[0] + ex * t, py = a[1] + ey * t;
        const d2 = (cx - px) * (cx - px) + (cy - py) * (cy - py);
        if (d2 < closestD2) { closestD2 = d2; qx = px; qy = py; }
      }
      if (inside) return [bnx * (rad - bestSep), bny * (rad - bestSep)];
      const d = Math.sqrt(closestD2);
      if (d >= rad) return null;
      const dx = d > 1e-9 ? (cx - qx) / d : bnx, dy = d > 1e-9 ? (cy - qy) / d : bny;
      return [dx * (rad - d), dy * (rad - d)];
    }
    // Separating axis: vector moving polygon a out of b, or null
    function polyPoly(a, b) {
      let best = 1e18, ax = 0, ay = 0;
      for (const p of [a, b]) {
        for (let i = 0; i < p.length; i++) {
          const ex = p[(i + 1) % p.length][0] - p[i][0], ey = p[(i + 1) % p.length][1] - p[i][1];
          let nx = ey, ny = -ex;
          const l = len(nx, ny);
          if (l < 1e-12) continue;
          nx /= l; ny /= l;
          let amin = 1e18, amax = -1e18, bmin = 1e18, bmax = -1e18;
          for (const q of a) { const v = q[0] * nx + q[1] * ny; amin = Math.min(amin, v); amax = Math.max(amax, v); }
          for (const q of b) { const v = q[0] * nx + q[1] * ny; bmin = Math.min(bmin, v); bmax = Math.max(bmax, v); }
          const overlap = Math.min(amax, bmax) - Math.max(amin, bmin);
          if (overlap <= 0) return null;
          if (overlap < best) { best = overlap; const flip = (amin + amax) / 2 < (bmin + bmax) / 2 ? -1 : 1; ax = nx * flip; ay = ny * flip; }
        }
      }
      return [ax * best, ay * best];
    }
    function loaderBoxes() {
      return loaders.map(l => {
        const wallX = l.x < 0 ? -half : half;
        const inner = l.x < 0 ? -half + loaderCollisionDepth : half - loaderCollisionDepth;
        const x0 = Math.min(wallX, inner), x1 = Math.max(wallX, inner);
        const y0 = l.y - loaderWidth / 2, y1 = l.y + loaderWidth / 2;
        return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      });
    }

    // ---- Scoring Objects ----
    const lyingRadius = o => (o.pin ? lyingR : cupLyingR), lyingHalfLen = o => (o.pin ? lyingHalf : cupLyingHalf);
    const objHeight = o => (o.lying ? 2 * lyingRadius(o) : (o.pin ? pinH : cupH));
    const objRadius = o => (o.lying ? lyingRadius(o) : (o.pin ? pinR : cupR));
    const rootOf = i => { while (objs[i].below >= 0) i = objs[i].below; return i; };
    const topOf = i => { while (objs[i].above >= 0) i = objs[i].above; return i; };
    const nestZ = (below, o) => (below.pin ? below.z + pinFlangeTop : below.z + cupH - pinNest);
    function setChainState(i, st) { for (let k = i; k >= 0; k = objs[k].above) objs[k].state = st; }
    function layoutAbove(i) {
      for (let k = objs[i].above, b = i; k >= 0; b = k, k = objs[k].above) {
        objs[k].x = objs[b].x; objs[k].y = objs[b].y; objs[k].z = nestZ(objs[b], objs[k]); objs[k].lying = false;
      }
    }
    function subCircles(o) {
      if (!o.lying) return [[o.x, o.y, 0]];
      const [ux, uy] = compass(o.angle);
      const hl = lyingHalfLen(o);
      return [-1, 0, 1].map(k => [o.x + ux * k * hl, o.y + uy * k * hl, k * hl]);
    }
    function moveObj(o, px, py, offset) {
      o.x += px; o.y += py;
      if (o.lying && Math.abs(offset) > 1e-9) {
        const [ux, uy] = compass(o.angle);
        const torque = (ux * offset) * py - (uy * offset) * px;
        o.angle -= torque / (offset * offset + 1);
      }
      o.dirty = true;
    }
    const isFloorRoot = o => o.state === FLOOR && o.below < 0;

    function resolveStatics(i) {
      const o = objs[i];
      for (let iter = 0; iter < 2; iter++) {
        let c = subCircles(o);
        const rad = objRadius(o);
        for (let k = 0; k < c.length; k++) {
          let px = 0, py = 0;
          const limit = half - rad;
          if (c[k][0] > limit) px = limit - c[k][0];
          if (c[k][0] < -limit) px = -limit - c[k][0];
          if (c[k][1] > limit) py = limit - c[k][1];
          if (c[k][1] < -limit) py = -limit - c[k][1];
          if (px !== 0 || py !== 0) { moveObj(o, px, py, c[k][2]); c = subCircles(o); }
          for (const g of goals) {
            const dx = c[k][0] - g.x, dy = c[k][1] - g.y, dist = len(dx, dy), minD = goalR + rad;
            if (dist < minD) {
              const ux = dist > 1e-9 ? dx / dist : 1, uy = dist > 1e-9 ? dy / dist : 0;
              moveObj(o, ux * (minD - dist), uy * (minD - dist), c[k][2]); c = subCircles(o);
            }
          }
          for (const l of loaders) {
            if (l.current < 0 || l.current === i) continue;
            const dx = c[k][0] - objs[l.current].x, dy = c[k][1] - objs[l.current].y, dist = len(dx, dy), minD = pinR + rad;
            if (dist < minD) {
              const ux = dist > 1e-9 ? dx / dist : 1, uy = dist > 1e-9 ? dy / dist : 0;
              moveObj(o, ux * (minD - dist), uy * (minD - dist), c[k][2]); c = subCircles(o);
            }
          }
          for (const box of loaderBoxes()) {
            const p = circlePoly(box, c[k][0], c[k][1], rad);
            if (p) { moveObj(o, p[0], p[1], c[k][2]); c = subCircles(o); }
          }
        }
      }
    }
    function resolvePairs() {
      for (let iter = 0; iter < 3; iter++) {
        let any = false;
        for (let i = 0; i < objs.length; i++) {
          if (!objs[i].dirty || !isFloorRoot(objs[i])) continue;
          for (let j = 0; j < objs.length; j++) {
            if (j === i || !isFloorRoot(objs[j])) continue;
            const a = objs[i], b = objs[j];
            if (Math.abs(a.x - b.x) > 9 || Math.abs(a.y - b.y) > 9) continue;
            const ca = subCircles(a), cb = subCircles(b), ra = objRadius(a), rb = objRadius(b);
            for (const p of ca) {
              for (const q of cb) {
                const dx = p[0] - q[0], dy = p[1] - q[1], dist = len(dx, dy), minD = ra + rb;
                if (dist >= minD) continue;
                const ux = dist > 1e-9 ? dx / dist : 1, uy = dist > 1e-9 ? dy / dist : 0, depth = (minD - dist) / 2;
                moveObj(a, ux * depth, uy * depth, p[2]);
                moveObj(b, -ux * depth, -uy * depth, q[2]);
                any = true;
              }
            }
            if (b.dirty) resolveStatics(j);
          }
          resolveStatics(i);
        }
        if (!any) break;
      }
    }

    // ---- Scoring ----
    function toggleColor(quadrantId) {
      const q = quadrants.find(x => x.id === quadrantId);
      if (!q) return 'yellow';
      const t = toggles.find(x => x.id === q.toggle);
      if (!t) return 'yellow';
      if (t.touched && touchUnsetsToggle) return 'yellow';
      const nearest = Math.round(t.angle / 120);
      if (Math.abs(t.angle - nearest * 120) > toggleSetTol) return 'yellow';
      const idx = ((nearest % 3) + 3) % 3;
      return t.faces.length ? t.faces[idx % t.faces.length] : 'yellow';
    }
    const quadrantColor = id => (quadrants.find(q => q.id === id) || {}).color || '';
    function visibleHalves(g) {
      const chain = [];
      for (let k = g.first; k >= 0; k = objs[k].above) chain.push(k);
      const out = [];
      for (let k = 0; k < chain.length; k++) {
        const o = objs[chain[k]];
        if (!o.pin) continue;
        const bottomHidden = k === 0 || (!objs[chain[k - 1]].pin && objs[chain[k - 1]].opaqueUp);
        const topHidden = k + 1 < chain.length && !objs[chain[k + 1]].pin && !objs[chain[k + 1]].opaqueUp;
        if (!bottomHidden) out.push(o.bottom);
        if (!topHidden) out.push(o.top);
      }
      return out;
    }
    function robotInMidfield() {
      const d = [[0, midfieldL1], [midfieldL1, 0], [0, -midfieldL1], [-midfieldL1, 0]];
      return robotPolys(robotX, robotY, robotH).some(p => polyPoly(p, d));
    }
    function robotTouchingPerimeter() {
      return robotPolys(robotX, robotY, robotH).some(p => p.some(q => Math.abs(q[0]) > half - 0.15 || Math.abs(q[1]) > half - 0.15));
    }
    // Why a Goal's yellow halves earn nothing, for its score line ('' when they count)
    function yellowWhy(g, halves, mid, qcolor, toggle, skills, endOfMatch, inMidfield) {
      if (!halves.includes('yellow')) return '';
      if (mid) return endOfMatch && inMidfield ? '' : ' (yellow here counts only with your robot in the Midfield at the end)';
      if (skills ? toggle === qcolor : toggle !== 'yellow') return '';
      const q = quadrants.find(x => x.id === g.quadrant), t = q && toggles.find(x => x.id === q.toggle);
      if (t && t.touched && touchUnsetsToggle) return ` (${g.quadrant} Toggle: a robot is touching it, so it isn't set to a color, SC4b)`;
      return toggle === 'yellow' ? ` (${g.quadrant} Toggle isn't set)` : ` (${g.quadrant} Toggle is ${toggle})`;
    }
    function computeScore(endOfMatch) {
      const s = { red: 0, blue: 0, skills: 0, midfield: robotInMidfield(), perimeter: robotTouchingPerimeter(), awpHalves: 0, awpGoals: 0, lines: [], bySide: { red: 0, blue: 0, mid: 0 } };
      const skills = cfg.mode === 'skills';
      for (const g of goals) {
        const halves = visibleHalves(g);
        if (!halves.length) continue;
        const mid = g.quadrant === 'midfield';
        const qcolor = mid ? '' : quadrantColor(g.quadrant);
        const toggle = mid ? '' : toggleColor(g.quadrant);
        let gr = 0, gb = 0, gs = 0, ours = 0;
        for (const h of halves) {
          if (skills) {
            if (h === 'red' && (mid || qcolor === 'red')) gs += points.alliance_half;
            else if (h === 'blue' && (mid || qcolor === 'blue')) gs += points.alliance_half;
            else if (h === 'yellow') { const owned = mid ? (endOfMatch && s.midfield) : (toggle === qcolor); if (owned) gs += points.yellow_half; }
          } else {
            let owner = h;
            if (h === 'yellow') owner = mid ? (endOfMatch && s.midfield ? cfg.alliance : '') : toggle;
            const value = h === 'yellow' ? points.yellow_half : points.alliance_half;
            if (owner === 'red') gr += value;
            if (owner === 'blue') gb += value;
            if (owner === cfg.alliance) ours++;
          }
        }
        if (!skills && (mid || qcolor === cfg.alliance)) { s.awpHalves += ours; if (ours >= points.awp_per_goal) s.awpGoals++; }
        s.red += gr; s.blue += gb; s.skills += gs;
        if (skills) s.bySide[mid ? 'mid' : (qcolor === 'blue' ? 'blue' : 'red')] += gs;
        s.lines.push((skills ? `Goal ${g.id}: ${halves.join(', ')} -> ${gs} pts` : `Goal ${g.id}: ${halves.join(', ')} -> red ${gr}, blue ${gb}`) + yellowWhy(g, halves, mid, qcolor, toggle, skills, endOfMatch, s.midfield));
      }
      if (skills && endOfMatch && s.midfield) { s.skills += points.midfield; s.bySide.mid += points.midfield; }
      return s;
    }

    function autonBonus() {
      if (!autonScore) return { red: 0, blue: 0 };
      if (autonScore.red === autonScore.blue) return { red: points.auton_bonus_tie, blue: points.auton_bonus_tie };
      return autonScore.red > autonScore.blue ? { red: points.auton_bonus, blue: 0 } : { red: 0, blue: points.auton_bonus };
    }
    // Driving practice in a match: plus the Autonomous Bonus, and at the end of the Match the robot in
    // the Midfield (SC6, 8 points). Anything else: the plain score.
    function matchScore(endOfMatch) {
      if (!cfg.driverPeriod || cfg.mode === 'skills') return computeScore(endOfMatch && cfg.mode === 'skills');
      const s = computeScore(endOfMatch);
      const b = autonBonus();
      if (b.red || b.blue) { s.red += b.red; s.blue += b.blue; s.lines.push(`Autonomous Bonus (SC7): red ${b.red}, blue ${b.blue} (Autonomous Period ended ${autonScore.red}–${autonScore.blue})`); }
      if (endOfMatch && s.midfield) { s[cfg.alliance] += points.midfield; s.lines.push(`Robot ended in the Midfield (SC6): ${cfg.alliance} +${points.midfield}`); }
      return s;
    }

    // ---- Loaders ----
    function layoutTube(l) {
      let z = 3.5;
      for (let s = l.next; s < l.queue.length; s++) {
        const stack = l.queue[s];
        stack.forEach((id, k) => {
          const o = objs[id];
          o.x = l.x; o.y = l.y; o.state = IN_TUBE;
          o.below = k ? stack[k - 1] : -1; o.above = k + 1 < stack.length ? stack[k + 1] : -1;
        });
        objs[stack[0]].z = z;
        layoutAbove(stack[0]);
        const top = topOf(stack[0]);
        z = objs[top].z + objHeight(objs[top]);
      }
    }
    function spawnLoad(l) {
      if (l.next >= l.queue.length) { l.current = -1; return; }
      const stack = l.queue[l.next++];
      stack.forEach((id, k) => {
        const o = objs[id];
        o.x = l.x; o.y = l.y; o.below = k ? stack[k - 1] : -1; o.above = k + 1 < stack.length ? stack[k + 1] : -1;
        o.state = IN_LOADER; o.loader = k ? -1 : loaders.indexOf(l);
      });
      objs[stack[0]].z = 0;
      layoutAbove(stack[0]);
      l.current = stack[0];
      layoutTube(l);
    }
    function makeObj(spec) {
      const o = {
        id: objs.length, pin: (spec.type || 'pin') === 'pin', bottom: spec.bottom || 'yellow', top: spec.top || 'yellow',
        opaqueUp: (spec.up || 'opaque') !== 'clear', x: 0, y: 0, z: 0, angle: 0, lying: false,
        below: -1, above: -1, goal: -1, loader: -1, state: HIDDEN, dirty: false, jammed: false,
        rx: 1e9, ry: 0, rz: 0, ra: 0, rstate: -1, rlying: false,
      };
      objs.push(o);
      objLooks.push([o.pin ? 1 : 0, o.bottom, o.top, o.opaqueUp ? 1 : 0]);
      return o.id;
    }
    function makeStack(items, x, y, st) {
      let prev = -1;
      for (const it of items) {
        const id = makeObj(it);
        const o = objs[id];
        o.x = x; o.y = y; o.state = st;
        if (prev >= 0) { o.below = prev; objs[prev].above = id; }
        prev = id;
      }
    }
    const usedInMode = e => !e.modes || e.modes.includes(cfg.mode);

    // ---- Claw ----
    const clawPoint = () => robotPoint(clawX, clawY);
    function distToObj(o, p) {
      if (!o.lying) return len(p[0] - o.x, p[1] - o.y);
      const [ux, uy] = compass(o.angle), L = lyingHalfLen(o) + lyingRadius(o);
      const ax = o.x - ux * L, ay = o.y - uy * L, ex = 2 * ux * L, ey = 2 * uy * L;
      const t = Math.max(0, Math.min(1, ((p[0] - ax) * ex + (p[1] - ay) * ey) / (ex * ex + ey * ey)));
      return len(p[0] - (ax + ex * t), p[1] - (ay + ey * t));
    }
    // Knocking over: a standing Pin, Cup or stack on the floor, hit fast enough, tips over away from the
    // robot. Taller for its base tips easier: the speed needed is knockSpeed (for a lone Pin) scaled by
    // sqrt((base radius / height) / (Pin's)). Each piece lands lying where it was along the stack's
    // length, and the stack comes apart. Same as game-sim.cpp's knockOver().
    function knockOver(o, push, speed) {
      if (o.lying || o.below >= 0 || o.state !== FLOOR) return false;
      const chain = [];
      for (let k = o.id; k >= 0; k = objs[k].above) chain.push(objs[k]);
      const top = chain[chain.length - 1], H = top.z + objHeight(top) - o.z;
      const need = knockSpeed * Math.sqrt(((o.pin ? pinR : cupR) / H) / (pinR / pinH));
      if (!(speed >= need)) return false;
      const a = Math.atan2(push[0], push[1]), ux = Math.sin(a), uy = Math.cos(a);
      const bx = o.x, by = o.y, bz = o.z;
      const names = chain.map(objName), along = chain.map(c => c.z - bz + objHeight(c) / 2);
      chain.forEach((c, i) => {
        c.above = -1; c.below = -1; c.lying = true; c.angle = a; c.z = 0; c.state = FLOOR; c.dirty = true;
        c.x = bx + ux * along[i]; c.y = by + uy * along[i];
      });
      event(`Knocked over ${names.join(' + ')} (hit at ${speed.toFixed(0)} in/s, needs ${need.toFixed(0)})`);
      return true;
    }
    // Ratchet claw intake: a Pin on its own on the floor (standing or lying) slides up into the claw
    function intake() {
      if (liftH > INTAKE_MAX_LIFT) return false;
      const c = clawPoint();
      let best = -1, bestD = 1e9;
      for (let i = 0; i < objs.length; i++) {
        const o = objs[i];
        if (!o.pin || o.state !== FLOOR || o.below >= 0 || o.above >= 0) continue;
        const d = distToObj(o, c);
        if (d <= clawReach && d < bestD) { best = i; bestD = d; }
      }
      if (best < 0) return false;
      const o = objs[best], was = objName(o) + (o.lying ? ' (lying down)' : '');
      o.lying = false; o.angle = 0; o.x = c[0]; o.y = c[1]; o.z = liftH;
      held = best; heldDz = 0;
      setChainState(best, HELD);
      event(`Intook ${was} from the floor: it slid up into the claw`);
      return true;
    }
    function grab() {
      const c = clawPoint(), gripZ = liftH + clawGrip;
      let best = -1;
      for (let i = 0; i < objs.length; i++) {
        const o = objs[i];
        if (o.state === HIDDEN || o.state === HELD || o.state === IN_TUBE) continue;
        if (!o.pin && o.lying) continue;  // A Cup on its side can't be grabbed
        if (distToObj(o, c) > clawReach) continue;
        if (gripZ < o.z - 0.2 || gripZ > o.z + objHeight(o) + 0.2) continue;
        if (best < 0) { best = i; continue; }
        const d = distToObj(o, c), db = distToObj(objs[best], c);
        if (d < db - 0.3 || (Math.abs(d - db) <= 0.3 && o.z < objs[best].z)) best = i;
      }
      if (best < 0) return;
      const o = objs[best];
      let from = o.state === IN_GOAL ? 'a Goal' : (o.state === IN_LOADER ? 'a Loader' : 'the floor');
      if (o.below >= 0) { objs[o.below].above = -1; o.below = -1; }
      if (o.goal >= 0) { goals[o.goal].first = -1; from = 'Goal ' + goals[o.goal].id; o.goal = -1; }
      if (o.loader >= 0) {
        const l = loaders[o.loader];
        from = 'Loader ' + l.id;
        l.current = -1;
        if (l.next < l.queue.length) l.dropAt = now + dropDelayMs;
        o.loader = -1;
      }
      held = best;
      heldDz = o.z - liftH;
      setChainState(best, HELD);
      let pins = 0, cups = 0;
      const what = [];
      for (let k = best; k >= 0; k = objs[k].above) { if (objs[k].pin) pins++; else cups++; what.push(objName(objs[k])); }
      event('Grabbed ' + what.join(' + ') + ' from ' + from);
      if (pins > 1 || cups > 1) event('SG6: holding more than one Pin or Cup');
    }
    const compatible = (below, o) => !(o.lying || below.lying || below.above >= 0) && below.pin !== o.pin;
    function heldSupport(o) {
      let level = 0;
      for (const g of goals) {
        const d = len(o.x - g.x, o.y - g.y);
        if (g.first < 0) {
          if (d <= placeTol && o.pin && !o.lying) level = Math.max(level, g.h - pinNest);
          else if (d < goalR * 0.7 + objRadius(o)) level = Math.max(level, g.h);
        } else {
          const t = topOf(g.first), top = objs[t].z + objHeight(objs[t]);
          if (d <= placeTol && compatible(objs[t], o)) level = Math.max(level, nestZ(objs[t], o));
          else if (d < cupR + objRadius(o)) level = Math.max(level, top);
        }
      }
      for (const rt of objs) {
        if (!isFloorRoot(rt) || rt.id === o.id) continue;
        const t = topOf(rt.id), d = len(o.x - objs[t].x, o.y - objs[t].y);
        if (d > cupR + objRadius(o)) continue;
        const top = objs[t].z + objHeight(objs[t]);
        level = Math.max(level, d <= placeTol && compatible(objs[t], o) ? nestZ(objs[t], o) : top);
      }
      return level;
    }
    function release() {
      const i = held;
      held = -1;
      const o = objs[i];
      let bestGoal = -1, bestObj = -1, bestTop = -1e9;
      goals.forEach((goal, g) => {
        if (len(o.x - goal.x, o.y - goal.y) > placeTol) return;
        if (goal.first < 0) {
          if (o.pin && !o.lying && o.z >= goal.h - pinNest - 0.3 && goal.h > bestTop) { bestTop = goal.h; bestGoal = g; bestObj = -1; }
        } else {
          const t = topOf(goal.first), top = objs[t].z + objHeight(objs[t]);
          if (compatible(objs[t], o) && o.z >= top - 1 - pinNest && top > bestTop) { bestTop = top; bestGoal = -1; bestObj = t; }
        }
      });
      for (let k = 0; k < objs.length; k++) {
        if (!isFloorRoot(objs[k]) || k === i) continue;
        const t = topOf(k), top = objs[t].z + objHeight(objs[t]);
        if (len(o.x - objs[t].x, o.y - objs[t].y) > placeTol) continue;
        if (compatible(objs[t], o) && o.z >= top - 1 - pinNest && top > bestTop) { bestTop = top; bestGoal = -1; bestObj = t; }
      }
      if (bestGoal >= 0) {
        const g = goals[bestGoal];
        g.first = i; o.goal = bestGoal; o.x = g.x; o.y = g.y; o.z = g.h - pinNest;
        setChainState(i, IN_GOAL);
        layoutAbove(i);
        event('Placed ' + objName(o) + ' on Goal ' + g.id);
        return;
      }
      if (bestObj >= 0) {
        const t = objs[bestObj];
        t.above = i; o.below = bestObj; o.x = t.x; o.y = t.y; o.z = nestZ(t, o);
        const rt = rootOf(bestObj);
        setChainState(i, objs[rt].goal >= 0 ? IN_GOAL : STACKED);
        layoutAbove(i);
        const where = objs[rt].goal >= 0 ? 'Goal ' + goals[objs[rt].goal].id : 'a stack on the floor';
        event('Placed ' + objName(o) + ' on ' + objName(t) + ' (' + where + ')');
        return;
      }
      const drop = o.z;
      o.z = 0;
      if (o.pin && o.above < 0 && drop > 5) { o.lying = true; o.angle = robotH + PI; }
      setChainState(i, FLOOR);
      for (let k = o.above; k >= 0; k = objs[k].above) objs[k].state = STACKED;
      layoutAbove(i);
      o.dirty = true;
      resolveStatics(i);
      layoutAbove(i);
      const what = [];
      for (let k = i; k >= 0; k = objs[k].above) what.push(objName(objs[k]));
      event(`Dropped ${what.join(' + ')} on the floor (from ${drop.toFixed(1)} in up)${o.lying ? ', it tipped over' : ''}`);
    }

    function startChecks() {
      const polys = robotPolys(robotX, robotY, robotH);
      let wall = false, line = false, goalTouch = false, loaderTouch = false, zoneTouch = false, objectTouch = false;
      const side = cfg.alliance === 'red' ? 1 : -1, zone = f.load_zone_size ?? 23.1;
      const boxes = loaderBoxes();
      for (const p of polys) {
        for (const q of p) {
          if (Math.abs(q[0]) > half - 0.3 || Math.abs(q[1]) > half - 0.3) wall = true;
          if (side * (q[0] + q[1]) / Math.SQRT2 > -autoLineHalf) line = true;
        }
        for (const g of goals) if (circlePoly(p, g.x, g.y, goalR + 0.05)) goalTouch = true;
        for (const b of boxes) if (polyPoly(p, b)) loaderTouch = true;
        for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
          const x0 = sx < 0 ? -half : half - zone, y0 = sy < 0 ? -half : half - zone;
          if (polyPoly(p, [[x0, y0], [x0 + zone, y0], [x0 + zone, y0 + zone], [x0, y0 + zone]])) zoneTouch = true;
        }
        for (const o of objs) {
          if (o.state !== FLOOR || o.id === held) continue;
          for (const c of subCircles(o)) if (circlePoly(p, c[0], c[1], objRadius(o))) objectTouch = true;
        }
      }
      if (!wall) event('Start (SG1f): the robot should touch the Field Perimeter');
      if (cfg.mode === 'match' && line) event(`Start (SG1f): the robot should be fully on the ${cfg.alliance} side of the Autonomous Line`);
      if (cfg.mode === 'skills' && !(robotX < -Math.abs(robotY))) event('Start (RSC2a): in Skills the robot starts in the Quadrant next to the red Alliance Station (the left one)');
      if (goalTouch) event('Start (SG1c): the robot is touching a Goal');
      if (loaderTouch) event('Start (SG1c): the robot is touching a Loader');
      if (zoneTouch) event('Start (SG1c): the robot is touching a Load Zone');
      if (objectTouch) event('Start (SG1b): the robot is touching a Scoring Object other than its Preload');
    }

    // ---- Build the field ----
    for (const q of field.quadrants) quadrants.push({ id: q.id, color: q.color, toggle: q.toggle });
    for (const g of field.goals) goals.push({ id: g.id, type: g.type, color: g.color, quadrant: g.quadrant, x: g.x, y: g.y, h: field.goal_types[g.type].height, first: -1 });
    for (const t of field.toggles) toggles.push({ id: t.id, quadrant: t.quadrant, axis: t.axis || 'x', x: t.x, y: t.y, faces: t.faces.slice(), angle: 0, recordedAngle: 1e9, touched: false, recordedTouched: false, lastColor: 'yellow' });
    for (const l of field.loaders) loaders.push({ id: l.id, alliance: l.alliance, x: l.x, y: l.y, queue: [], next: 0, current: -1, dropAt: -1 });
    const layout = field.layout;
    for (const s of layout.stacks) if (usedInMode(s)) makeStack(s.items, s.x, s.y, FLOOR);
    for (const group of layout.lying_pins) {
      if (!usedInMode(group)) continue;
      const [cx, cy] = group.around, off = group.offset ?? 4;
      for (const p of group.pins) {
        const o = objs[makeObj(p)];
        const a = p.angle * PI / 180;
        o.lying = true; o.angle = a; o.x = cx + Math.sin(a) * off; o.y = cy + Math.cos(a) * off; o.z = 0; o.state = FLOOR;
      }
    }
    for (const gp of layout.goal_pins) {
      if (!usedInMode(gp)) continue;
      const g = goals.findIndex(x => x.id === gp.goal);
      if (g < 0) continue;
      const o = objs[makeObj(gp)];
      o.goal = g; o.x = goals[g].x; o.y = goals[g].y; o.z = goals[g].h - pinNest; o.state = IN_GOAL;
      goals[g].first = o.id;
    }
    for (const o of objs) if (o.below < 0) layoutAbove(o.id);
    for (const o of objs) if (o.below >= 0 && o.state === FLOOR) o.state = STACKED;
    const sk = field.match_loads.skills;
    loadsRed = cfg.mode === 'skills' ? sk.red_yellow_pins : 0;
    loadsBlue = cfg.mode === 'skills' ? sk.blue_yellow_pins : 0;
    loadsCups = cfg.mode === 'skills' ? sk.cups : 0;
    if (cfg.mode === 'skills') for (const id of sk.loaders) skillsLoaders.push(id);
    else if (cfg.driverPeriod) {
      // Driver control in a match (driving practice): the alliance's own Loaders, 10 Cups and 10
      // alliance/yellow Pins per Alliance (Field Overview)
      const blue = cfg.alliance === 'blue';
      loadsRed = blue ? 0 : 10; loadsBlue = blue ? 10 : 0; loadsCups = 10;
      for (const l of field.loaders) if (l.alliance === (blue ? 'blue' : 'red')) skillsLoaders.push(l.id);
    }
    loadsStart = [loadsRed, loadsBlue, loadsCups];
    if (hasClaw && clawStartsHolding) {
      const color = cfg.mode === 'skills' ? 'red' : cfg.alliance;
      const id = makeObj(field.preload[color]);
      objs[id].state = HELD;
      held = id;
      heldDz = 0;
    }

    // ---- Public ----
    return {
      ports, shape, robotLength, robotWidth, robotHeight, half, wallHeight,
      driveInchesPerRev: (mech.drive && mech.drive.inches_per_motor_rev) || 0,
      driveTravelScale: (mech.drive && +mech.drive.travel_scale > 0) ? +mech.drive.travel_scale : 1,
      liftHeight: () => liftH,
      clawClosed: () => !clawWasOpen,
      // The period is over: motors off, the cascade falls
      endPeriod() { if (periodOver) return; periodOver = true; liftFallV = 0; if (hasLift && liftH > 0.05) event('Period over: motors off, so the cascade drops'); },
      clawType: () => clawType,
      scoreNow: () => matchScore(true),
      // The Autonomous Period is over (0:15): its score decides the Autonomous Bonus (SC7), and Match
      // Loads may go in from now on (SG11a)
      startDriverPeriod() {
        if (cfg.driverNow) return;
        const s = computeScore(false);  // SC7a: no end-of-Match Midfield scoring here
        autonScore = { red: s.red, blue: s.blue };
        cfg.driverNow = true;
        const b = autonBonus();
        event(`Autonomous Period over: red ${s.red} – blue ${s.blue}. Autonomous Bonus: ${b.red && b.blue ? 'tie, ' + b.red + ' each' : (b.red ? 'red +' + b.red : 'blue +' + b.blue)} (SC7)`);
      },
      autonScore: () => autonScore,
      // Loaders that take Match Loads now, in matchLoad() slot order: where they are and whether empty
      // robotIn: some part of the robot is in the Loader's Load Zone (the corner square it stands in)
      loaderSlots: () => {
        const polys = robotPolys(robotX, robotY, robotH), zone = f.load_zone_size ?? 23.1;
        return skillsLoaders.map(id => {
          const l = loaders.find(c => c.id === id);
          const x0 = l.x < 0 ? -half : half - zone, y0 = l.y < 0 ? -half : half - zone;
          const sq = [[x0, y0], [x0 + zone, y0], [x0 + zone, y0 + zone], [x0, y0 + zone]];
          return { id, x: l.x, y: l.y, empty: l.current < 0 && l.next >= l.queue.length && l.dropAt < 0, robotIn: polys.some(p => polyPoly(p, sq)) };
        });
      },
      loadsLeft: () => ({ red: loadsRed, blue: loadsBlue, cups: loadsCups }),
      liftMax: () => liftMax,
      touchUnsetsToggle: () => touchUnsetsToggle,
      matchLoadsLeft: kind => (kind === 0 ? loadsRed : kind === 1 ? loadsBlue : loadsCups),

      start(x, y, h) {
        robotX = x; robotY = y; robotH = h; clawWasOpen = false;
        if (held >= 0) { const c = clawPoint(); objs[held].x = c[0]; objs[held].y = c[1]; objs[held].z = 0; }
        startChecks();
      },

      // Returns the robot's position pushed out of everything it can't move
      // Squaring up on a wall: pushing into a Field Perimeter wall with a corner on it, the robot pivots
      // on that corner until a face sits flush (the far corner keeps going at the blocked speed).
      // Returns the heading change (rad). Same as game-sim.cpp's wallAlign().
      wallAlign(x, y, h, blockedSpeed, dt) {
        if (!(blockedSpeed > 0) || !(dt > 0)) return 0;
        const TOUCH = 0.3, QUARTER = PI / 2;
        let best = 0;
        for (const [nx, ny] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          let touching = false;
          for (const p of robotPolys(x, y, h)) for (const q of p) if (q[0] * nx + q[1] * ny >= half - TOUCH) touching = true;
          if (!touching) continue;
          // Heading error to the nearest square-on angle (front, back or a side flush with this wall)
          const wallH = Math.atan2(nx, ny);
          let e = (h - wallH) % QUARTER;
          if (e > QUARTER / 2) e -= QUARTER;
          if (e < -QUARTER / 2) e += QUARTER;
          if (Math.abs(e) < 0.002) continue;
          const turn = Math.min(Math.abs(e), blockedSpeed / Math.max(robotWidth / 2, 0.5) * dt);  // pivoting on a corner: lever ~ half the width
          if (turn > Math.abs(best)) best = -Math.sign(e) * turn;
        }
        return best;
      },
      resolveRobot(x, y, h) {
        const contact = [];
        const boxes = loaderBoxes();
        for (let iter = 0; iter < 3; iter++) {
          let moved = false;
          for (const p of robotPolys(x, y, h)) {
            let dx = 0, dy = 0;
            for (const q of p) {
              if (q[0] > half) dx = Math.min(dx, half - q[0]);
              if (q[0] < -half) dx = Math.max(dx, -half - q[0]);
              if (q[1] > half) dy = Math.min(dy, half - q[1]);
              if (q[1] < -half) dy = Math.max(dy, -half - q[1]);
            }
            if (dx !== 0 || dy !== 0) { x += dx; y += dy; moved = true; }
          }
          for (const p of robotPolys(x, y, h)) {
            for (const g of goals) {
              if (Math.abs(g.x - x) > 14 || Math.abs(g.y - y) > 14) continue;
              const push = circlePoly(p, g.x, g.y, goalR);
              if (push) { x -= push[0]; y -= push[1]; moved = true; if (!contact.includes(g.id)) contact.push(g.id); }
            }
            for (const l of loaders) {
              if (l.current < 0) continue;
              const push = circlePoly(p, objs[l.current].x, objs[l.current].y, pinR);
              if (push) { x -= push[0]; y -= push[1]; moved = true; }
            }
            for (const box of boxes) { const m = polyPoly(p, box); if (m) { x += m[0]; y += m[1]; moved = true; } }
            for (const o of objs) {
              if (!o.jammed || !isFloorRoot(o)) continue;
              for (const c of subCircles(o)) { const push = circlePoly(p, c[0], c[1], objRadius(o)); if (push) { x -= push[0]; y -= push[1]; moved = true; } }
            }
          }
          if (!moved) break;
        }
        for (const id of contact) {
          if (lastTouch[id] === undefined || now - lastTouch[id] > 500) event('Robot touched Goal ' + id);
          lastTouch[id] = now;
        }
        return [x, y];
      },

      step(nowMs, x, y, h, input) {
        const dt = lastStepMs ? Math.max(0, (nowMs - lastStepMs) / 1000) : 0;
        lastStepMs = nowMs;
        // Robot speed at its edge (driving plus turning, ~6 in out): what decides if a Pin tips over
        const hitSpeed = dt > 0 ? (Math.hypot(x - robotX, y - robotY) + Math.abs(h - robotH) * 6) / dt : 0;
        now = nowMs; robotX = x; robotY = y; robotH = h;
        if (periodOver) {
          liftFallV = Math.min(LIFT_FALL_MAX, liftFallV + LIFT_FALL_ACCEL * dt);
          liftH = Math.max(0, liftH - liftFallV * dt);
        } else liftH = hasLift ? Math.max(0, Math.min(liftMax, input.liftMotorDeg * liftInPerDeg)) : 0;
        if (hasClaw && !periodOver) {
          if (input.clawOpen && !clawWasOpen && held >= 0) release();
          // Piston claw: grabs only at the moment it closes. Ratchet claw: while closed and empty, its
          // rollers take whatever comes into reach, even while driving, and center it like a grab
          if (!input.clawOpen && held < 0 && clawType === 'ratchet') intake();
          if (!input.clawOpen && held < 0 && (clawWasOpen || clawType === 'ratchet')) grab();
          clawWasOpen = input.clawOpen;
        }
        if (held >= 0) {
          const c = clawPoint(), o = objs[held], prevZ = o.z;
          o.x = c[0]; o.y = c[1]; o.z = Math.max(0, liftH + heldDz);
          const floorZ = heldSupport(o);
          const restingOn = prevZ >= floorZ - 0.05 && o.z < floorZ;
          if (restingOn) o.z = floorZ;
          if (o.lying) o.angle = robotH + PI / 2;
          layoutAbove(held);
          // The falling cascade set it down on a Goal or stack: it's placed there (and scored if it nests)
          if (periodOver && restingOn && floorZ > 0.05) release();
        }
        const polys = robotPolys(x, y, h);
        for (let i = 0; i < objs.length; i++) {
          const o = objs[i];
          if (!isFloorRoot(o) || Math.abs(o.x - x) > 14 || Math.abs(o.y - y) > 14) continue;
          for (let iter = 0; iter < 2; iter++) {
            let c = subCircles(o);
            const rad = objRadius(o);
            let any = false;
            let knocked = false;
            for (let k = 0; k < c.length; k++) {
              for (const p of polys) {
                const push = circlePoly(p, c[k][0], c[k][1], rad);
                if (push && knockOver(o, push, hitSpeed)) { c = subCircles(o); any = false; knocked = true; break; }
                if (push) { moveObj(o, push[0], push[1], c[k][2]); c = subCircles(o); any = true; }
              }
              if (knocked) break;
            }
            if (!any) break;
          }
          if (o.dirty) resolveStatics(i);
        }
        resolvePairs();
        for (const o of objs) {
          if (o.dirty && o.below < 0) layoutAbove(o.id);
          o.jammed = false;
          if (!isFloorRoot(o) || Math.abs(o.x - x) > 14 || Math.abs(o.y - y) > 14) continue;
          for (const c of subCircles(o)) {
            if (polys.some(p => circlePoly(p, c[0], c[1], objRadius(o) - 0.05))) { o.jammed = true; break; }
          }
        }
        for (const l of loaders) if (l.current < 0 && l.dropAt >= 0 && now >= l.dropAt) { l.dropAt = -1; spawnLoad(l); }
        const dRoller = input.rollerMotorDeg - lastRollerDeg;
        lastRollerDeg = input.rollerMotorDeg;
        const [fx, fy] = compass(h);
        const frontX = x + fx * robotLength / 2, frontY = y + fy * robotLength / 2;
        for (const t of toggles) {
          const nx = t.axis === 'x' ? 0 : (t.x > 0 ? 1 : -1), ny = t.axis === 'x' ? (t.y > 0 ? 1 : -1) : 0;
          const gap = half - (frontX * nx + frontY * ny);
          const along = t.axis === 'x' ? frontX - t.x : frontY - t.y;
          const facing = fx * nx + fy * ny >= Math.cos(rollerMaxOff);
          t.touched = hasRoller && gap <= rollerReach && Math.abs(along) <= toggleLen / 2 + 1 && facing;
          if (t.touched) t.angle += rollerRatio * dRoller;
          else t.angle = Math.sign(t.angle) * Math.round(Math.abs(t.angle) / 120) * 120; // Let go: settles onto its nearest face (rounds like C++ std::round)
          const color = toggleColor(t.quadrant);
          if (!t.touched && color !== t.lastColor) { event('Toggle ' + t.id + ' is set to ' + color); t.lastColor = color; }
        }
        if (!crossedLine && cfg.mode === 'match') {
          const side = cfg.alliance === 'red' ? 1 : -1;
          if (polys.some(p => p.some(q => side * (q[0] + q[1]) / Math.SQRT2 > autoLineHalf))) {
            event('SG7: the robot crossed the Autonomous Line');
            crossedLine = true;
          }
        }
      },

      insertMatchLoad(slot, type, pinColor) {
        if (cfg.mode !== 'skills' && !cfg.driverNow) { event("matchLoad() refused (SG11a): no Match Loads during a match's Autonomous Period"); return false; }
        if (slot < 0 || slot >= skillsLoaders.length) { event('matchLoad() refused (RSC2d): Skills Match Loads only go in the red Loaders'); return false; }
        const l = loaders.find(c => c.id === skillsLoaders[slot]);
        if (!l) return false;
        const pin = type !== 2, cup = type !== 0;
        let color = '';
        if (pin) {
          if (pinColor === 1) color = loadsRed > 0 ? 'red' : '';
          else if (pinColor === 2) color = loadsBlue > 0 ? 'blue' : '';
          else color = loadsBlue > loadsRed ? 'blue' : (loadsRed > 0 ? 'red' : '');
          if (!color) { event('matchLoad() refused (RSC4b): no ' + (pinColor === 1 ? 'red/yellow ' : pinColor === 2 ? 'blue/yellow ' : '') + 'Pins left'); return false; }
        }
        if (cup && loadsCups <= 0) { event('matchLoad() refused (RSC4b): no Cups left'); return false; }
        const stack = [];
        if (cup) { const id = makeObj({ type: 'cup', up: 'opaque' }); stack.push(id); loadsCups--; }
        if (pin) { const id = makeObj({ type: 'pin', bottom: color, top: 'yellow' }); stack.push(id); if (color === 'red') loadsRed--; else loadsBlue--; }
        loadLine.push([Math.round(now / 10) / 100, loadsRed, loadsBlue, loadsCups]);
        l.queue.push(stack);
        layoutTube(l);
        if (l.current < 0 && l.dropAt < 0) l.dropAt = now + dropDelayMs;
        event(`Match Load into ${l.id}: ${cup && pin ? 'Cup + ' + color + '/yellow Pin' : (pin ? color + '/yellow Pin' : 'Cup')} (left: ${loadsRed} red/yellow + ${loadsBlue} blue/yellow Pins, ${loadsCups} Cups)`);
        return true;
      },

      castRay(sx, sy, bx, by, best) {
        const circle = (cx, cy, rad) => {
          const fx = sx - cx, fy = sy - cy, b = fx * bx + fy * by, cc = fx * fx + fy * fy - rad * rad, disc = b * b - cc;
          if (disc < 0) return;
          const t = -b - Math.sqrt(disc);
          if (t > 0 && t < best) best = t;
        };
        for (const g of goals) circle(g.x, g.y, goalR);
        for (const o of objs) {
          if (o.state === HIDDEN || o.state === HELD || o.state === IN_TUBE || o.lying || o.below >= 0 || o.state === IN_GOAL) continue;
          circle(o.x, o.y, objRadius(o));
        }
        return best;
      },

      recordSample(index, t) {
        for (const o of objs) {
          const changed = o.rstate !== o.state || o.rlying !== o.lying || Math.abs(o.rx - o.x) > 0.05 || Math.abs(o.ry - o.y) > 0.05 ||
            Math.abs(o.rz - o.z) > 0.05 || Math.abs(o.ra - o.angle) > 0.01;
          if (!changed) continue;
          frames.push([index, o.id, +fmt2(o.x), +fmt2(o.y), +fmt2(o.z), +fmt2(o.angle * 180 / PI), o.lying ? 1 : 0, o.state]);
          o.rx = o.x; o.ry = o.y; o.rz = o.z; o.ra = o.angle; o.rstate = o.state; o.rlying = o.lying; o.dirty = false;
        }
        // [sample, Toggle, angle, touched]: a Toggle a Robot touches isn't set to any color (SC4b)
        toggles.forEach((tg, i) => {
          if (Math.abs(tg.angle - tg.recordedAngle) < 0.5 && tg.touched === tg.recordedTouched) return;
          toggleFrames.push([index, i, +fmt2(tg.angle), tg.touched ? 1 : 0]);
          tg.recordedAngle = tg.angle; tg.recordedTouched = tg.touched;
        });
        if (index - lastScoreSample >= 25) {
          lastScoreSample = index;
          const s = matchScore(false);
          scoreLine.push([+fmt2(t), s.red, s.blue, s.skills]);
        }
      },

      replay() {
        const s = cfg.driverPeriod ? matchScore(true) : computeScore(cfg.mode === 'skills');
        return {
          mode: cfg.mode, alliance: cfg.alliance, field, mechanisms: mech,
          objects: objLooks,
          frames, toggles: toggleFrames, events, loadsLeft: loadLine, loadsStart, scoreTimeline: scoreLine,
          score: {
            red: s.red, blue: s.blue, skills: s.skills, midfield: s.midfield, perimeter: s.perimeter, crossedLine,
            awpHalves: s.awpHalves, awpGoals: s.awpGoals, awpNeedHalves: points.awp_halves, awpNeedGoals: points.awp_goals, lines: s.lines,
          },
        };
      },
    };
  }

  root.RWGame = { createGame };
})(typeof window !== 'undefined' ? window : globalThis);
