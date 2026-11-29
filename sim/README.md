# RW-Template simulator (Override)

Runs your real autonomous code on a simulated robot on a VEX V5RC Override field, with Field
Elements and Scoring Objects that have hitboxes, your lift/claw/Toggle mechanisms, the Game
Manual's match and Skills setups, and scoring. It writes a replay page you open in a browser
(top view or 3D).

There's also a browser version, **Route Lab** (`sim/web/`), for working on routes without this
project or a compiler: see [Route Lab](#route-lab-browser-version) at the end.

## Quick start

You need a C++ compiler. On Windows, use WSL: type `wsl` in VS Code's terminal first (setup:
`sudo apt update && sudo apt install -y g++`). On macOS run `xcode-select --install`.

```bash
sh sim/run-sim.sh --list                 # The autons you added with addAuton()
sh sim/run-sim.sh "Skills for South"     # Run one; settings come from sim/routes.json
```

The terminal prints where the robot ended, the score, and what happened (grabs, placements,
Goals it bumped, rule problems). The replay is written to `sim/out/<Auton-Name>.html`; open it in
any browser. Click **3D** for the 3D view (it loads three.js, so it needs internet; the top view
works offline). Click any line under "What happened" to jump to that moment.

## Setting up a run

### Per-auton settings: `sim/routes.json`

Each auton (by its `addAuton()` name) gets its start, mode, and Alliance, so a plain
`sh sim/run-sim.sh "Name"` sets everything up:

```json
{
  "Skills for South": {
    "mode": "skills",
    "start": { "x": -60.0, "y": -1.0, "heading": 270 }
  },
  "Side for South": {
    "mode": "match",
    "alliance": "red",
    "start": { "x": -0.5, "y": -60.0, "heading": 180 }
  }
}
```

- `start`: where the robot is placed and which way it faces when the run starts
- `mode`: `match` (the 15 s Head-to-Head Autonomous Period) or `skills` (60 s)
- `alliance`: `red` or `blue` (match mode)
- `time`: seconds to run (defaults: 15 for match, 60 for Skills)

Command-line options override the file.

### Field coordinates

Inches, with (0, 0) at the field center, seen from the audience:

- `+x` is right (toward the blue Alliance Station), `+y` is away from the audience
- The walls are at ±70.2
- Headings are compass degrees: 0 faces the far wall (+y), 90 faces blue (+x), 180 faces the
  audience, 270 faces red

Landmarks (all from the manual's Appendix A):

| What | Where |
| --- | --- |
| Tall Goal (Midfield) | (0, 0) |
| Red Alliance Goals R1, R2 | (-23.55, -47.1), (-47.1, -23.55) |
| Blue Alliance Goals B1, B2 | (23.55, 47.1), (47.1, 23.55) |
| Neutral short Goals | (23.55, -47.1), (-47.1, 23.55), (-23.55, 47.1), (47.1, -23.55) |
| Red Loaders | (-68.33, -58.77) "bottom", (-68.33, 58.77) "top" |
| Toggles | middle of each wall, on top of the perimeter |
| Midfield | the diamond with corners 23.55 from the center |

Your code can use its own coordinates (`setPose(0, 0, 0)` at the start is fine). The simulator
works out how they line up with the field.

### Command-line options

| Option | What it does |
| --- | --- |
| `--list` | List the autons |
| `--start X,Y,HEADING` | Where the robot starts (overrides `routes.json`) |
| `--mode match` / `skills` | Head-to-Head Autonomous Period or a Skills run |
| `--alliance red` / `blue` | Alliance in match mode |
| `--time SECONDS` | Stop after this long |
| `--ideal` | No wheel slip, IMU error, or sensor noise |
| `--seed N` | Random seed for slip and noise (try a few to see how consistent a route is) |
| `--no-game` | Goals and Loaders as obstacles only: no Scoring Objects, mechanisms, or scoring |
| `--walls` | Empty field |
| `--field FILE`, `--mechanisms FILE`, `--routes FILE` | Use other data files |
| `--profile FILE` / `--no-profile` | Drive profile from `fit-profile` (see `docs/simulator/calibration.md`) |
| `--out FILE` | Where to write the replay |

## Match vs Skills

The two follow the Game Manual (v2.1) and are set up differently:

| | Match (`"mode": "match"`) | Skills (`"mode": "skills"`) |
| --- | --- | --- |
| Time | 15 s Autonomous Period | 60 s |
| Neutral Goals | Start with a yellow/yellow Pin in each | Start empty (RSC4c) |
| Preload | Your Alliance's color/yellow Pin (SG5) | red/yellow Pin (RSC2c) |
| Match Loads | None during the Autonomous Period (SG11a) | 3 red/yellow Pins, 4 blue/yellow Pins, 7 Cups through the red Loaders (RSC4b, RSC2d) |
| Score | Red and blue Autonomous Period points (SC7: no Midfield), Autonomous Bonus, AWP progress (SC8) | RSC3: red halves in red Quadrants or the Midfield Goal, blue in blue ones, yellow when the Quadrant's Toggle is its color, +8 ending in the Midfield |
| Start check | SG1: touching the perimeter, on your side of the Autonomous Line | RSC2a: the Quadrant next to the red Alliance Station (the left one) |

Scoring follows SC2/SC3: a Pin Half scores if it's visible, meaning not inside a Goal or the opaque
half of a Cup. Yellow halves need an owner (SC5): the Quadrant's Toggle color, or for the Midfield
Goal, whoever has more robots in the Midfield at the end.

## Match Loads from your code

In Skills, add Match Loads at the moment the person loading would drop them in:

```cpp
#include "match-load.h"

matchLoad(LOAD_PIN);                              // One Pin: colored half down, yellow on top
matchLoad(LOAD_PIN_CUP, LOADER_RED_TOP);          // A Cup (opaque half up) holding a Pin whose
                                                  // colored half is inside it: only yellow shows
matchLoad(LOAD_CUP);                              // A Cup alone, opaque half up
matchLoad(LOAD_PIN, LOADER_RED_BOTTOM, PIN_RED);  // Choose the red/yellow Pin (PIN_BLUE, PIN_ANY)

int pins = matchLoadPinsLeft();   // also matchLoadRedPinsLeft(), matchLoadBluePinsLeft(), matchLoadCupsLeft()
```

- Loads go to the bottom of the Loader tube in order (about 0.3 s each). The robot takes the lowest
  one out of the bottom opening, and the next one drops down
- The default Loader is `LOADER_RED_BOTTOM`, the one nearest the audience
- `matchLoad()` returns `false`, logs why, and changes nothing if the manual doesn't allow the load:
  none of that kind left, or a match's Autonomous Period
- The replay's **Match Loads left** card shows the counts over time
- On the robot it doesn't move anything (a person loads it) but keeps the same counts, so code
  that checks `matchLoadPinsLeft()` works the same in both

## Your robot: `sim/robot-mechanisms.json`

How the simulator turns your mechanism code into physical actions. **Values marked as estimates
should be measured on the robot.**

| Section | What it sets |
| --- | --- |
| `robot` | Size and shape (rectangles in the robot's frame: x right, y forward). The back has a notch where Goals slide under the claw |
| `drive.inches_per_motor_rev` | How far the real robot moves per drive motor turn. The simulated robot moves this far while your code keeps using `wheel_distance_in`, like on the field. Remove it once `wheel_distance_in` is right |
| `lift` | The lift motor's port (the first motor of `cascade`, as a VEX port number) and inches of lift per motor degree |
| `claw` | The piston's 3-wire port, which value opens it, where it is on the robot, how far it reaches, and how close to a Goal center it must be to place |
| `toggle_roller` | The roller motor's port, how close to the wall it reaches, and how far the field Toggle turns per motor degree |

What the mechanisms do:

- **Claw:** closing grabs the nearest Scoring Object in reach at the claw's height, with everything
  stacked on it. Opening places it on a Goal or stack if it's lined up (nesting like the real
  parts), otherwise it drops to the floor. A single Pin dropped from more than 5 in tips over
- **Lift:** carries what the claw holds. Lowering it onto a Goal or stack nests the object in, so
  it can't pass through
- **Toggle roller:** turns a field Toggle while the robot's front is at that wall facing it. A Toggle
  counts as set only when it's square and nothing is touching it (SC4)

## The field data: `sim/field/override.json`

Every Field Element and Scoring Object, from the manual's Appendix A drawings: Goal positions and
heights, Pin and Cup dimensions, Toggles, Loaders, the starting layout for both modes, Match Load
counts, and point values. Values the manual doesn't give are marked "estimated".

## Reading the results

The terminal summary and the replay show:

- **Where the robot ended** and where RW thought it was (odometry error)
- **Score**, per Goal, with which Pin halves are visible
- **What happened:** grabs, placements, drops, Goals the robot bumped, Toggles changing color,
  Match Loads, and rule problems (start position, SG6 holding too much, SG7 crossing the line)

The replay's top view draws Pins from above (the inner color is the top half), Cups as gray
(opaque side up) or light (clear side up) circles, the claw as a ring (green when closed), and
the path RW thought it drove as a dashed line.

## Limitations

- Scoring Objects move without momentum. Field Elements are 2D shapes with heights, not full 3D
  physics. Held objects don't collide with Goals on the way in
- Only the lift, claw, and Toggle roller in `robot-mechanisms.json` act on the field; other motors
  just spin
- Controller inputs read as zero, and the Brain screen draws nothing
- Distance sensors see walls, Goals, Loaders, and upright Scoring Objects

## Files

| File | What it is |
| --- | --- |
| `run-sim.sh` | Builds the simulator from your code and runs it |
| `sim-main.cpp` | Options, `routes.json`, sets up the run |
| `sim-engine.cpp` | Scheduler, drive physics, sensors, recording |
| `game-sim.cpp` | The Override world: hitboxes, mechanisms, Loaders, Toggles, scoring, rule checks |
| `json-lite.h` | Reads the JSON data files |
| `vex/v5_vcs.h`, `pros/pros-sim.h` | Stand-ins for the VEX and PROS APIs |
| `viewer.html` | The replay page |
| `field/override.json`, `robot-mechanisms.json`, `routes.json` | Data (see above) |
| `web/` | Route Lab, the browser version |

## Route Lab (browser version)

Route Lab runs the same robot, field, and rules in a browser page, so you can write and tweak
routes away from this project. It's published as a private claude.ai artifact that saves each
route on its own: https://claude.ai/artifact/LW9oM43XbHqCdAFsZ4jRuR. See `sim/web/README.md` for how it works, how its robot settings are made from
`custom/src/robot-config.cpp`, and how to bring routes back into `custom/src/autonomous.cpp`.
