// Route Lab: runs one route on the simulated robot and field, and returns the same replay data
// the native simulator writes (so the same viewer shows both). Used by the page and by Node
// (sim/web/test-parity.js).
(function (root) {
  'use strict';
  const G = () => root.RWGame, E = () => root.RWEngine, R = () => root.RWRuntime, T = () => root.RWTranslate;

  // route: { name, entry, code, shared?, mode, alliance, start: {x, y, heading}, time? }
  // opts: { robot (robot.json), field (override.json), realistic, seed, log(text), onProgress(t) }
  async function runRoute(route, opts) {
    const robotCfg = opts.robot, field = opts.field;
    const logs = [];
    const log = text => { logs.push(text); if (opts.log) opts.log(text); };
    const mode = route.mode === 'skills' ? 'skills' : 'match';
    const game = G().createGame(field, robotCfg.mechanisms, { mode, alliance: route.alliance || 'red' });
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

  root.RWRunner = { runRoute };
})(typeof window !== 'undefined' ? window : globalThis);
