# Route Lab (browser simulator)

Route Lab is the simulator as a web page: write a route in the same C++ you use in
`custom/src/autonomous.cpp`, set where the robot starts, run it, and watch it on the Override field.
It needs no compiler and no copy of this project, so you can work on routes from any computer or
phone. It's published as a private claude.ai artifact:

**https://claude.ai/artifact/LW9oM43XbHqCdAFsZ4jRuR**

Each route is saved on its own in the artifact's database as you type, with its last 20 versions,
so it's there on every device you open it on.

## Using it

1. Pick a route on the left, or **New** / **Duplicate**
2. Set **Mode** (match or Skills), **Alliance**, and the start: type x, y and heading, or click
   **Place on field** and click where the robot's center goes, then turn it with ↺ ↻
3. Edit the code and pick the **Start function** (the routine that runs)
4. **Run** (Ctrl+Enter). The field replays the run; **Show last run** draws the previous one as a
   dotted ghost, so you can see what a small change did
5. **Results** has the score, where the robot ended versus where RW thought it was, and everything
   that happened (click a line to jump there)

**Realistic** adds wheel slip, IMU drift, and noise. Change **Seed** to see how consistent a route is.

The **Robot** tab shows the settings from the robot's code. You can try other values there (PID
constants, real drive travel, claw position) without touching the code, and put helper functions
every route can call in **Shared code**.

## Savefiles (backups, and working signed out)

**Download savefile** saves the open route as a `.json` file: its code, start function, mode,
alliance, start pose, and earlier versions. **Open savefile** (or dropping the file on the routes
panel) brings it back on any computer. It also opens a plain `.cpp` or `.txt` file of route code.
If a route with that name is already there, you choose to replace it (the old code is kept as an
earlier version) or keep both.

Signed out, the artifact's database isn't available, so routes are kept in that browser only.
Download a savefile before you leave, and open it again later. Where downloads aren't allowed, the
page shows the savefile's text to copy into a file instead.

## How close it is to the project's simulator

It's a JavaScript port of the same pieces: RW's motion code (`src/motor-control.cpp`,
`src/pid.cpp`, `src/utils.cpp`), the drive physics and engine (`sim/sim-engine.cpp`,
`sim/drive-model.h`), and the Override world (`sim/game-sim.cpp`). With noise off, it matches the
native simulator exactly on the routes in this project. Check that again any time with:

```bash
sh sim/run-sim.sh "Side for South" --ideal --out sim/out/parity-side-for-south.html
sh sim/run-sim.sh "Skills for South" --ideal --out sim/out/parity-skills-for-south.html
node sim/web/test-parity.js
```

Not in Route Lab yet: motion profiles and path following (`driveProfiled`, `followPath`),
distance-sensor resets, MCL, holonomic drives, and C++ pointers, classes, and arrays. The page says
so when a route uses one.

## Bringing routes back into the code

- **Copy C++** on a route puts its code on the clipboard to paste into `custom/src/autonomous.cpp`
  (add `addAuton()` in `custom/src/user.cpp` for a new one)
- **Copy start** gives its line for `sim/routes.json`
- In Claude Code, ask Claude to pull the Route Lab routes into the project: it reads them from the
  artifact's database (collection `routes`, one document per route with `name`, `entry`, `code`,
  `mode`, `alliance`, `start`)

## Updating it after the robot's code changes

Route Lab's robot settings and starting routes come from this project. After changing
`custom/src/robot-config.cpp`, `sim/robot-mechanisms.json`, or the field data:

```bash
node sim/web/build.js
```

Then ask Claude Code to republish `sim/web/index.html` to the same artifact. Saved routes stay;
only the page and its data files change.

## Files

| File | What it is |
| --- | --- |
| `index.html` | The page: layout and styles |
| `app.js` | Routes, saving, editor, running, results |
| `runner.js` | Runs one route: builds the world, robot, and code, and returns replay data |
| `engine.js` | Scheduler, drive physics, motors, IMU, tracking wheels (port of `sim-engine.cpp`) |
| `rw.js` | RW's motion functions and the VEX devices (port of `motor-control.cpp` and friends) |
| `game.js` | The Override field, mechanisms, and scoring (port of `game-sim.cpp`) |
| `translate.js` | Turns route C++ into JavaScript, keeping line numbers |
| `viewer.js` | The top view and 3D view |
| `build.js` | Makes `robot.json`, `routes.seed.json`, and `override.json` from the project |
| `test-parity.js` | Checks Route Lab against the native simulator |
