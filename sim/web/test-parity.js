// Checks that Route Lab (the browser version) drives like the native simulator.
//   node sim/web/test-parity.js [replay.html ...]
// Runs each seed route in Route Lab's engine with --ideal physics (no random noise, so the two
// can be compared), then compares where the robot ended and what happened against native replays
// made with:  sh sim/run-sim.sh "Name" --ideal --out sim/out/parity-<id>.html
'use strict';
const fs = require('fs');
const path = require('path');
for (const f of ['game.js', 'engine.js', 'rw.js', 'translate.js', 'runner.js']) require(path.join(__dirname, f));

const dir = __dirname;
const robot = JSON.parse(fs.readFileSync(path.join(dir, 'robot.json'), 'utf8'));
const field = JSON.parse(fs.readFileSync(path.join(dir, 'override.json'), 'utf8'));
const routes = JSON.parse(fs.readFileSync(path.join(dir, 'routes.seed.json'), 'utf8'));

function readReplay(file) {
  const h = fs.readFileSync(file, 'utf8');
  const s = h.indexOf('const SIM = ') + 12;
  return JSON.parse(h.slice(s, s + h.slice(s).search(/;\r?\n<\/script>/)));
}

(async () => {
  let failures = 0;
  for (const route of routes) {
    const t0 = Date.now();
    let js;
    try {
      js = await globalThis.RWRunner.runRoute(route, { robot, field, realistic: false });
    } catch (e) {
      console.log(`FAIL ${route.name}: ${e.message}`);
      failures++;
      continue;
    }
    const last = js.samples[js.samples.length - 1];
    console.log(`${route.name}: Route Lab ran ${last[0].toFixed(2)} s of robot time in ${Date.now() - t0} ms (${js.reason})`);
    console.log(`  ended at x ${last[1]} y ${last[2]} h ${last[3]}; score ${route.mode === 'skills' ? js.game.score.skills : js.game.score.red + '-' + js.game.score.blue}`);
    const native = path.join(path.resolve(dir, '..', 'out'), `parity-${route.id}.html`);
    if (!fs.existsSync(native)) { console.log(`  (no native replay at ${native} to compare)`); continue; }
    const n = readReplay(native);
    const nl = n.samples[n.samples.length - 1];
    const dPos = Math.hypot(nl[1] - last[1], nl[2] - last[2]), dH = Math.abs(nl[3] - last[3]);
    const dT = Math.abs(nl[0] - last[0]);
    const evJ = js.game.events.map(e => e[1]).filter(t => !/touched Goal/.test(t));
    const evN = n.game.events.map(e => e[1]).filter(t => !/touched Goal/.test(t));
    const sameEvents = JSON.stringify(evJ) === JSON.stringify(evN);
    const ok = dPos < 2 && dH < 3 && dT < 0.3 && sameEvents;
    console.log(`  native ended at x ${nl[1]} y ${nl[2]} h ${nl[3]} after ${nl[0].toFixed(2)} s`);
    console.log(`  ${ok ? 'MATCH' : 'DIFFERENT'}: end position ${dPos.toFixed(2)} in apart, heading ${dH.toFixed(2)} deg, time ${dT.toFixed(2)} s, events ${sameEvents ? 'the same' : 'differ'}`);
    if (!sameEvents) {
      for (let i = 0; i < Math.max(evJ.length, evN.length); i++) if (evJ[i] !== evN[i]) console.log(`    #${i}: lab "${evJ[i]}" vs native "${evN[i]}"`);
    }
    if (!ok) failures++;
  }
  console.log(failures ? `${failures} route(s) differ` : 'ALL ROUTES MATCH');
  process.exit(failures ? 1 : 0);
})();
