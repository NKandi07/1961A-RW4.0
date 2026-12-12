// Route Lab: the simulator engine, a JavaScript port of sim/sim-engine.cpp and sim/drive-model.h.
// A cooperative scheduler on a simulated clock (robot code is async: every wait() is an await),
// tank-drive physics, mechanism motors, IMU, tracking wheels, 3-wire outputs, and recording.
(function (root) {
  'use strict';
  const PI = Math.PI;

  // ---- Drive model (drive-model.h) ----
  const DEFAULT_DRIVE = {
    kS: 0.4, kV: 0.169, kA: 0.022, max_accel: 300, traction_accel: 350, brake_decel: 450,
    coast_decel: 60, tread_slip: 0.985, turn_scrub: 0.965, lateral_skid: 0.012,
  };
  const DRIVE_VOLTS = 0, DRIVE_BRAKE = 1, DRIVE_COAST = 2;
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  function stepDriveSide(m, side, mode, volts, dt) {
    if (mode === DRIVE_VOLTS) {
      const friction = side.wheel > 0.05 ? m.kS : (side.wheel < -0.05 ? -m.kS : clamp(volts, -m.kS, m.kS));
      const accel = clamp((volts - friction - m.kV * side.wheel) / m.kA, -m.max_accel, m.max_accel);
      side.wheel += accel * dt;
    } else {
      const decel = (mode === DRIVE_BRAKE ? m.brake_decel : m.coast_decel) * dt;
      side.wheel = Math.abs(side.wheel) <= decel ? 0 : side.wheel - (side.wheel > 0 ? decel : -decel);
    }
    const grip = m.traction_accel * dt;
    side.ground += clamp(side.wheel - side.ground, -grip, grip);
  }

  // How much of the forward motion the drive asked for the robot really made this step (1 = all of
  // it; less when a wall or Field Element stops it). The robot keeps pushing as before, but the drive
  // encoders count only real forward travel, like a real drive that stalls against something instead
  // of its wheels spinning in place. Same as sim-engine.cpp's forwardMadeRatio().
  function forwardMadeRatio(dx, dy, heading, wantedFwd) {
    if (Math.abs(wantedFwd) < 1e-9) return 1;
    const madeFwd = dx * Math.sin(heading) + dy * Math.cos(heading);
    if (Math.abs(madeFwd - wantedFwd) < 1e-6) return 1;
    return Math.max(0, Math.min(1, madeFwd / wantedFwd));
  }

  // Seeded random numbers (the native sim uses std::mt19937; same idea, different sequence)
  function makeRng(seed) {
    let a = seed >>> 0 || 1;
    const next = () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    return sigma => {
      if (!(sigma > 0)) return 0;
      const u = Math.max(next(), 1e-12), v = next();
      return sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * PI * v);
    };
  }

  class Interrupted extends Error {}
  class StopRun extends Error {}

  // ==========================================================================
  // ENGINE
  // ==========================================================================
  function createEngine(opts) {
    // opts: { robot: {left_ports, right_ports, track_width_in, inches_per_motor_rev, code_inches_per_motor_rev,
    //         horizontal: {port, offset, diameter} | null, vertical: {...} | null, imu_port, drive (model overrides)},
    //         world: {start_x, start_y, start_heading_deg, realistic, seed, time_limit_s}, game }
    const robot = opts.robot, world = opts.world, game = opts.game || null;
    const gauss = makeRng(world.seed || 1);
    let now = 0;

    // Motors, one state per port
    const motors = new Map();
    const motorAt = port => {
      let m = motors.get(port);
      if (!m) {
        m = { free_rpm: 200, mode: 0, command: 0, velocity_setting: 50, stopping: 0, stop_mode: 0, rpm: 0, raw_deg: 0, zero_deg: 0, drive: false, target_deg: 0, command_max: 50, at_target: true };
        motors.set(port, m);
      }
      return m;
    };
    const digital = new Map();
    const trackers = new Map();
    const imus = new Map();
    let trueX = world.start_x, trueY = world.start_y, trueH = world.start_heading_deg * PI / 180;
    let turnRate = 0;
    const imuAt = port => {
      let s = imus.get(port);
      if (!s) { s = { zero: trueH * 180 / PI, offset: 0, drift: 0, calibrate_until: -1 }; imus.set(port, s); }
      return s;
    };

    // Drive model: a fitted one, or the default for these motors and wheels
    const model = Object.assign({}, DEFAULT_DRIVE, robot.drive || {});
    let modelReady = false;
    function prepareModel() {
      if (modelReady) return;
      modelReady = true;
      for (const p of robot.left_ports.concat(robot.right_ports)) motorAt(p).drive = true;
      if (!robot.drive_from_profile) {
        const freeRpm = robot.left_ports.length ? motorAt(robot.left_ports[0]).free_rpm : 600;
        const freeIps = freeRpm / 60 * robot.inches_per_motor_rev;
        model.kV = (12 - model.kS) / (0.92 * freeIps);
        model.kA = model.kV * 0.13;
      }
      if (!world.realistic) { model.tread_slip = 1; model.turn_scrub = 1; model.lateral_skid = 0; model.traction_accel = 1e9; }
    }
    const imuScaleError = world.realistic ? 0.996 : 1;
    const imuDriftDps = world.realistic ? 0.4 / 60 : 0;
    const sides = [{ wheel: 0, ground: 0 }, { wheel: 0, ground: 0 }];

    function sideCommand(ports) {
      let total = 0, driving = 0, anyCoast = false;
      for (const p of ports) {
        const m = motorAt(p);
        if (m.mode === 1) { total += m.command; driving++; }
        else if (m.mode === 2) {
          const target = m.command / 100 * m.free_rpm / 60 * robot.inches_per_motor_rev;
          total += clamp(model.kS * Math.sign(target) + model.kV * target, -12, 12);
          driving++;
        } else if (m.stop_mode === 0) anyCoast = true;
      }
      if (driving > 0) return [DRIVE_VOLTS, total / driving];
      return [anyCoast ? DRIVE_COAST : DRIVE_BRAKE, 0];
    }

    // ---- Recording ----
    const samples = [], lines = [];
    let lineSource = null;  // Which route line ran last (for highlighting it during playback)
    let recording = false, recordStart = 0, nextRecord = 0, finished = null;
    let frameTurn = world.start_heading_deg, frameX = world.start_x, frameY = world.start_y, framePending = false;
    const belief = { x: () => 0, y: () => 0, heading: () => 0, moving: () => false };
    function resolveFrame(rx, ry, rh) {
      const th = trueH * 180 / PI;
      if (Math.hypot(rx - trueX, ry - trueY) < 6 && Math.abs(remainder(rh - th, 360)) < 10) { frameTurn = 0; frameX = 0; frameY = 0; }
      else {
        frameTurn = th - rh;
        const t = frameTurn * PI / 180;
        frameX = trueX - (rx * Math.cos(t) + ry * Math.sin(t));
        frameY = trueY - (-rx * Math.sin(t) + ry * Math.cos(t));
      }
      framePending = false;
    }
    function remainder(a, b) { return a - b * Math.round(a / b); }
    function sideVolts(ports) {
      let total = 0;
      for (const p of ports) { const m = motorAt(p); total += m.mode === 1 ? m.command : (m.mode === 2 ? m.command * 0.12 : 0); }
      return ports.length ? total / ports.length : 0;
    }
    const r2 = v => Math.round(v * 100) / 100;
    function recordSample() {
      const rx = belief.x(), ry = belief.y(), rh = belief.heading();
      if (framePending) resolveFrame(rx, ry, rh);
      const t = frameTurn * PI / 180;
      const bx = frameX + rx * Math.cos(t) + ry * Math.sin(t), by = frameY - rx * Math.sin(t) + ry * Math.cos(t);
      samples.push([r2((now - recordStart) / 1000), r2(trueX), r2(trueY), r2(trueH * 180 / PI), r2(bx), r2(by), r2(rh + frameTurn),
        belief.moving() ? 1 : 0, 0, 0, 0, r2(sideVolts(robot.left_ports)), r2(sideVolts(robot.right_ports)),
        game ? r2(game.liftHeight()) : 0, game && game.clawClosed() ? 1 : 0, r2(rx), r2(ry), r2(rh),
        // [18] Toggle roller motor degrees since the start (spins the 3D flaps)
        game && game.ports.roller >= 0 ? r2(motorAt(game.ports.roller).raw_deg - rollerStart) : 0]);
      lines.push(lineSource ? lineSource() : 0);
      if (game) game.recordSample(samples.length - 1, (now - recordStart) / 1000);
    }

    // ---- Physics, 1 msec at a time ----
    let liftStart = 0, rollerStart = 0;
    // Driving practice: the cascade stalls at its bottom and top like the real one (encoders stop counting)
    let liftStops = null;
    function applyLiftStops() {
      const m = motorAt(liftStops.port), rel = m.raw_deg - liftStart;
      const c = Math.max(0, Math.min(liftStops.max, rel));
      if (c === rel) return;
      for (const p of liftStops.ports) { const q = motorAt(p); q.raw_deg += c - rel; q.rpm = 0; }
    }
    function physicsStep(dt) {
      for (const m of motors.values()) {
        if (m.drive) continue;
        if (m.mode === 3) {
          const error = m.target_deg - (m.raw_deg - m.zero_deg);
          if (Math.abs(error) < 2) { m.mode = 0; m.stop_mode = 2; m.at_target = true; }
          else m.command = Math.sign(error) * Math.min(m.command_max, Math.abs(error) * 0.5 + 5);
        }
        const target = m.mode === 1 ? m.command / 12 * m.free_rpm : ((m.mode === 2 || m.mode === 3) ? m.command / 100 * m.free_rpm : 0);
        const tau = (m.mode === 0 && m.stop_mode === 0) ? 0.4 : 0.05;
        m.rpm += (target - m.rpm) * (1 - Math.exp(-dt / tau));
        m.raw_deg += m.rpm * 6 * dt;
      }
      if (liftStops) applyLiftStops();
      for (let s = 0; s < 2; s++) {
        const [mode, volts] = sideCommand(s === 0 ? robot.left_ports : robot.right_ports);
        stepDriveSide(model, sides[s], mode, volts, dt);
      }
      let v = (sides[0].ground + sides[1].ground) / 2 * model.tread_slip;
      let w = (sides[0].ground - sides[1].ground) / robot.track_width_in * model.turn_scrub;
      const lateral = -model.lateral_skid * v * w;
      if (world.realistic) { v *= 1 + gauss(0.01); w *= 1 + gauss(0.01); }
      const avg = trueH + w * dt / 2;
      let dx = (v * Math.sin(avg) + lateral * Math.cos(avg)) * dt;
      let dy = (v * Math.cos(avg) - lateral * Math.sin(avg)) * dt;
      const dHeading = w * dt;
      let nx = trueX + dx, ny = trueY + dy;
      if (game) [nx, ny] = game.resolveRobot(nx, ny, trueH + dHeading);
      else { const lim = world.field_half - robot.size / 2; nx = clamp(nx, -lim, lim); ny = clamp(ny, -lim, lim); }
      const wantedFwd = v * dt;
      dx = nx - trueX; dy = ny - trueY;
      trueX = nx; trueY = ny; trueH += dHeading; turnRate = w;
      const made = forwardMadeRatio(dx, dy, avg, wantedFwd);
      // Pushing into a wall at an angle: pivot on the touching corner to square up (game.wallAlign)
      if (game && made < 1) {
        const turnUp = game.wallAlign(trueX, trueY, trueH, Math.abs(wantedFwd) * (1 - made) / dt, dt);
        if (turnUp !== 0) { trueH += turnUp; [trueX, trueY] = game.resolveRobot(trueX, trueY, trueH); }
      }
      if (game) {
        const p = game.ports;
        game.step(now, trueX, trueY, trueH, {
          liftMotorDeg: p.lift >= 0 ? motorAt(p.lift).raw_deg - liftStart : 0,
          rollerMotorDeg: p.roller >= 0 ? motorAt(p.roller).raw_deg - rollerStart : 0,
          clawOpen: p.claw >= 0 ? (digital.get(p.claw) || false) === p.clawOpenWhen : false,
        });
      }
      // Drive encoders measure the wheels; against an obstacle, only the forward travel really made
      const mid = (sides[0].wheel + sides[1].wheel) / 2, half = (sides[0].wheel - sides[1].wheel) / 2;
      for (let s = 0; s < 2; s++) {
        const enc = made === 1 ? sides[s].wheel : mid * made + (s === 0 ? half : -half);
        for (const p of (s === 0 ? robot.left_ports : robot.right_ports)) {
          const m = motorAt(p);
          m.rpm = enc / robot.inches_per_motor_rev * 60;
          m.raw_deg += m.rpm * 6 * dt;
        }
      }
      // Tracking wheels measure the robot's real motion
      const fwd = dx * Math.sin(avg) + dy * Math.cos(avg);
      const side = dx * Math.cos(avg) - dy * Math.sin(avg);
      if (robot.vertical) {
        const t = trackerAt(robot.vertical.port), travel = fwd - robot.vertical.offset * dHeading;
        t.deg += travel / (PI * robot.vertical.diameter) * 360;
      }
      if (robot.horizontal) {
        const t = trackerAt(robot.horizontal.port), travel = side - robot.horizontal.offset * dHeading;
        t.deg += travel / (PI * robot.horizontal.diameter) * 360;
      }
      for (const s of imus.values()) s.drift += imuDriftDps * dt;
    }
    const trackerAt = port => { let t = trackers.get(port); if (!t) { t = { deg: 0 }; trackers.set(port, t); } return t; };

    function advanceTo(target) {
      while (now < target - 1e-9) {
        const step = Math.min(1, target - now);
        physicsStep(step / 1000);
        now += step;
        if (recording && now >= nextRecord) { recordSample(); nextRecord += 10; }
        if (recording && now - recordStart >= world.time_limit_s * 1000) { finished = 'time limit'; return; }
      }
    }

    // ==========================================================================
    // SCHEDULER: each robot thread is an async function; wait() is the only place it gives up control
    // ==========================================================================
    const queue = [];
    let seq = 0, current = null, nextThreadId = 1, loopCount = 0;
    const threads = [];
    function sleep(ms) {
      const me = current;
      if (!me) return Promise.resolve();
      loopCount = 0;
      return new Promise((resolve, reject) => {
        queue.push({ wake: now + Math.max(ms, 0), seq: seq++, thread: me, resolve, reject });
        me.yielded = true;
      });
    }
    function spawn(body, name) {
      const t = { id: nextThreadId++, name: name || 'thread', done: false, interrupted: false, yielded: false, error: null };
      threads.push(t);
      queue.push({
        wake: now, seq: seq++, thread: t, reject: () => { t.done = true; },
        resolve: () => {
          Promise.resolve().then(() => body()).then(() => { t.done = true; }, err => {
            t.done = true;
            if (!(err instanceof Interrupted)) t.error = err;
          });
        },
      });
      return t;
    }
    function interrupt(t) {
      if (!t || t.done) return;
      t.interrupted = true;
      for (let i = 0; i < queue.length; i++) {
        if (queue[i].thread === t) { queue[i].wake = now; queue[i].seq = seq++; queue[i].interrupt = true; }
      }
    }
    // Code that loops without wait() would freeze a real robot's other tasks (and this page)
    function guard() {
      if (++loopCount > 2e6) throw new Error('A loop ran 2,000,000 times without wait(). On the robot this freezes every other task: add wait(10, msec) inside the loop.');
    }

    // pace (driving practice): returns real milliseconds since the run started; the robot's time is
    // held back so it never runs ahead of the real clock
    async function run(onProgress, shouldStop, pace) {
      let spins = 0, lastYield = Date.now();
      while (!finished) {
        if (shouldStop && shouldStop()) { finished = 'stopped by you'; break; }
        let best = -1;
        for (let i = 0; i < queue.length; i++) {
          const e = queue[i];
          if (e.thread.done) continue;
          if (best < 0 || e.wake < queue[best].wake || (e.wake === queue[best].wake && e.seq < queue[best].seq)) best = i;
        }
        if (best < 0) { finished = 'every thread ended'; break; }
        const e = queue[best];
        if (pace && recording) {
          while (e.wake - recordStart > pace()) {
            if (shouldStop && shouldStop()) break;
            await new Promise(r => setTimeout(r, Math.max(1, Math.min(30, e.wake - recordStart - pace()))));
            lastYield = Date.now();
          }
          if (shouldStop && shouldStop()) { finished = 'stopped by you'; break; }
        }
        if (e.wake > now) advanceTo(e.wake);
        if (finished) break;
        queue.splice(best, 1);
        for (let i = queue.length - 1; i >= 0; i--) if (queue[i].thread.done) queue.splice(i, 1);
        current = e.thread;
        current.yielded = false;
        if (e.interrupt) e.reject(new Interrupted()); else e.resolve();
        let hops = 0;
        while (!current.yielded && !current.done) {
          await null;
          if (++hops > 200000) throw new Error(`"${current.name}" stopped without calling wait() or finishing. It may be waiting on something the simulator doesn't run.`);
        }
        if (current.error) {
          const err = current.error;
          current.error = null;
          if (err instanceof StopRun) { finished = finished || err.message; break; }
          throw err;
        }
        current = null;
        // Let the page breathe on long runs
        if (++spins % 400 === 0 && Date.now() - lastYield > 30) {
          lastYield = Date.now();
          if (onProgress) onProgress(recording ? (now - recordStart) / 1000 : 0);
          await new Promise(r => setTimeout(r, 0));
        }
      }
      if (recording) recordSample();
      return finished;
    }

    // ==========================================================================
    // DEVICE HOOKS (what sim/sim-hooks.h offers the stand-in VEX API)
    // ==========================================================================
    const hooks = {
      now: () => now,
      sleep, spawn, interrupt, guard,
      currentThread: () => current,
      threadRunning: t => !!t && !t.done,
      motorRegister(port, freeRpm) { if (freeRpm > 0) motorAt(port).free_rpm = freeRpm; },
      motorVoltage(port, volts) { const m = motorAt(port); m.mode = 1; m.command = clamp(volts, -12, 12); },
      motorPercent(port, pct) { const m = motorAt(port); m.mode = 2; m.command = clamp(pct, -100, 100); },
      motorSpinTo(port, target, maxPct) { const m = motorAt(port); m.mode = 3; m.target_deg = target; m.command_max = clamp(Math.abs(maxPct), 1, 100); m.command = 0; m.stop_mode = 2; m.at_target = false; },
      motorAtTarget(port) { const m = motorAt(port); return m.mode !== 3 || m.at_target; },
      motorStop(port, brake) { const m = motorAt(port); m.mode = 0; m.command = 0; m.stop_mode = brake < 0 ? m.stopping : brake; },
      motorSetStopping(port, brake) { motorAt(port).stopping = brake; },
      motorSetVelocity(port, pct) { motorAt(port).velocity_setting = pct; },
      motorVelocitySetting: port => motorAt(port).velocity_setting,
      motorPositionDeg: port => { const m = motorAt(port); return m.raw_deg - m.zero_deg; },
      motorSetPositionDeg(port, deg) { const m = motorAt(port); m.zero_deg = m.raw_deg - deg; },
      motorRpm: port => motorAt(port).rpm,
      motorFreeRpm: port => motorAt(port).free_rpm,
      imuRotationDeg(port) {
        const s = imuAt(port);
        if (s.calibrate_until > now) return 0;
        return (trueH * 180 / PI - s.zero) * imuScaleError + s.drift + s.offset;
      },
      imuSetRotationDeg(port, deg) { const s = imuAt(port); s.offset += deg - hooks.imuRotationDeg(port); framePending = true; },
      imuCalibrate(port) { const s = imuAt(port); s.zero = trueH * 180 / PI; s.offset = 0; s.drift = 0; s.calibrate_until = now + 1000; },
      imuCalibrating: port => imuAt(port).calibrate_until > now,
      imuRateDps: () => turnRate * 180 / PI,
      trackerDeg: port => trackerAt(port).deg,
      trackerSetDeg(port, deg) { trackerAt(port).deg = deg; },
      digitalSet(port, value) { digital.set(port, !!value); },
      digitalGet: port => digital.get(port) || false,
      matchLoad: (slot, type, color) => (game ? game.insertMatchLoad(slot, type, color) : false),
      matchLoadsLeft: kind => (game ? game.matchLoadsLeft(kind) : 0),
    };

    return {
      hooks, run, spawn, sleep, belief,
      setLiftStops(stops) { liftStops = stops; },
      prepare() {
        prepareModel();
        if (game) {
          const p = game.ports;
          if (p.lift >= 0) liftStart = motorAt(p.lift).raw_deg;
          if (p.roller >= 0) rollerStart = motorAt(p.roller).raw_deg;
          game.start(trueX, trueY, trueH);
        }
      },
      setLineSource(fn) { lineSource = fn; },
      startRecording() { recordStart = now; nextRecord = now; recording = true; recordSample(); nextRecord += 10; },
      stop(reason) { throw new StopRun(reason); },
      // After the routine: every motor stops and the cascade falls, recorded so the replay shows it.
      // Runs until the cascade is down and things settle (at most 1.5 s). Same as sim-engine.cpp's endPeriod().
      // tick(ms): optional, for driving practice: awaited every 10 msec so the fall plays in real time
      endPeriod(tick) {
        if (!game || !recording) return;
        for (const m of motors.values()) { m.mode = 0; m.stop_mode = 0; m.command = 0; }
        liftStops = null;  // The cascade falls freely
        game.endPeriod();
        if (game.liftHeight() <= 0.001) return;  // Already down: nothing falls, no extra time
        let settled = 0;
        const step = () => {
          physicsStep(0.001);
          now += 1;
          if (now >= nextRecord) { recordSample(); nextRecord += 10; }
          settled = game.liftHeight() <= 0.001 ? settled + 1 : 0;
          return settled >= 50;
        };
        if (tick) {
          return (async () => {
            for (let ms = 0; ms < 1500; ms++) { if (step()) break; if (ms % 10 === 9) await tick(ms + 1); }
            recordSample();
          })();
        }
        for (let ms = 0; ms < 1500; ms++) if (step()) break;
        recordSample();
      },
      truePose: () => ({ x: trueX, y: trueY, h: trueH * 180 / PI }),
      // Ending a period's code: every thread started from here on (threadMark) is stopped, and the motors
      threadMark: () => nextThreadId,
      interruptSince(mark) { for (const t of threads) if (t.id >= mark && t !== current && !t.done) interrupt(t); },
      stopMotors() { for (const m of motors.values()) { m.mode = 0; m.command = 0; m.stop_mode = 0; } },
      result(name) {
        let maxError = 0, maxErrorT = 0;
        for (const s of samples) { const e = Math.hypot(s[4] - s[1], s[5] - s[2]); if (e > maxError) { maxError = e; maxErrorT = s[0]; } }
        const last = samples[samples.length - 1] || [0, 0, 0, 0, 0, 0, 0];
        return {
          name, reason: finished, limit: world.time_limit_s, half: world.field_half, size: robot.size, override: true, realistic: world.realistic,
          start: [world.start_x, world.start_y, world.start_heading_deg],
          maxError: r2(maxError), maxErrorT, endError: r2(Math.hypot(last[4] - last[1], last[5] - last[2])),
          endHeadingError: r2(remainder(last[6] - last[3], 360)), samples, lines, game: game ? game.replay() : null,
        };
      },
    };
  }

  root.RWEngine = { createEngine, Interrupted, StopRun };
})(typeof window !== 'undefined' ? window : globalThis);
