// Route Lab: runs one route on the simulated robot and field, and returns the same replay data
// the native simulator writes (so the same viewer shows both). Used by the page and by Node
// (sim/web/test-parity.js).
(function (root) {
  'use strict';
  const G = () => root.RWGame, E = () => root.RWEngine, R = () => root.RWRuntime, T = () => root.RWTranslate;

  // route: { name, entry, code, shared?, mode, alliance, start: {x, y, heading}, time? }
  // opts: { robot (robot.json), field (override.json), realistic, seed, log(text), onProgress(t) }
  // Builds the game, engine and robot runtime for a run (a route, or driving practice)
  function setup(route, opts) {
    const robotCfg = opts.robot, field = opts.field;
    const logs = [];
    const log = text => { logs.push(text); if (opts.log) opts.log(text); };
    const mode = route.mode === 'skills' ? 'skills' : 'match';
    const game = G().createGame(field, robotCfg.mechanisms, { mode, alliance: route.alliance || 'red', driverPeriod: !!route.driverPeriod, withAuton: !!route.withAuton });
    const S = robotCfg.settings, dev = robotCfg.devices;
    const portsOf = name => dev[name].members.map(m => dev[m].port);
    const tracker = (on, name, offset, diameter) => (on && dev[name] ? { port: dev[name].port, offset: S[offset], diameter: S[diameter] } : null);
    const start = route.start || { x: -35, y: -60, heading: 0 };
    const engine = E().createEngine({
      robot: {
        left_ports: portsOf(robotCfg.drive.left), right_ports: portsOf(robotCfg.drive.right),
        track_width_in: S.distance_between_wheels,
        inches_per_motor_rev: game.driveInchesPerRev || S.wheel_distance_in * (game.driveTravelScale || 1),
        horizontal: tracker(S.using_horizontal_tracker, robotCfg.drive.horizontal_tracker, 'horizontal_tracker_dist_from_center', 'horizontal_tracker_diameter'),
        vertical: tracker(S.using_vertical_tracker, robotCfg.drive.vertical_tracker, 'vertical_tracker_dist_from_center', 'vertical_tracker_diameter'),
        size: Math.max(game.robotLength, game.robotWidth),
        drive: robotCfg.drive_profile || null, drive_from_profile: !!robotCfg.drive_profile,
      },
      world: {
        start_x: +start.x, start_y: +start.y, start_heading_deg: +start.heading, realistic: opts.realistic !== false,
        seed: opts.seed || 1, time_limit_s: route.time || (mode === 'skills' ? 60 : 15), field_half: game.half,
      },
      game,
    });
    // Mechanism speeds (robot-mechanisms.json motor_rpm), on every motor in the mechanism's group
    const mech = robotCfg.mechanisms || {}, devices = JSON.parse(JSON.stringify(robotCfg.devices));
    for (const [port, rpm] of [[game.ports.lift, mech.lift && mech.lift.motor_rpm], [game.ports.roller, mech.toggle_roller && mech.toggle_roller.motor_rpm]]) {
      if (!(rpm > 0) || port < 0) continue;
      for (const d of Object.values(devices)) {
        if (d.type === 'motor' && d.port === port) d.rpm = rpm;
        if (d.type === 'motor_group' && d.members.some(m => devices[m] && devices[m].port === port)) { d.rpm = rpm; for (const m of d.members) if (devices[m]) devices[m].rpm = rpm; }
      }
    }
    const runtime = R().createRuntime(engine, Object.assign({}, robotCfg, { devices }), log);
    engine.belief.x = () => runtime.st.x_pos;
    engine.belief.y = () => runtime.st.y_pos;
    engine.belief.heading = runtime.getInertialHeading;
    engine.belief.moving = () => runtime.st.motion_running || runtime.st.async_running;
    engine.prepare();
    return { engine, runtime, game, robotCfg, logs };
  }

  // Compiles a route's code for this run; returns its start function
  function compileEntry(route, engine, runtime) {
    const source = (route.shared ? route.shared + '\n' : '') + route.code;
    const sharedLines = route.shared ? route.shared.split('\n').length : 0;
    let compiled;
    try {
      compiled = T().compile(source, runtime.rt);
    } catch (e) {
      e.lineOffset = sharedLines;
      throw e;
    }
    // Route line that ran last, counted in the route's own code (not Shared code)
    let lastLine = 0;
    runtime.rt.__ln = n => { lastLine = n; };
    engine.setLineSource(() => (lastLine > sharedLines ? lastLine - sharedLines : 0));
    const entry = compiled.functions[route.entry];
    if (typeof entry !== 'function') {
      const found = compiled.names.length ? compiled.names.join(', ') : 'none';
      throw new Error(`No function named ${route.entry}() in this route (found: ${found}). Set the route's start function.`);
    }
    return entry;
  }

  async function runRoute(route, opts) {
    const { engine, runtime, logs } = setup(route, opts);
    const entry = compileEntry(route, engine, runtime);
    engine.spawn(async () => {
      await runtime.preAuton();
      engine.startRecording();
      await entry();
      await runtime.rt.wait(1000, runtime.rt.msec);
      engine.stop('auton finished');
    }, 'autonomous');
    const reason = await engine.run(opts.onProgress, opts.shouldStop);
    if (reason !== 'stopped by you') engine.endPeriod();
    const result = engine.result(route.name);
    result.logs = logs;
    return result;
  }


  // Driver code from custom/src/user.cpp (globals and runDriver()), made ready for the translator: a
  // function's static locals become globals (so they keep their value), char buffers become strings and
  // snprintf(buf, sizeof(buf), ...) becomes buf = sprintf(...)
  function prepareDriverCode(cpp) {
    let src = cpp.replace(/\r\n?/g, '\n').replace(/^\s*#include[^\n]*\n/gm, '');
    // A whole user.cpp: only the globals and runDriver() are wanted
    for (const name of ['runAutonomous', 'runPreAutonomous']) {
      const m = new RegExp('^void\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{', 'm').exec(src);
      if (!m) continue;
      let depth = 0, k = src.indexOf('{', m.index);
      for (; k < src.length; k++) { if (src[k] === '{') depth++; else if (src[k] === '}' && --depth === 0) break; }
      src = src.slice(0, m.index) + src.slice(k + 1);
    }
    const hoisted = [];
    src = src.replace(/^([ \t]+)static\s+((?:const\s+)?\w+\s+\w+\s*=\s*[^;]+;)/gm, (m, ind, decl) => { hoisted.push(decl); return ind + '// (static, above)'; });
    src = src.replace(/\bchar\s+(\w+)\s*\[[^\]]*\]((?:\s*,\s*\w+\s*\[[^\]]*\])*)\s*;/g, (m, first, rest) => {
      const names = [first].concat((rest.match(/\w+(?=\s*\[)/g) || []));
      return 'std::string ' + names.map(n => n + ' = ""').join(', ') + ';';
    });
    src = src.replace(/\bsnprintf\s*\(\s*(\w+)\s*,\s*sizeof\s*\(?\s*\w+\s*\)?\s*,/g, '$1 = sprintf(');
    return hoisted.join('\n') + (hoisted.length ? '\n' : '') + src;
  }

  // Driving practice: the robot runs in real time from the driver's controls.
  // opts: { robot, field, realistic, seed, mode ('match' 1:45 or 'skills' 1:00), alliance, start,
  //   auton (match only: a route that runs the 0:15 Autonomous Period first, from its own start),
  //   countdownMs (a countdown before the clock starts), input() -> current controls, isPaused(),
  //   onStart(live, game, { countdownLeft() ms }), onPhase('auton' | 'driver'),
  //   onLoad(type), shouldStop(), log(text) }
  // input(): { left, right (-1..1 drive), liftUp, liftDown, rollerFwd, rollerRev, clawClosed (booleans),
  //   paused (holds the clock), loadType ('pin_cup', 'pin' or 'cup': the next Match Load) }
  // Match Loads go in on their own, like a human player: when the robot is near one of its empty Loaders
  async function driveRun(opts) {
    const mode = opts.mode === 'skills' ? 'skills' : 'match';
    const auton = mode === 'match' && opts.auton ? opts.auton : null;
    const AUTON_MS = 15000;  // Head-to-Head: 0:15 Autonomous, then 1:45 Driver Controlled
    const route = auton
      ? { name: `Match practice (${auton.name} + driver control)`, mode, alliance: auton.alliance || 'red', start: auton.start, time: 15 + 105, driverPeriod: true, withAuton: true }
      : { name: mode === 'skills' ? 'Driver Skills practice' : 'Driver control practice', mode, alliance: opts.alliance || 'red', start: opts.start, time: mode === 'skills' ? 60 : 105, driverPeriod: true };
    const { engine, runtime, game, robotCfg } = setup(route, opts);
    const entry = auton ? compileEntry(Object.assign({}, auton), engine, runtime) : null;
    // The driver's own runDriver() (opts.driverCode), reading opts.pad() as controller_1
    let runDriverFn = null;
    if (opts.driverCode) {
      const compiled = T().compile(prepareDriverCode(opts.driverCode), runtime.rt);
      runDriverFn = compiled.functions.runDriver;
      if (typeof runDriverFn !== 'function') throw new Error('No runDriver() in the driver code');
      let padAt = -1, padNow = null;
      runtime.setController(() => { const t = engine.hooks.now(); if (t !== padAt) { padAt = t; padNow = opts.pad(); } return padNow; });
      // The cascade's hard stops: every motor geared with the lift motor stops at the bottom and the top
      const lp = game.ports.lift, lm = (robotCfg.mechanisms || {}).lift;
      if (lp >= 0 && lm) {
        const devs = robotCfg.devices, ports = new Set([lp]);
        for (const d of Object.values(devs)) if (d.type === 'motor_group' && d.members.some(n => devs[n] && devs[n].port === lp)) for (const n of d.members) if (devs[n]) ports.add(devs[n].port);
        engine.setLiftStops({ port: lp, ports: [...ports], max: game.liftMax() / (lm.inches_per_deg || 0.0082) });
      }
    }
    const rt = runtime.rt, mech = robotCfg.mechanisms || {};
    const lift = mech.lift && rt[mech.lift.name], claw = mech.claw && rt[mech.claw.name], roller = mech.toggle_roller && rt[mech.toggle_roller.name];
    const openWhen = !mech.claw || mech.claw.open_when !== false;
    const clock = () => (typeof performance !== 'undefined' ? performance : Date).now();
    // One Match Load each time the robot enters a Loader's Load Zone: LOAD_DELAY ms after it gets there (if
    // the Loader is empty), then none until the robot has left the zone and comes back
    const LOAD_DELAY = 100;
    const log2 = t => { if (opts.log) opts.log(t); };
    // cdEnd: where the current countdown ends, on the pace() clock (0: the one before the start)
    let t0 = 0, pausedTotal = 0, pausedAt = 0, cdEnd = 0;
    engine.spawn(async () => {
      await runtime.preAuton();
      engine.startRecording();
      // A countdown first (opts.countdownMs): the clock starts at 0 only after it, so the robot waits
      t0 = clock() + Math.max(0, opts.countdownMs || 0);
      if (opts.onStart) opts.onStart(engine.result(route.name), game, { countdownLeft: () => Math.max(0, cdEnd - pace()), controllerScreen: runtime.controllerScreen });
      if (entry) {
        // Autonomous Period: the route runs on its own; the driver's controls do nothing yet
        if (opts.onPhase) opts.onPhase('auton');
        const mark = engine.threadMark(), begin = engine.hooks.now();
        const autoThread = engine.spawn(async () => { await entry(); }, 'autonomous');
        while (engine.hooks.now() - begin < AUTON_MS) await rt.wait(10, rt.msec);
        // 0:15: the route's code (and anything it started) stops, then driver control
        engine.interruptSince(mark);
        const st = runtime.st;
        st.motion_running = false; st.async_running = false; st.is_turning = false; st.motion_cancel_requested = false;
        engine.stopMotors();
        engine.setLineSource(() => 0);
        if (autoThread.error) log2('Autonomous route error: ' + (autoThread.error.message || autoThread.error));
        game.startDriverPeriod();
        // A countdown again before driver control: the robot's clock waits for it
        const between = Math.max(0, opts.countdownMs || 0), elapsed = engine.hooks.now() - begin;
        t0 += pace() - elapsed + between;
        cdEnd = elapsed;
      }
      if (opts.onPhase) opts.onPhase('driver');
      let clawClosed = null;
      const emptySince = {}, armed = {};
      // Match Loads: one per visit to a Loader's Load Zone, like a human player
      const humanPlayer = c => {
        game.loaderSlots().forEach((ld, slot) => {
          if (!ld.robotIn) { armed[ld.id] = true; delete emptySince[ld.id]; return; }  // Left: the next visit gets one
          if (armed[ld.id] === false) return;  // Already had this visit's load
          if (!ld.empty) { armed[ld.id] = false; return; }  // One is already there: that's this visit's
          const t = engine.hooks.now();
          if (emptySince[ld.id] === undefined) { emptySince[ld.id] = t; return; }
          if (t - emptySince[ld.id] < LOAD_DELAY) return;
          // What's asked for, cut down to what's left
          const left = game.loadsLeft();
          const pin = c.loadType !== 'cup' && left.red + left.blue > 0, cup = c.loadType !== 'pin' && left.cups > 0;
          const type = pin && cup ? rt.LOAD_PIN_CUP : pin ? rt.LOAD_PIN : cup ? rt.LOAD_CUP : -1;
          if (type >= 0 && rt.matchLoad(type, slot) && opts.onLoad) opts.onLoad(type);
          armed[ld.id] = false; delete emptySince[ld.id];
        });
      };
      if (runDriverFn) {
        // The driver's code runs the robot; Match Loads come from another thread
        engine.spawn(async () => { for (;;) { humanPlayer(opts.input()); await rt.wait(10, rt.msec); } }, 'human player');
        await runDriverFn();
        return;
      }
      for (;;) {
        const c = opts.input();
        // Drive: volts per side
        const l = Math.max(-1, Math.min(1, c.left || 0)), r = Math.max(-1, Math.min(1, c.right || 0));
        if (Math.abs(l) < 0.02 && Math.abs(r) < 0.02) rt.stopChassis(rt.brake); else rt.driveChassis(l * 12, r * 12);
        // Cascade, within its travel
        if (lift) {
          const h = game.liftHeight();
          if (c.liftUp && h < game.liftMax() - 0.1) lift.spin(rt.fwd, 100, rt.pct);
          else if (c.liftDown && lift.position(rt.deg) > 5) lift.spin(rt.reverse, 100, rt.pct);
          else lift.stop(rt.hold);
        }
        // Claw: the state the driver wants (closed = intake / grab, open = release)
        if (claw && c.clawClosed !== undefined && c.clawClosed !== clawClosed) { clawClosed = c.clawClosed; claw.set(clawClosed ? !openWhen : openWhen); }
        // Toggle flaps
        if (roller) { if (c.rollerRev) roller.spin(rt.reverse, 100, rt.pct); else if (c.rollerFwd) roller.spin(rt.fwd, 100, rt.pct); else roller.stop(rt.hold); }
        humanPlayer(c);
        await rt.wait(10, rt.msec);
      }
    }, 'driver');
    // The robot's clock follows the real one, and stops while paused
    const pace = () => {
      if (!t0) return 0;
      const paused = opts.isPaused ? opts.isPaused() : false, n = clock();
      if (paused && !pausedAt) pausedAt = n;
      if (!paused && pausedAt) { pausedTotal += n - pausedAt; pausedAt = 0; }
      return (pausedAt || n) - t0 - pausedTotal;
    };
    const reason = await engine.run(null, opts.shouldStop, pace);
    if (reason !== 'stopped by you') {
      // Time's up: the motors stop and the cascade falls with whatever it holds, in real time
      if (opts.onPhase) opts.onPhase('end');
      const fallStart = clock();
      const realWait = ms => new Promise(res => setTimeout(res, ms));
      await engine.endPeriod(async simMs => { const ahead = simMs - (clock() - fallStart); if (ahead > 0) await realWait(ahead); });
    }
    return engine.result(route.name);
  }

  root.RWRunner = { runRoute, driveRun, prepareDriverCode };
})(typeof window !== 'undefined' ? window : globalThis);
