// Route Lab: RW-Template's motion code and the VEX devices it drives, ported to JavaScript.
// The motion functions are line-for-line ports of src/motor-control.cpp, src/pid.cpp and
// src/utils.cpp. Anything that waits is async, so robot code awaits it (the translator adds that).
(function (root) {
  'use strict';
  const PI = Math.PI;

  // VEX enums. Units and directions are distinct objects, so rev (revolutions) and reverse don't clash
  const U = {
    msec: { t: 'time', k: 1 }, sec: { t: 'time', k: 1000 },
    deg: { t: 'rot', k: 1 }, rev: { t: 'rot', k: 360 }, raw: { t: 'rot', k: 1 },
    pct: { t: 'pct' }, volt: { t: 'volt' }, mV: { t: 'mv' }, rpm: { t: 'rpm' }, dps: { t: 'dps' },
    fwd: { t: 'dir', d: 1 }, reverse: { t: 'dir', d: -1 },
    coast: { t: 'brake', b: 0 }, brake: { t: 'brake', b: 1 }, hold: { t: 'brake', b: 2 },
    amp: { t: 'other' }, celsius: { t: 'other' }, fahrenheit: { t: 'other' }, watt: { t: 'other' }, Nm: { t: 'other' }, InLb: { t: 'other' },
    clockwise: { t: 'turn', d: 1 }, counterclockwise: { t: 'turn', d: -1 }, shortest: { t: 'turn', d: 0 },
  };
  U.seconds = U.sec; U.degrees = U.deg; U.turns = U.rev; U.percent = U.pct; U.forward = U.fwd;
  U.velocityUnits = { pct: U.pct, rpm: U.rpm, dps: U.dps }; U.voltageUnits = { volt: U.volt, mV: U.mV };
  const toDeg = (v, units) => v * ((units && units.t === 'rot') ? units.k : 1);
  const fromDeg = (v, units) => v / ((units && units.t === 'rot') ? units.k : 1);

  function createRuntime(engine, cfg, log) {
    const hw = engine.hooks;
    const S = Object.assign({}, cfg.settings);  // robot-config.cpp numbers and bools

    // ========================================================================
    // DEVICES (the stand-in VEX API, like sim/vex/v5_vcs.h)
    // ========================================================================
    class Motor {
      constructor(port, rpm) { this.port = port; hw.motorRegister(port, rpm || 0); }
      index() { return this.port; }
      spin(dir, value, units) {
        const d = dir && dir.t === 'dir' ? dir.d : 1;
        if (value === undefined) { hw.motorPercent(this.port, d * hw.motorVelocitySetting(this.port)); return; }
        if (units && (units.t === 'volt' || units.t === 'mv')) { hw.motorVoltage(this.port, d * (units.t === 'mv' ? value / 1000 : value)); return; }
        let pct = value;
        if (units && units.t === 'rpm') pct = value / hw.motorFreeRpm(this.port) * 100;
        if (units && units.t === 'dps') pct = value / 6 / hw.motorFreeRpm(this.port) * 100;
        hw.motorPercent(this.port, d * pct);
      }
      stop(mode) { hw.motorStop(this.port, mode && mode.t === 'brake' ? mode.b : -1); }
      setStopping(mode) { hw.motorSetStopping(this.port, mode.b); }
      setBrake(mode) { this.setStopping(mode); }
      setVelocity(v, units) { hw.motorSetVelocity(this.port, units && units.t === 'rpm' ? v / hw.motorFreeRpm(this.port) * 100 : v); }
      setPosition(v, units) { hw.motorSetPositionDeg(this.port, toDeg(v, units)); }
      resetPosition() { hw.motorSetPositionDeg(this.port, 0); }
      resetRotation() { this.resetPosition(); }
      position(units) { return fromDeg(hw.motorPositionDeg(this.port), units); }
      rotation(units) { return this.position(units); }
      velocity(units) {
        const r = hw.motorRpm(this.port);
        if (units && units.t === 'rpm') return r;
        if (units && units.t === 'dps') return r * 6;
        return r / hw.motorFreeRpm(this.port) * 100;
      }
      isSpinning() { return Math.abs(hw.motorRpm(this.port)) > 1; }
      isDone() { return hw.motorAtTarget(this.port); }
      current() { return 0.5; } voltage() { return 0; } power() { return 0; } torque() { return 0; } efficiency() { return 50; } temperature() { return 30; }
      setMaxTorque() {} setTimeout() {} installed() { return true; }
      async spinToPosition(target, units, wait = true) {
        hw.motorSpinTo(this.port, toDeg(target, units), hw.motorVelocitySetting(this.port));
        if (wait) while (!hw.motorAtTarget(this.port)) await hw.sleep(10);
      }
      async spinFor(dir, amount, units, wait = true) {
        if (typeof dir === 'number') { wait = units === undefined ? true : units; units = amount; amount = dir; dir = U.fwd; }
        const d = dir && dir.t === 'dir' ? dir.d : 1;
        await this.spinToPosition(this.position(units) + d * amount, units, wait);
      }
    }
    class MotorGroup {
      constructor(motors) { this.motors = motors; }
      count() { return this.motors.length; }
      spin(dir, value, units) { for (const m of this.motors) m.spin(dir, value, units); }
      stop(mode) { for (const m of this.motors) m.stop(mode); }
      setStopping(mode) { for (const m of this.motors) m.setStopping(mode); }
      setVelocity(v, units) { for (const m of this.motors) m.setVelocity(v, units); }
      setPosition(v, units) { for (const m of this.motors) m.setPosition(v, units); }
      resetPosition() { for (const m of this.motors) m.resetPosition(); }
      position(units) { return this.motors[0].position(units); }
      rotation(units) { return this.position(units); }
      velocity(units) { return this.motors[0].velocity(units); }
      isSpinning() { return this.motors.some(m => m.isSpinning()); }
      isDone() { return this.motors.every(m => m.isDone()); }
      current() { return 0.5; } voltage() { return 0; } temperature() { return 30; } setMaxTorque() {} setTimeout() {} installed() { return true; }
      async spinToPosition(target, units, wait = true) {
        for (const m of this.motors) await m.spinToPosition(target, units, false);
        if (wait) while (!this.isDone()) await hw.sleep(10);
      }
      async spinFor(dir, amount, units, wait = true) {
        if (typeof dir === 'number') { wait = units === undefined ? true : units; units = amount; amount = dir; dir = U.fwd; }
        const d = dir && dir.t === 'dir' ? dir.d : 1;
        for (const m of this.motors) await m.spinToPosition(m.position(units) + d * amount, units, false);
        if (wait) while (!this.isDone()) await hw.sleep(10);
      }
    }
    class DigitalOut {
      constructor(port) { this.port = port; }
      set(v) { hw.digitalSet(this.port, v); }
      value() { return hw.digitalGet(this.port) ? 1 : 0; }
      open() { this.set(true); } close() { this.set(false); }
    }
    class Inertial {
      constructor(port) { this.port = port; }
      rotation() { return hw.imuRotationDeg(this.port); }
      heading() { const r = this.rotation() % 360; return r < 0 ? r + 360 : r; }
      setRotation(v) { hw.imuSetRotationDeg(this.port, v); }
      setHeading(v) { hw.imuSetRotationDeg(this.port, v); }
      resetRotation() { hw.imuSetRotationDeg(this.port, 0); }
      calibrate() { hw.imuCalibrate(this.port); }
      isCalibrating() { return hw.imuCalibrating(this.port); }
      gyroRate() { return hw.imuRateDps(); }
      installed() { return true; }
    }
    class Rotation {
      constructor(port) { this.port = port; }
      position(units) { return fromDeg(hw.trackerDeg(this.port), units); }
      angle() { const d = hw.trackerDeg(this.port) % 360; return d < 0 ? d + 360 : d; }
      setPosition(v, units) { hw.trackerSetDeg(this.port, toDeg(v, units)); }
      resetPosition() { hw.trackerSetDeg(this.port, 0); }
      velocity() { return 0; }
      installed() { return true; }
    }
    class Stub {
      constructor(port) { this.port = port; }
      objectDistance() { return 9999; } isObjectDetected() { return false; } value() { return 0; } installed() { return true; }
      setLight() {} setLightPower() {} isNearObject() { return false; } hue() { return 0; } brightness() { return 0; }
    }

    const devices = {};
    for (const [name, d] of Object.entries(cfg.devices)) {
      if (d.type === 'motor') devices[name] = new Motor(d.port, d.rpm);
    }
    for (const [name, d] of Object.entries(cfg.devices)) {
      if (d.type === 'motor_group') devices[name] = new MotorGroup(d.members.map(m => devices[m] || new Motor(cfg.devices[m].port, cfg.devices[m].rpm)));
      else if (d.type === 'digital_out' || d.type === 'pneumatics') devices[name] = new DigitalOut(d.port);
      else if (d.type === 'inertial') devices[name] = new Inertial(d.port);
      else if (d.type === 'rotation') devices[name] = new Rotation(d.port);
      else if (d.type !== 'motor') devices[name] = new Stub(d.port);
    }
    const left = devices[cfg.drive.left], right = devices[cfg.drive.right], imu = devices[cfg.drive.imu];
    const htrack = devices[cfg.drive.horizontal_tracker], vtrack = devices[cfg.drive.vertical_tracker];

    // ========================================================================
    // RW STATE (src/motor-control.cpp globals)
    // ========================================================================
    const st = {
      is_turning: false, prev_left_output: 0, prev_right_output: 0, x_pos: 0, y_pos: 0, correct_angle: 0,
      odom_traveled_in: 0, odom_speed_ips: 0, odom_turn_rate_dps: 0, odom_resync: false,
      motion_running: false, async_running: false, motion_cancel_requested: false,
      motion_start_traveled_in: 0, motion_start_heading: 0, stall_start_time: -1, async_thread: null,
      odometry_started: false,
    };
    const set = (k, def) => { if (S[k] === undefined) S[k] = def; };
    set('imu_scale', 1); set('stall_exit_msec', 0); set('min_output', 10); set('chase_power', 2);
    set('heading_correction', true); set('dir_change_start', true); set('dir_change_end', true);

    // hw layer (src/vexcode/hardware.cpp)
    const driveVolts = (l, r) => { left.spin(U.fwd, l, U.volt); right.spin(U.fwd, r, U.volt); };
    const stopDrive = mode => { left.stop(mode); right.stop(mode); };
    const leftVolts = v => left.spin(U.fwd, v, U.volt), rightVolts = v => right.spin(U.fwd, v, U.volt);
    const leftDegrees = () => left.position(U.deg), rightDegrees = () => right.position(U.deg);
    const timeMsec = () => hw.now();
    const sleepMsec = ms => hw.sleep(ms);

    // utils.cpp
    const degToRad = d => d * PI / 180, radToDeg = r => r * 180 / PI;
    function turnTarget(angle, heading, direction) {
      let t = angle;
      while (t - heading > 180) t -= 360;
      while (t - heading < -180) t += 360;
      if (direction > 0 && t < heading - 5) t += 360;
      if (direction < 0 && t > heading + 5) t -= 360;
      return t;
    }
    function getRadius(x, y, x1, y1, angle) {
      const dx = x1 - x, dy = y1 - y;
      if ((2 * dy * Math.sin(degToRad(90 - angle))) === 0) return 999;
      return (dx * dx + dy * dy) / (2 * dy * Math.sin(degToRad(90 - angle)));
    }
    function arcToChord(wheel, dh, offset) { return Math.abs(dh) < 1e-6 ? wheel : 2 * Math.sin(dh / 2) * (wheel / dh + offset); }
    function odomStep(prevH, h, dl, dr, dhz, dv, useH, useV, track, hOff, vOff) {
      const dhr = degToRad(h - prevH);
      const lx = useH ? arcToChord(dhz, dhr, hOff) : 0;
      const ly = useV ? arcToChord(dv, dhr, vOff) : (arcToChord(dl, dhr, -track / 2) + arcToChord(dr, dhr, track / 2)) / 2;
      const a = degToRad(prevH) + dhr / 2;
      return [lx * Math.cos(a) + ly * Math.sin(a), -lx * Math.sin(a) + ly * Math.cos(a)];
    }

    // pid.cpp
    class PID {
      constructor(kp, ki, kd) {
        Object.assign(this, { kp, ki, kd, arrived: false, arrive: true, small_error_tolerance: 1, big_error_tolerance: 3, small_error_duration: 100,
          big_error_duration: 500, small_check_time: 0, big_check_time: 0, first_time: true, integral_range: 0, integral_max: 500,
          target: 0, sum_error: 0, previous_error: 0, derivative_tolerance: 0, output: 0 });
      }
      setCoefficient(kp, ki, kd) { this.kp = kp; this.ki = ki; this.kd = kd; }
      setTarget(t) { this.target = t; }
      setSmallBigErrorTolerance(a, b) { this.small_error_tolerance = a; this.big_error_tolerance = b; }
      setIntegralMax(v) { this.integral_max = v; }
      setIntegralRange(v) { this.integral_range = v; }
      clearSumError() { this.sum_error = 0; }
      setDerivativeTolerance(v) { this.derivative_tolerance = v; }
      setSmallBigErrorDuration(a, b) { this.small_error_duration = a; this.big_error_duration = b; }
      setArrive(v) { this.arrive = v; }
      targetArrived() { return this.arrived; }
      getOutput() { return this.output; }
      update(input) {
        const sign = n => (n > 0 ? 1 : n < 0 ? -1 : 0);
        const err = this.target - input;
        if (this.first_time) { this.first_time = false; this.previous_error = err; this.sum_error = 0; this.small_check_time = timeMsec(); this.big_check_time = timeMsec(); }
        const proportional = this.kp * err;
        const derivative = this.kd * (err - this.previous_error);
        this.previous_error = err;
        if (Math.abs(err) >= this.integral_range && this.integral_range !== 0) this.sum_error = 0;
        else {
          this.sum_error += err;
          if (Math.abs(this.sum_error) * this.ki > this.integral_max && this.integral_max !== 0) this.sum_error = sign(this.sum_error) * this.integral_max / this.ki;
        }
        if (sign(this.sum_error) !== sign(err) || Math.abs(err) <= this.small_error_tolerance) this.sum_error = 0;
        const integral = this.ki * this.sum_error;
        if (this.arrive && Math.abs(err) <= this.small_error_tolerance && Math.abs(derivative) <= this.derivative_tolerance) {
          if (timeMsec() - this.small_check_time >= this.small_error_duration) this.arrived = true;
        } else this.small_check_time = timeMsec();
        if (this.arrive && Math.abs(err) <= this.big_error_tolerance && Math.abs(derivative) <= this.derivative_tolerance) {
          if (timeMsec() - this.big_check_time >= this.big_error_duration) this.arrived = true;
        } else this.big_check_time = timeMsec();
        this.output = proportional + integral + derivative;
        return this.output;
      }
    }

    // ========================================================================
    // MOTION (src/motor-control.cpp)
    // ========================================================================
    const getInertialHeading = () => imu.rotation() * S.imu_scale;
    const normalizeTarget = a => turnTarget(a, getInertialHeading(), 0);
    function scaleToMin(o, min) {
      let [l, r] = o;
      if (Math.abs(l) <= Math.abs(r) && l < min && l > 0) { r = r / l * min; l = min; }
      else if (Math.abs(r) < Math.abs(l) && r < min && r > 0) { l = l / r * min; r = min; }
      else if (Math.abs(l) <= Math.abs(r) && l > -min && l < 0) { r = r / l * -min; l = -min; }
      else if (Math.abs(r) < Math.abs(l) && r > -min && r < 0) { l = l / r * -min; r = -min; }
      o[0] = l; o[1] = r;
    }
    function scaleToMax(o, max) {
      let [l, r] = o;
      if (Math.abs(l) >= Math.abs(r) && l > max) { r = r / l * max; l = max; }
      else if (Math.abs(r) > Math.abs(l) && r > max) { l = l / r * max; r = max; }
      else if (Math.abs(l) > Math.abs(r) && l < -max) { r = r / l * -max; l = -max; }
      else if (Math.abs(r) > Math.abs(l) && r < -max) { l = l / r * -max; r = -max; }
      o[0] = l; o[1] = r;
    }
    async function beginMotion() {
      if (st.async_running && hw.currentThread() !== st.async_thread) await waitForMotion();
      st.motion_running = true; st.is_turning = true; st.motion_cancel_requested = false;
      st.motion_start_traveled_in = st.odom_traveled_in; st.motion_start_heading = getInertialHeading(); st.stall_start_time = -1;
    }
    function endMotion() { st.motion_running = false; st.is_turning = false; }
    function motionActive(start, limit) {
      const now = timeMsec();
      if (now - start > limit || st.motion_cancel_requested) return false;
      if (S.stall_exit_msec > 0 && now - start > 300) {
        const stopped = st.odom_speed_ips < 1.5 && st.odom_turn_rate_dps < 10;
        if (!stopped) st.stall_start_time = -1;
        else if (st.stall_start_time < 0) st.stall_start_time = now;
        else if (now - st.stall_start_time >= S.stall_exit_msec) return false;
      }
      hw.guard();
      return true;
    }
    async function runAsync(motion) {
      if (st.async_running && hw.currentThread() === st.async_thread) { await motion(); return; }
      await waitForMotion();
      st.async_running = true;
      st.motion_start_traveled_in = st.odom_traveled_in; st.motion_start_heading = getInertialHeading();
      hw.spawn(async () => {
        st.async_thread = hw.currentThread();
        try { await motion(); } finally { st.async_running = false; }
      }, 'runAsync motion');
    }
    async function waitForMotion() {
      if (st.async_running && hw.currentThread() === st.async_thread) return;
      while (st.async_running || st.motion_running) await sleepMsec(10);
    }
    async function waitUntilTraveled(d) { while ((st.async_running || st.motion_running) && st.odom_traveled_in - st.motion_start_traveled_in < d) await sleepMsec(10); }
    async function waitUntilTurned(a) { while ((st.async_running || st.motion_running) && Math.abs(getInertialHeading() - st.motion_start_heading) < a) await sleepMsec(10); }
    async function waitUntilNear(x, y, r) { while ((st.async_running || st.motion_running) && Math.hypot(x - st.x_pos, y - st.y_pos) > r) await sleepMsec(10); }
    const cancelMotion = () => { st.motion_cancel_requested = true; };
    const isMotionRunning = () => st.async_running || st.motion_running;
    function setPose(x, y, h) { imu.setRotation(h / S.imu_scale); st.x_pos = x; st.y_pos = y; st.correct_angle = h; st.odom_resync = true; }

    function chainSlew(exit, dir) {
      let fwd = dir > 0 ? S.max_slew_accel_fwd : S.max_slew_decel_rev;
      let rev = dir > 0 ? S.max_slew_decel_fwd : S.max_slew_accel_rev;
      let minSpeed = false;
      if (!exit) {
        if (!S.dir_change_start && S.dir_change_end) { fwd = dir > 0 ? 24 : S.max_slew_decel_rev; rev = dir > 0 ? S.max_slew_decel_fwd : 24; }
        if (S.dir_change_start && !S.dir_change_end) { fwd = dir > 0 ? S.max_slew_accel_fwd : 24; rev = dir > 0 ? 24 : S.max_slew_accel_rev; minSpeed = true; }
        if (!S.dir_change_start && !S.dir_change_end) { fwd = 24; rev = 24; minSpeed = true; }
      }
      return [fwd, rev, minSpeed];
    }

    async function turnToAngle(angle, a2, a3, a4, a5) {
      let direction = 0, limit, exit = true, max = 12;
      if (a2 && a2.t === 'turn') { direction = a2.d; limit = a3; if (a4 !== undefined) exit = a4; if (a5 !== undefined) max = a5; }
      else { limit = a2; if (a3 !== undefined) exit = a3; if (a4 !== undefined) max = a4; }
      stopDrive(U.coast);
      await beginMotion();
      const threshold = 1;
      const pid = new PID(S.turn_kp, S.turn_ki, S.turn_kd);
      angle = turnTarget(angle, getInertialHeading(), direction);
      pid.setTarget(angle); pid.setIntegralMax(0); pid.setIntegralRange(3);
      pid.setSmallBigErrorTolerance(threshold, threshold * 3); pid.setSmallBigErrorDuration(50, 250); pid.setDerivativeTolerance(threshold * 4.5);
      const start = timeMsec();
      let out;
      if (exit === false && st.correct_angle < angle) {
        while (getInertialHeading() < angle && motionActive(start, limit)) {
          out = pid.update(getInertialHeading());
          if (out < S.min_output) out = S.min_output;
          if (out > max) out = max; else if (out < -max) out = -max;
          driveVolts(out, -out);
          await sleepMsec(10);
        }
      } else if (exit === false && st.correct_angle > angle) {
        while (getInertialHeading() > angle && motionActive(start, limit)) {
          out = pid.update(getInertialHeading());
          if (out < S.min_output) out = S.min_output;
          if (out > max) out = max; else if (out < -max) out = -max;
          driveVolts(-out, out);
          await sleepMsec(10);
        }
      } else {
        while (!pid.targetArrived() && motionActive(start, limit)) {
          out = pid.update(getInertialHeading());
          if (out > max) out = max; else if (out < -max) out = -max;
          driveVolts(out, -out);
          await sleepMsec(10);
        }
      }
      if (exit) stopDrive(U.hold);
      st.correct_angle = angle;
      endMotion();
    }

    async function driveTo(distance, limit, exit = true, max = 12) {
      const startL = leftDegrees(), startR = rightDegrees();
      stopDrive(U.coast);
      await beginMotion();
      const threshold = 0.5;
      const dir = distance > 0 ? 1 : -1;
      const [slewFwd, slewRev, minSpeed] = chainSlew(exit, dir);
      distance = distance * dir;
      const pd = new PID(S.distance_kp, S.distance_ki, S.distance_kd);
      const ph = new PID(S.heading_correction_kp, S.heading_correction_ki, S.heading_correction_kd);
      pd.setTarget(distance); pd.setIntegralMax(3); pd.setSmallBigErrorTolerance(threshold, threshold * 3); pd.setSmallBigErrorDuration(50, 250); pd.setDerivativeTolerance(5);
      ph.setTarget(normalizeTarget(st.correct_angle)); ph.setIntegralMax(0); ph.setIntegralRange(1); ph.setSmallBigErrorTolerance(0, 0); ph.setSmallBigErrorDuration(0, 0); ph.setDerivativeTolerance(0); ph.setArrive(false);
      const start = timeMsec();
      const o = [0, 0];
      let cur = 0;
      while ((!pd.targetArrived() && motionActive(start, limit) && exit) || (exit === false && cur < distance && motionActive(start, limit))) {
        cur = (Math.abs((leftDegrees() - startL) / 360 * S.wheel_distance_in) + Math.abs((rightDegrees() - startR) / 360 * S.wheel_distance_in)) / 2;
        const angle = getInertialHeading();
        o[0] = pd.update(cur) * dir; o[1] = o[0];
        const corr = ph.update(angle);
        if (minSpeed) scaleToMin(o, S.min_output);
        if (!exit) { o[0] = 24 * dir; o[1] = 24 * dir; }
        o[0] += corr; o[1] -= corr;
        scaleToMax(o, max);
        if (st.prev_left_output - o[0] > slewRev) o[0] = st.prev_left_output - slewRev;
        if (st.prev_right_output - o[1] > slewRev) o[1] = st.prev_right_output - slewRev;
        if (o[0] - st.prev_left_output > slewFwd) o[0] = st.prev_left_output + slewFwd;
        if (o[1] - st.prev_right_output > slewFwd) o[1] = st.prev_right_output + slewFwd;
        st.prev_left_output = o[0]; st.prev_right_output = o[1];
        driveVolts(o[0], o[1]);
        await sleepMsec(10);
      }
      if (exit) { st.prev_left_output = 0; st.prev_right_output = 0; stopDrive(U.hold); }
      endMotion();
    }

    async function curveCircle(resultAngle, radius, limit, exit = true, max = 12) {
      const startR = rightDegrees(), startL = leftDegrees();
      resultAngle = normalizeTarget(resultAngle);
      const res = (resultAngle - st.correct_angle) * 3.14159265359 / 180;
      const inArc = Math.abs((Math.abs(radius) - S.distance_between_wheels / 2) * res);
      const outArc = Math.abs((Math.abs(radius) + S.distance_between_wheels / 2) * res);
      const ratio = inArc / outArc;
      stopDrive(U.coast);
      await beginMotion();
      const threshold = 0.5;
      const curveDir = radius > 0 ? 1 : -1;
      const dir = ((curveDir === 1 && resultAngle - st.correct_angle > 0) || (curveDir === -1 && resultAngle - st.correct_angle < 0)) ? 1 : -1;
      const [, , minSpeed] = chainSlew(exit, dir);
      const po = new PID(S.distance_kp, S.distance_ki, S.distance_kd);
      const pt = new PID(S.heading_correction_kp, S.heading_correction_ki, S.heading_correction_kd);
      po.setTarget(outArc); po.setIntegralMax(0); po.setIntegralRange(5); po.setSmallBigErrorTolerance(0.3, 0.9); po.setSmallBigErrorDuration(50, 250); po.setDerivativeTolerance(threshold * 4.5);
      pt.setTarget(0); pt.setIntegralMax(0); pt.setIntegralRange(1); pt.setSmallBigErrorTolerance(0, 0); pt.setSmallBigErrorDuration(0, 0); pt.setDerivativeTolerance(0); pt.setArrive(false);
      const start = timeMsec();
      const o = [0, 0];
      let curR = 0, curL = 0;
      const outerRight = curveDir === -1;
      const cond = () => (exit ? !po.targetArrived() : (outerRight ? curR : curL) < outArc) && motionActive(start, limit);
      while (cond()) {
        const angle = getInertialHeading();
        if (outerRight) {
          curR = Math.abs((rightDegrees() - startR) / 360 * S.wheel_distance_in);
          pt.setTarget(normalizeTarget(curR / outArc * (resultAngle - st.correct_angle) + st.correct_angle));
          o[1] = po.update(curR) * dir; o[0] = o[1] * ratio;
        } else {
          curL = Math.abs((leftDegrees() - startL) / 360 * S.wheel_distance_in);
          pt.setTarget(normalizeTarget(curL / outArc * (resultAngle - st.correct_angle) + st.correct_angle));
          o[0] = po.update(curL) * dir; o[1] = o[0] * ratio;
        }
        const corr = pt.update(angle);
        if (minSpeed) scaleToMin(o, S.min_output);
        o[0] += corr; o[1] -= corr;
        scaleToMax(o, max);
        driveVolts(o[0], o[1]);
        await sleepMsec(10);
      }
      if (exit) stopDrive(U.hold);
      st.correct_angle = resultAngle;
      endMotion();
    }

    async function swing(angle, driveDir, limit, exit = true, max = 12) {
      stopDrive(U.coast);
      await beginMotion();
      const threshold = 1;
      const pid = new PID(S.turn_kp, S.turn_ki, S.turn_kd);
      angle = normalizeTarget(angle);
      pid.setTarget(angle); pid.setIntegralMax(0); pid.setIntegralRange(5);
      pid.setSmallBigErrorTolerance(threshold, threshold * 3); pid.setSmallBigErrorDuration(50, 250); pid.setDerivativeTolerance(threshold * 4.5);
      const start = timeMsec();
      let heading = st.correct_angle, out;
      let choice = 4;
      if (angle - st.correct_angle < 0 && driveDir === 1) choice = 1;
      else if (angle - st.correct_angle > 0 && driveDir === 1) choice = 2;
      else if (angle - st.correct_angle < 0 && driveDir === -1) choice = 3;
      const clampOut = v => { if (v < S.min_output) v = S.min_output; if (v > max) v = max; else if (v < -max) v = -max; return v; };
      if (!exit) {
        const decreasing = choice === 1 || choice === 3;
        while ((decreasing ? heading > angle : heading < angle) && motionActive(start, limit)) {
          heading = getInertialHeading();
          out = clampOut(pid.update(heading));
          if (choice === 1 || choice === 4) { left.stop(U.hold); rightVolts(out * driveDir); }
          else { leftVolts(out * driveDir); right.stop(U.hold); }
          await sleepMsec(10);
        }
      }
      while (!pid.targetArrived() && motionActive(start, limit) && exit) {
        heading = getInertialHeading();
        out = pid.update(heading);
        if (out > max) out = max; else if (out < -max) out = -max;
        if (choice === 1) { left.stop(U.hold); rightVolts(-out * driveDir); }
        else if (choice === 2) { leftVolts(out * driveDir); right.stop(U.hold); }
        else if (choice === 3) { leftVolts(-out * driveDir); right.stop(U.hold); }
        else { left.stop(U.hold); rightVolts(out * driveDir); }
        await sleepMsec(10);
      }
      if (exit) stopDrive(U.hold);
      st.correct_angle = angle;
      endMotion();
    }

    async function turnToPoint(x, y, direction, limit) {
      stopDrive(U.coast);
      await beginMotion();
      const threshold = 1, add = direction === -1 ? 180 : 0;
      const angle = normalizeTarget(radToDeg(Math.atan2(x - st.x_pos, y - st.y_pos)) + add);
      const pid = new PID(S.turn_kp, S.turn_ki, S.turn_kd);
      pid.setTarget(angle); pid.setIntegralMax(0); pid.setIntegralRange(3);
      pid.setSmallBigErrorTolerance(threshold, threshold * 3); pid.setSmallBigErrorDuration(100, 500); pid.setDerivativeTolerance(threshold * 4.5);
      const start = timeMsec();
      while (!pid.targetArrived() && motionActive(start, limit)) {
        pid.setTarget(normalizeTarget(radToDeg(Math.atan2(x - st.x_pos, y - st.y_pos)) + add));
        const out = pid.update(getInertialHeading());
        driveVolts(out, -out);
        await sleepMsec(10);
      }
      stopDrive(U.hold);
      st.correct_angle = getInertialHeading();
      endMotion();
    }

    async function moveToPoint(x, y, dir, limit, exit = true, max = 12, overturn = false) {
      stopDrive(U.coast);
      await beginMotion();
      const threshold = 0.5, add = dir > 0 ? 0 : 180;
      const [slewFwd, slewRev, minSpeed] = chainSlew(exit, dir);
      const pd = new PID(S.distance_kp, S.distance_ki, S.distance_kd);
      const ph = new PID(S.heading_correction_kp, S.heading_correction_ki, S.heading_correction_kd);
      pd.setTarget(Math.hypot(x - st.x_pos, y - st.y_pos)); pd.setIntegralMax(0); pd.setIntegralRange(3);
      pd.setSmallBigErrorTolerance(threshold, threshold * 3); pd.setSmallBigErrorDuration(50, 250); pd.setDerivativeTolerance(5);
      ph.setTarget(normalizeTarget(radToDeg(Math.atan2(x - st.x_pos, y - st.y_pos)) + add)); ph.setIntegralMax(0); ph.setIntegralRange(1);
      ph.setSmallBigErrorTolerance(0, 0); ph.setSmallBigErrorDuration(0, 0); ph.setDerivativeTolerance(0); ph.setArrive(false);
      const start = timeMsec();
      const o = [0, 0];
      let prevL = 0, prevR = 0, corr = 0, ch = true, prevPerp = true;
      const exitTol = 1;
      while (motionActive(start, limit)) {
        ph.setTarget(normalizeTarget(radToDeg(Math.atan2(x - st.x_pos, y - st.y_pos)) + add));
        pd.setTarget(Math.hypot(x - st.x_pos, y - st.y_pos));
        const angle = getInertialHeading();
        o[0] = pd.update(0) * Math.cos(degToRad(Math.atan2(x - st.x_pos, y - st.y_pos) * 180 / PI + add - angle)) * dir;
        o[1] = o[0];
        const perp = ((st.y_pos - y) * -Math.cos(degToRad(normalizeTarget(angle + add))) <= (st.x_pos - x) * Math.sin(degToRad(normalizeTarget(angle + add))) + exitTol);
        if (perp && !prevPerp) break;
        prevPerp = perp;
        if (Math.hypot(x - st.x_pos, y - st.y_pos) > 8 && ch) corr = ph.update(angle);
        else { corr = 0; ch = false; }
        if (minSpeed) scaleToMin(o, S.min_output);
        const over = Math.abs(o[0]) + Math.abs(corr) - max;
        if (over > 0 && overturn) o[0] += o[0] > 0 ? -over : over;
        o[1] = o[0];
        o[0] += corr; o[1] -= corr;
        scaleToMax(o, max);
        if (prevL - o[0] > slewRev) o[0] = prevL - slewRev;
        if (prevR - o[1] > slewRev) o[1] = prevR - slewRev;
        if (o[0] - prevL > slewFwd) o[0] = prevL + slewFwd;
        if (o[1] - prevR > slewFwd) o[1] = prevR + slewFwd;
        prevL = o[0]; prevR = o[1];
        driveVolts(o[0], o[1]);
        await sleepMsec(10);
      }
      if (exit) { stopDrive(U.hold); }
      st.correct_angle = getInertialHeading();
      endMotion();
    }

    async function boomerang(x, y, dir, a, dlead, limit, exit = true, max = 12, overturn = false) {
      stopDrive(U.coast);
      await beginMotion();
      const threshold = 0.5, add = dir > 0 ? 0 : 180;
      const [slewFwd, slewRev, minSpeed] = chainSlew(exit, dir);
      const pd = new PID(S.distance_kp, S.distance_ki, S.distance_kd);
      const ph = new PID(S.heading_correction_kp, S.heading_correction_ki, S.heading_correction_kd);
      pd.setTarget(0); pd.setIntegralMax(3); pd.setSmallBigErrorTolerance(threshold, threshold * 3); pd.setSmallBigErrorDuration(50, 250); pd.setDerivativeTolerance(5);
      ph.setTarget(normalizeTarget(radToDeg(Math.atan2(x - st.x_pos, y - st.y_pos)))); ph.setIntegralMax(0); ph.setIntegralRange(1);
      ph.setSmallBigErrorTolerance(0, 0); ph.setSmallBigErrorDuration(0, 0); ph.setDerivativeTolerance(0); ph.setArrive(false);
      const start = timeMsec();
      const o = [0, 0];
      let prevPerp = true, corr = 0;
      const exitTol = 3;
      while (!pd.targetArrived() && motionActive(start, limit)) {
        const hyp = Math.hypot(st.x_pos - x, st.y_pos - y);
        const cx = x - hyp * Math.sin(degToRad(a + add)) * dlead, cy = y - hyp * Math.cos(degToRad(a + add)) * dlead;
        pd.setTarget(Math.hypot(cx - st.x_pos, cy - st.y_pos) * dir);
        const angle = getInertialHeading();
        o[0] = pd.update(0) * Math.cos(degToRad(Math.atan2(cx - st.x_pos, cy - st.y_pos) * 180 / PI + add - angle));
        o[1] = o[0];
        const perp = ((st.y_pos - y) * -Math.cos(degToRad(normalizeTarget(a))) <= (st.x_pos - x) * Math.sin(degToRad(normalizeTarget(a))) + exitTol);
        if (perp && !prevPerp) break;
        prevPerp = perp;
        if (minSpeed) scaleToMin(o, S.min_output);
        if (Math.hypot(cx - st.x_pos, cy - st.y_pos) > 8) { ph.setTarget(normalizeTarget(radToDeg(Math.atan2(cx - st.x_pos, cy - st.y_pos)) + add)); corr = ph.update(angle); }
        else if (Math.hypot(x - st.x_pos, y - st.y_pos) > 6) { ph.setTarget(normalizeTarget(radToDeg(Math.atan2(x - st.x_pos, y - st.y_pos)) + add)); corr = ph.update(angle); }
        else { ph.setTarget(normalizeTarget(a)); corr = ph.update(angle); if (exit && Math.hypot(x - st.x_pos, y - st.y_pos) < 5) break; }
        const slip = Math.sqrt(S.chase_power * getRadius(st.x_pos, st.y_pos, cx, cy, angle) * 9.8);
        if (o[0] > slip) o[0] = slip; else if (o[0] < -slip) o[0] = -slip;
        const over = Math.abs(o[0]) + Math.abs(corr) - max;
        if (over > 0 && overturn) o[0] += o[0] > 0 ? -over : over;
        o[1] = o[0];
        o[0] += corr; o[1] -= corr;
        scaleToMax(o, max);
        if (st.prev_left_output - o[0] > slewRev) o[0] = st.prev_left_output - slewRev;
        if (st.prev_right_output - o[1] > slewRev) o[1] = st.prev_right_output - slewRev;
        if (o[0] - st.prev_left_output > slewFwd) o[0] = st.prev_left_output + slewFwd;
        if (o[1] - st.prev_right_output > slewFwd) o[1] = st.prev_right_output + slewFwd;
        st.prev_left_output = o[0]; st.prev_right_output = o[1];
        driveVolts(o[0], o[1]);
        await sleepMsec(10);
      }
      if (exit) { st.prev_left_output = 0; st.prev_right_output = 0; stopDrive(U.hold); }
      st.correct_angle = a;
      endMotion();
    }

    // Odometry thread (runOdometry)
    async function runOdometry(useH, useV) {
      left.resetPosition(); right.resetPosition();
      let prevH = getInertialHeading(), prevL = leftDegrees(), prevR = rightDegrees();
      let prevHz = useH ? htrack.position(U.deg) : 0, prevV = useV ? vtrack.position(U.deg) : 0, prevT = timeMsec();
      while (true) {
        const h = getInertialHeading(), l = leftDegrees(), r = rightDegrees();
        const hz = useH ? htrack.position(U.deg) : 0, v = useV ? vtrack.position(U.deg) : 0, now = timeMsec();
        if (st.odom_resync) st.odom_resync = false;
        else {
          const dl = (l - prevL) * S.wheel_distance_in / 360, dr = (r - prevR) * S.wheel_distance_in / 360;
          const dhz = (hz - prevHz) * S.horizontal_tracker_diameter * PI / 360, dv = (v - prevV) * S.vertical_tracker_diameter * PI / 360;
          const fwdDelta = useV ? Math.abs(dv) : Math.max(Math.abs(dl), Math.abs(dr));
          const glitch = fwdDelta > 3 || (useH && Math.abs(dhz) > 3);
          let dx = 0, dy = 0;
          if (!glitch) [dx, dy] = odomStep(prevH, h, dl, dr, dhz, dv, useH, useV, S.distance_between_wheels, S.horizontal_tracker_dist_from_center, S.vertical_tracker_dist_from_center);
          st.x_pos += dx; st.y_pos += dy;
          const stepIn = Math.hypot(dx, dy), dt = (now - prevT) / 1000;
          st.odom_traveled_in += stepIn;
          if (dt > 0) { st.odom_speed_ips = 0.7 * st.odom_speed_ips + 0.3 * (stepIn / dt); st.odom_turn_rate_dps = 0.7 * st.odom_turn_rate_dps + 0.3 * (Math.abs(h - prevH) / dt); }
        }
        prevH = h; prevL = l; prevR = r; prevHz = hz; prevV = v; prevT = now;
        await sleepMsec(10);
      }
    }
    function startOdometry() {
      if (st.odometry_started) { log('startOdometry: odometry is already running, so this call does nothing'); return; }
      st.odometry_started = true;
      hw.spawn(() => runOdometry(!!S.using_horizontal_tracker, !!S.using_vertical_tracker), 'odometry');
    }
    async function correctHeading() {
      const pid = new PID(S.heading_correction_kp, S.heading_correction_ki, S.heading_correction_kd);
      pid.setTarget(st.correct_angle); pid.setIntegralRange(Math.abs(st.correct_angle) / 2.5);
      pid.setSmallBigErrorTolerance(0, 0); pid.setSmallBigErrorDuration(0, 0); pid.setDerivativeTolerance(0); pid.setArrive(false);
      while (S.heading_correction) {
        pid.setTarget(st.correct_angle);
        if (!st.is_turning) { const out = pid.update(getInertialHeading()); driveVolts(out, -out); }
        await sleepMsec(10);
      }
    }

    // ========================================================================
    // WHAT ROUTE CODE SEES (through `with`, so these read like the C++ globals)
    // ========================================================================
    const unsupported = name => () => { throw new Error(name + '() isn\'t available in Route Lab yet. Use driveTo, turnToAngle, moveToPoint, boomerang, swing or curveCircle.'); };
    // printf-style formatting (printf, snprintf, Screen.print)
    function format(fmt, ...args) {
      let i = 0;
      return String(fmt).replace(/%[-+0 #]*(\d+)?(?:\.(\d+))?(?:l|ll|h)?([difsxc%])/g, (m, w, p, c) => {
        if (c === '%') return '%';
        const v = args[i++];
        let s;
        if (c === 'd' || c === 'i') s = String(Math.trunc(v));
        else if (c === 'f') s = Number(v).toFixed(p === undefined ? 6 : +p);
        else if (c === 'x') s = Math.trunc(v).toString(16);
        else s = String(v);
        return w ? s.padStart(+w) : s;
      });
    }
    function printf(fmt, ...args) { log(format(fmt, ...args).replace(/\n$/, '')); }
    // Driver control (src/driver-control.cpp): stick curve and deadband from robot-config.cpp
    function driverCurve(stick) {
      if (Math.abs(stick) < (S.driver_deadband ?? 3)) return 0;
      const k = S.driver_curve ?? 0;
      if (k <= 0) return stick;
      const low = Math.exp(-k / 10);
      return (low + Math.exp((Math.abs(stick) - 100) / 10) * (1 - low)) * stick;
    }
    function driverArcade(throttleStick, turnStick) {
      const t = driverCurve(throttleStick), r = driverCurve(turnStick);
      let l = t + r, rr = t - r;
      const big = Math.max(Math.abs(l), Math.abs(rr));
      if (big > 100) { l = l / big * 100; rr = rr / big * 100; }
      driveVolts(l * 0.12, rr * 0.12);
    }
    function driverTank(leftStick, rightStick) { driveVolts(driverCurve(leftStick) * 0.12, driverCurve(rightStick) * 0.12); }
    // The controller: no sticks or buttons unless driving practice plugs one in (setController)
    const ctlScreenLines = ['', '', ''];
    let ctlRow = 1;
    const ctlScreen = {
      setCursor(row) { ctlRow = Math.max(1, Math.min(3, row | 0)); }, clearLine(row) { ctlScreenLines[(row === undefined ? ctlRow : row) - 1] = ''; },
      clearScreen() { ctlScreenLines.fill(''); }, newLine() { ctlRow = Math.min(3, ctlRow + 1); },
      print(fmt, ...a) { ctlScreenLines[ctlRow - 1] = (ctlScreenLines[ctlRow - 1] || '') + format(fmt, ...a); },
    };
    let ctlInput = () => null;
    const axis = n => ({ position: () => { const c = ctlInput(); return c ? c.axes[n - 1] || 0 : 0; }, value: () => { const c = ctlInput(); return c ? c.axes[n - 1] || 0 : 0; } });
    const button = name => ({ pressing: () => { const c = ctlInput(); return !!(c && c.buttons[name]); }, pressed() {}, released() {} });
    const controller = { Screen: ctlScreen, rumble() {}, Axis1: axis(1), Axis2: axis(2), Axis3: axis(3), Axis4: axis(4) };
    for (const b of ['L1', 'L2', 'R1', 'R2', 'A', 'B', 'X', 'Y', 'Up', 'Down', 'Left', 'Right']) controller['Button' + b] = button(b);
    const screen = { printAt: (x, y, ...a) => printf(...a), print: (...a) => printf(...a), clearScreen() {}, setCursor() {}, newLine() {}, drawLine() {}, setPenColor() {}, setFillColor() {}, clearLine() {} };
    function thread(fn) { const t = hw.spawn(fn, 'thread'); return { interrupt: () => hw.interrupt(t), join: async () => { while (!t.done) await sleepMsec(10); }, joinable: () => !t.done }; }

    const rt = {
      // VEX
      ...U, PORT: n => n - 1,
      Brain: { Screen: screen, timer: () => hw.now() / 1000, Timer: { time: () => hw.now(), value: () => hw.now() / 1000 } },
      controller_1: controller,
      driverCurve, driverArcade, driverTank, sprintf: format, __fmt: format,
      runSelectedAuton: () => log('runSelectedAuton: autons don\'t start from driver practice (pick one in the Drive panel to run first)'),
      async wait(t, units) { await hw.sleep(t * (units && units.t === 'time' ? units.k : 1)); },
      async waitUntil(cond) { while (!cond()) await hw.sleep(5); },
      thread, printf, task: { sleep: ms => hw.sleep(ms) },
      // Math
      fabs: Math.abs, abs: Math.abs, sqrt: Math.sqrt, hypot: Math.hypot, sin: Math.sin, cos: Math.cos, tan: Math.tan,
      atan: Math.atan, atan2: Math.atan2, asin: Math.asin, acos: Math.acos, pow: Math.pow, fmin: Math.min, fmax: Math.max,
      min: Math.min, max: Math.max, round: Math.round, floor: Math.floor, ceil: Math.ceil, fmod: (a, b) => a % b, exp: Math.exp, log: Math.log,
      M_PI: PI, degToRad, radToDeg, turnTarget, getRadius,
      // RW
      PID, driveChassis: driveVolts, stopChassis: mode => stopDrive(mode), resetChassis: () => { left.resetPosition(); right.resetPosition(); },
      getLeftRotationDegree: leftDegrees, getRightRotationDegree: rightDegrees, normalizeTarget, getInertialHeading,
      turnToAngle, driveTo, curveCircle, swing, turnToPoint, moveToPoint, boomerang, correctHeading, startOdometry,
      runAsync, waitForMotion, waitUntilTraveled, waitUntilTurned, waitUntilNear, cancelMotion, isMotionRunning, setPose,
      driveProfiled: unsupported('driveProfiled'), turnProfiled: unsupported('turnProfiled'), followPath: unsupported('followPath'),
      followPathRamsete: unsupported('followPathRamsete'), strafe: unsupported('strafe'), strafeToPose: unsupported('strafeToPose'),
      resetPositionFront: () => false, resetPositionBack: () => false, resetPositionLeft: () => false, resetPositionRight: () => false,
      startMcl: () => log('startMcl: MCL doesn\'t run in Route Lab; odometry alone tracks the position'),
      // Match Loads (include/match-load.h)
      LOAD_PIN: 0, LOAD_PIN_CUP: 1, LOAD_CUP: 2, LOADER_RED_BOTTOM: 0, LOADER_RED_TOP: 1, PIN_ANY: 0, PIN_RED: 1, PIN_BLUE: 2,
      matchLoad: (type, loader = 0, pin = 0) => hw.matchLoad(loader, type, pin),
      matchLoadRedPinsLeft: () => hw.matchLoadsLeft(0), matchLoadBluePinsLeft: () => hw.matchLoadsLeft(1),
      matchLoadPinsLeft: () => hw.matchLoadsLeft(0) + hw.matchLoadsLeft(1), matchLoadCupsLeft: () => hw.matchLoadsLeft(2), resetMatchLoads() {},
      __guard: hw.guard,
      ...devices,
    };
    // RW's globals and robot-config.cpp settings, live
    for (const k of Object.keys(st)) Object.defineProperty(rt, k, { get: () => st[k], set: v => { st[k] = v; }, enumerable: true });
    for (const k of Object.keys(S)) Object.defineProperty(rt, k, { get: () => S[k], set: v => { S[k] = v; }, enumerable: true });

    // Pre-autonomous, like custom/src/user.cpp's runPreAutonomous()
    async function preAuton() {
      imu.calibrate();
      while (imu.isCalibrating()) await sleepMsec(10);
      startOdometry();
      for (const name of cfg.pre_auton_digital_off || []) if (devices[name]) devices[name].set(false);
    }

    // Driving practice plugs in the driver's controller: fn() -> { axes: [Axis1..Axis4] (-100..100), buttons: { L1, R1, A, Up, ... } }
    function setController(fn) { ctlInput = fn || (() => null); }

    return { rt, st, devices, preAuton, getInertialHeading, setController, controllerScreen: () => ctlScreenLines.slice() };
  }

  root.RWRuntime = { createRuntime };
})(typeof window !== 'undefined' ? window : globalThis);
