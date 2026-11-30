// Copies routes from Route Lab (the web version, the main workspace) into this project, the backup.
//   node sim/web/sync-from-web.js <folder of route .json files> [--dry-run]
// The folder holds Route Lab's saved routes, one JSON file per route (a Route Lab savefile, or what
// Claude Code saves when it reads the artifact's "routes" collection). For each route:
//   - every function in its code replaces the function of the same name in custom/src/autonomous.cpp,
//     or is added at the end if the file doesn't have it (with its declaration in autonomous.h)
//   - its start pose, mode and alliance go into sim/routes.json under the route's name
// Routes whose start function isn't registered with addAuton() in custom/src/user.cpp are
// listed but not copied, so scratch routes don't end up in the robot's code.
'use strict';
const fs = require('fs');
const path = require('path');
require(path.join(__dirname, 'translate.js'));
const { splitFunctions } = globalThis.RWTranslate;

const ROOT = path.resolve(__dirname, '..', '..');
const AUTON = path.join(ROOT, 'custom/src/autonomous.cpp');
const HEADER = path.join(ROOT, 'custom/include/autonomous.h');
const USER = path.join(ROOT, 'custom/src/user.cpp');
const ROUTES = path.join(ROOT, 'sim/routes.json');

const args = process.argv.slice(2);
const dry = args.includes('--dry-run');
const dir = args.find(a => !a.startsWith('--'));
if (!dir) { console.error('Usage: node sim/web/sync-from-web.js <folder of route .json files> [--dry-run]'); process.exit(1); }

// Keep the file's own line endings
const readText = f => fs.readFileSync(f, 'utf8');
const eolOf = s => (s.includes('\r\n') ? '\r\n' : '\n');
const lf = s => s.replace(/\r\n?/g, '\n');

let auton = readText(AUTON);
const autonEol = eolOf(auton);
auton = lf(auton);
let header = lf(readText(HEADER));
const headerEol = eolOf(readText(HEADER));
const user = lf(readText(USER));
const routesJson = JSON.parse(readText(ROUTES));

// addAuton("Name", function) lines that aren't commented out
const registered = new Map();
for (const line of user.split('\n')) {
  const m = /^\s*addAuton\s*\(\s*"([^"]+)"\s*,\s*(\w+)\s*\)/.exec(line);
  if (m) registered.set(m[2], m[1]);
}

const files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort();
let changedFns = 0;
for (const f of files) {
  const doc = JSON.parse(readText(path.join(dir, f)));
  const r = doc.data || doc;
  if (!r || typeof r.code !== 'string') continue;
  const name = r.name || path.basename(f, '.json');
  if (!registered.has(r.entry)) {
    console.log(`skip  "${name}": its start function ${r.entry}() isn't added with addAuton() in custom/src/user.cpp`);
    continue;
  }
  const fns = splitFunctions(lf(r.code));
  for (const fn of fns) {
    const local = splitFunctions(auton).find(x => x.name === fn.name);
    if (local) {
      if (local.text === fn.text) continue;
      auton = auton.slice(0, local.start) + fn.text + auton.slice(local.end);
      console.log(`update ${fn.name}() from "${name}"`);
    } else {
      auton = auton.replace(/\n*$/, '\n\n') + fn.text + '\n';
      if (!new RegExp(`\\b${fn.name}\\s*\\(`).test(header)) header = header.replace(/\n*$/, '\n') + `void ${fn.name}();\n`;
      console.log(`add    ${fn.name}() from "${name}"`);
    }
    changedFns++;
  }
  // Start pose, mode and alliance, under the addAuton() name the native simulator uses
  const key = registered.get(r.entry);
  const entry = Object.assign({}, routesJson[key] || {});
  const before = JSON.stringify(entry);
  if (r.mode) entry.mode = r.mode;
  if (r.mode === 'match' && r.alliance) entry.alliance = r.alliance; else delete entry.alliance;
  if (r.start) entry.start = { x: +r.start.x, y: +r.start.y, heading: +r.start.heading };
  if (JSON.stringify(entry) !== before) {
    delete entry._start_note;
    routesJson[key] = entry;
    console.log(`start  "${key}": ${JSON.stringify(entry.start)} ${entry.mode}${entry.alliance ? ' ' + entry.alliance : ''}`);
  }
}

if (dry) { console.log('(dry run: nothing written)'); process.exit(0); }
fs.writeFileSync(AUTON, auton.split('\n').join(autonEol));
fs.writeFileSync(HEADER, header.split('\n').join(headerEol));
fs.writeFileSync(ROUTES, JSON.stringify(routesJson, null, 2) + '\n');
console.log(changedFns ? `Wrote ${changedFns} function(s) and sim/routes.json` : 'Code already matches; wrote sim/routes.json');
