// Route Lab build: makes the data files the page loads from this project.
//   node sim/web/build.js
// Writes sim/web/robot.json (devices and settings from custom/src/robot-config.cpp, plus
// sim/robot-mechanisms.json) and sim/web/routes.seed.json (the routines in
// custom/src/autonomous.cpp, with starts from sim/routes.json), and copies the field data.
// Run it again after changing the robot's config so Route Lab drives like the code.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = p => fs.existsSync(path.join(ROOT, p));

// ---- robot-config.cpp ----

// The commands routes can call, with their parameters, read from RW's headers for the editor's
// autocomplete. Only ones Route Lab's runtime (rw.js) has; ones it stubs are marked unsupported.
function apiFromHeaders() {
  const rw = read('sim/web/rw.js');
  const rtBlock = rw.slice(rw.indexOf('const rt = {'), rw.indexOf('__guard:'));
  const out = [], seen = new Set();
  for (const file of ['include/motor-control.h', 'include/match-load.h', 'include/path-following.h', 'include/utils.h']) {
    if (!exists(file)) continue;
    const src = read(file).replace(/\r\n?/g, '\n');
    const re = /^[ \t]*(void|bool|double|int|float)\s+(\w+)\s*\(([^)]*)\)\s*;[ \t]*(?:\/\/[ \t]*(.*))?$/gm;
    let m;
    while ((m = re.exec(src))) {
      const [, ret, name, rawParams, trailing] = m;
      const has = new RegExp(`\\b${name}\\b`).test(rtBlock);
      if (!has) continue;
      const unsupported = rtBlock.includes(`unsupported('${name}')`);
      // A comment block right above the declaration, if any
      const before = src.slice(0, m.index).split('\n');
      const doc = [];
      for (let i = before.length - 2; i >= 0 && /^\s*\/\//.test(before[i]); i--) doc.unshift(before[i].replace(/^\s*\/\/\s?/, ''));
      const params = rawParams.split(',').map(x => x.replace(/\s+/g, ' ').trim()).filter(x => x && x !== 'void').map(x => {
        const [decl, def] = x.split('=').map(y => y.trim());
        const nm = (decl.match(/[&*]?\s*(\w+)$/) || [, ''])[1];
        return { type: decl.slice(0, decl.length - nm.length).trim().replace(/\s*&$/, '&'), name: nm, def: def === undefined ? undefined : def };
      });
      const key = name + '(' + params.map(q => q.type).join(',') + ')';
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ name, ret, params, doc: (trailing || doc.join(' ')).trim() || undefined, unsupported: unsupported || undefined });
    }
  }
  return { functions: out };
}

function parseConfig(src) {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const devices = {};
  const cartridge = { ratio6_1: 600, ratio18_1: 200, ratio36_1: 100 };
  let m;
  const motorRe = /\bmotor\s+(\w+)\s*=\s*motor\(\s*PORT(\d+)\s*(?:,\s*(ratio\w+))?(?:\s*,\s*(true|false))?\s*\)/g;
  while ((m = motorRe.exec(code))) devices[m[1]] = { type: 'motor', port: +m[2] - 1, rpm: cartridge[m[3]] || 200, reversed: m[4] === 'true' };
  const groupRe = /\bmotor_group\s+(\w+)\s*=\s*motor_group\(([^)]*)\)/g;
  while ((m = groupRe.exec(code))) devices[m[1]] = { type: 'motor_group', members: m[2].split(',').map(s => s.trim()).filter(Boolean) };
  const triRe = /\b(digital_out|pneumatics|digital_in)\s+(\w+)\s*=\s*\w+\(\s*Brain\.ThreeWirePort\.([A-H])\s*\)/g;
  while ((m = triRe.exec(code))) devices[m[2]] = { type: m[1], port: m[3].charCodeAt(0) - 65 };
  const portRe = /\b(inertial|rotation|distance|optical|vision|gps)\s+(\w+)\s*=\s*\w+\(\s*PORT(\d+)/g;
  while ((m = portRe.exec(code))) devices[m[2]] = { type: m[1], port: +m[3] - 1 };

  // Numbers and bools: double name = expression;
  const settings = {};
  const env = { M_PI: Math.PI };
  const numRe = /^\s*(double|int|bool|float)\s+([^;]+);/gm;
  while ((m = numRe.exec(code))) {
    for (const part of m[2].split(/,(?![^(]*\))/)) {
      const eq = part.indexOf('=');
      if (eq < 0) continue;
      const name = part.slice(0, eq).trim(), expr = part.slice(eq + 1).trim();
      if (!/^\w+$/.test(name)) continue;
      if (expr === 'true' || expr === 'false') { settings[name] = expr === 'true'; continue; }
      if (!/^[\d\s.+\-*/()eE]*$/.test(expr.replace(/M_PI/g, ''))) continue;
      try { settings[name] = Function('M_PI', `return (${expr});`)(env.M_PI); } catch (e) { /* skip */ }
    }
  }
  return { devices, settings };
}

// ---- runPreAutonomous(): which pistons it sets false ----
function preAutonOff(userSrc) {
  const fn = /void\s+runPreAutonomous\s*\(\s*\)\s*\{([\s\S]*?)\n\}/.exec(userSrc);
  if (!fn) return [];
  const out = [];
  const re = /(\w+)\.set\(\s*false\s*\)/g;
  let m;
  while ((m = re.exec(fn[1]))) out.push(m[1]);
  return out;
}

// ---- autonomous.cpp routines that addAuton() lists, as seed routes ----
function seedRoutes(autonSrc, userSrc, routesJson) {
  const { splitFunctions } = require('./translate.js') && globalThis.RWTranslate;
  const funcs = splitFunctions(autonSrc);
  const byName = Object.fromEntries(funcs.map(f => [f.name, f]));
  const listed = [];
  const addRe = /^\s*addAuton\(\s*"([^"]+)"\s*,\s*(\w+)\s*\)/gm;
  let m;
  while ((m = addRe.exec(userSrc))) listed.push({ name: m[1], fn: m[2] });
  const routes = [];
  for (const { name, fn } of listed) {
    if (!byName[fn]) continue;
    // The routine plus any routines it calls from the same file
    const used = [fn];
    for (let i = 0; i < used.length; i++) {
      const body = byName[used[i]].text;
      for (const f of funcs) if (!used.includes(f.name) && new RegExp(`\\b${f.name}\\s*\\(`).test(body)) used.push(f.name);
    }
    let code = used.slice(1).map(n => byName[n].text).concat([byName[fn].text]).join('\n\n');
    // A route synced from Route Lab (sim/web/sync-from-web.js) is one marked block with its shared
    // values and helpers: use the whole block
    const src = autonSrc.replace(/\r\n?/g, '\n');
    const begin = `// ==== Route Lab: "${name}" (synced from the web version; edit it there) ====\n`, end = `\n// ==== end of Route Lab: "${name}" ====`;
    const b = src.indexOf(begin), e = src.indexOf(end);
    if (b >= 0 && e > b) code = src.slice(b + begin.length, e);
    const r = (routesJson && routesJson[name]) || {};
    const start = Array.isArray(r.start) ? { x: r.start[0], y: r.start[1], heading: r.start[2] } : (r.start || { x: -35, y: -60, heading: 0 });
    routes.push({ id: slug(name), name, entry: fn, code, mode: r.mode || 'match', alliance: r.alliance || 'red', start });
  }
  return routes;
}
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'route';

function main() {
  require('./translate.js');
  const cfg = parseConfig(read('custom/src/robot-config.cpp'));
  const userSrc = read('custom/src/user.cpp');
  const mech = exists('sim/robot-mechanisms.json') ? JSON.parse(read('sim/robot-mechanisms.json')) : {};
  const routesJson = exists('sim/routes.json') ? JSON.parse(read('sim/routes.json')) : {};

  // Fill in motor groups' cartridge from their members, and find the drive
  for (const d of Object.values(cfg.devices)) if (d.type === 'motor_group') d.rpm = (cfg.devices[d.members[0]] || {}).rpm || 200;
  const firstOf = type => Object.keys(cfg.devices).find(k => cfg.devices[k].type === type);
  const robot = {
    generated: 'by sim/web/build.js from custom/src/robot-config.cpp and sim/robot-mechanisms.json',
    devices: cfg.devices,
    drive: {
      left: 'left_chassis', right: 'right_chassis', imu: cfg.devices.inertial_sensor ? 'inertial_sensor' : firstOf('inertial'),
      horizontal_tracker: 'horizontal_tracker', vertical_tracker: 'vertical_tracker',
    },
    settings: cfg.settings,
    mechanisms: mech,
    pre_auton_digital_off: preAutonOff(userSrc),
    driver_code: driverCode(userSrc),
    api: apiFromHeaders(),
  };
  for (const k of ['left', 'right']) if (!cfg.devices[robot.drive[k]]) throw new Error(`robot-config.cpp has no ${robot.drive[k]} motor_group`);
  const out = path.join(__dirname);
  fs.writeFileSync(path.join(out, 'robot.json'), JSON.stringify(robot, null, 2) + '\n');
  fs.writeFileSync(path.join(out, 'routes.seed.json'), JSON.stringify(seedRoutes(read('custom/src/autonomous.cpp'), userSrc, routesJson), null, 2) + '\n');
  fs.copyFileSync(path.join(ROOT, 'sim/field/override.json'), path.join(out, 'override.json'));
  console.log('Wrote sim/web/robot.json, sim/web/routes.seed.json and sim/web/override.json');
  const s = cfg.settings;
  console.log(`  drive: ${robot.devices.left_chassis.members.length}+${robot.devices.right_chassis.members.length} motors, track ${s.distance_between_wheels} in, wheel_distance_in ${(+s.wheel_distance_in).toFixed(3)}` +
    (mech.drive && mech.drive.inches_per_motor_rev ? `, real travel ${mech.drive.inches_per_motor_rev} in/turn` : ''));
}

// custom/src/user.cpp without its #includes, runAutonomous() and runPreAutonomous(): the globals and
// runDriver() that driving practice runs with the driver's controller
function driverCode(src) {
  let s = src.replace(/\r\n?/g, '\n').replace(/^\s*#include[^\n]*\n/gm, '');
  for (const name of ['runAutonomous', 'runPreAutonomous']) {
    const m = new RegExp(`^void\\s+${name}\\s*\\([^)]*\\)\\s*\\{`, 'm').exec(s);
    if (!m) continue;
    let depth = 0, k = s.indexOf('{', m.index);
    for (; k < s.length; k++) { if (s[k] === '{') depth++; else if (s[k] === '}' && --depth === 0) break; }
    s = s.slice(0, m.index) + s.slice(k + 1);
  }
  return s.trim() + '\n';
}

if (require.main === module) main();
module.exports = { parseConfig, seedRoutes, preAutonOff };
