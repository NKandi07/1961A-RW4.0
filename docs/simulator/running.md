# Running the Simulator

Run your autons on a computer and watch a replay, no robot needed. The simulator runs your real RW code with a simulated robot, sensors, and Override field, and writes a replay page showing where the robot really went next to where RW thought it was.

<div class="rw-replay" data-src="../../replays/Path-Example.html" data-title="Path Example"></div>

## One-time setup: install a C++ compiler

=== "macOS"

    Open Terminal and run:

    ```bash
    xcode-select --install
    ```

=== "Windows"

    The simulator runs in WSL (Linux inside Windows). Some school laptops block WSL.

    1. Open PowerShell as administrator, run this, and restart:

        ```
        wsl --install
        ```

    2. Finish the Ubuntu setup that opens
    3. In VS Code's terminal, type `wsl`. The terminal is now Linux, still in your project folder
    4. Run:

    ```bash
    sudo apt update && sudo apt install -y g++
    ```

=== "Linux"

    Install `g++`, e.g.:

    ```bash
    sudo apt install g++
    ```

## Run an auton

From the project folder (on Windows, type `wsl` in VS Code's terminal first):

```bash
sh sim/run-sim.sh "Async Example"
```

Use the name you gave `addAuton()`. To list them:

```bash
sh sim/run-sim.sh --list
```

It builds your current code (everything in `src/` and `custom/`, minus `src/vexcode/main.cpp`), runs `runPreAutonomous()` and then your auton on a simulated robot, and writes a replay such as `sim/out/Async-Example.html`. In a PROS project it builds your `src/` files and runs `initialize()` and `autonomous()` instead (see [Using PROS](../getting-started/pros.md#simulator)).

Open the replay in any browser to play it back. In VS Code, right-click it and choose **Reveal in Finder** or **Reveal in File Explorer**, then double-click it. It shows the field from above or in 3D (the 3D view loads three.js, so it needs an internet connection), the path the robot really drove, the path RW thought it drove, the error between them, the Pins and Cups as they move, the score, and a list of what happened (grabs, placements, bumps, rule problems) that you can click to jump to. The terminal prints the same summary.

## Options

| Option | What it does |
| --- | --- |
| `--list` | List the autons added with `addAuton()` |
| `--start X,Y,HEADING` | Where the robot starts, in field-centered inches and compass degrees (default `-35,-60,0`). Use the same spot your auton assumes |
| `--time SECONDS` | Stop after this long (default 15; use 60 for skills) |
| `--ideal` | No wheel slip, IMU error, or sensor noise |
| `--mode match` / `--mode skills` | A Head-to-Head Autonomous Period (15 s, Head-to-Head field setup) or a Skills run (60 s, Skills setup and scoring). See [The Override game](#the-override-game) |
| `--alliance red` / `blue` | Your Alliance in match mode (default red) |
| `--no-game` | Override's goals and loaders as obstacles only: no Scoring Objects, mechanisms, or scoring |
| `--walls` | Empty field without Override's goals, loaders, and stacks |
| `--size INCHES`, `--seed N`, `--out FILE` | Field size, random seed, and where to write the replay |

## What it simulates

- **Robot:** your drive (tank, X-drive, mecanum or H-drive) with the measurements in `robot-config.cpp` (`rw-config.cpp` on PROS), with motor lag, wheel slip, turning scrub, and sideways skid. To match your robot exactly, [calibrate it](calibration.md)
- **Walls:** the robot stops at the perimeter but its wheels keep spinning, so odometry drifts like it does on a real field
- **Sensors:**
    - IMU with a small scale error and drift
    - tracking wheels
    - the four reset distance sensors, which update every 33 ms, lag about 40 ms, and see the walls, goals, loaders, and stacks
- **Code:** all of your code runs unchanged, including threads, `wait()`, MCL, and the auton selector

## The Override game

The simulator plays Override as the Game Manual (v2.1) sets it up. The field comes from `sim/field/override.json`, which has every Field Element and Scoring Object from the manual's Appendix A drawings, with values the manual doesn't dimension marked as estimates.

- **Hitboxes:** the robot is the shape in `sim/robot-mechanisms.json`. Walls, Goals, and Loaders stop it. It pushes Pins and Cups out of its way, and they stop it once they're jammed against something
- **Mechanisms:** `sim/robot-mechanisms.json` says which of your devices are a lift, a claw, and a Toggle roller, and how they move Scoring Objects. The claw grabs what's in reach when its piston closes and carries it at the lift's height. Opening it over a Goal or stack places the object, nesting it like the real ones. Lowering onto a Goal nests the object in it. Anything else drops to the floor
- **Toggles** turn when the roller spins against them, and count as set only when they're square and not touched (SC4)
- **Scoring** follows SC1 to SC8 in match mode, with your Alliance's Autonomous Period score, the Autonomous Bonus, and Autonomous Win Point progress. Skills follows RSC3, with Midfield points at the end
- **Rules it checks:** starting position (SG1, and RSC2a in Skills), crossing the Autonomous Line (SG7), and holding more than one Pin or Cup (SG6). Problems show in the terminal and the replay

The two modes are set up differently:

| | Match (`--mode match`) | Skills (`--mode skills`) |
| --- | --- | --- |
| Time | 15 s Autonomous Period | 60 s |
| Neutral Goals | Start with a yellow/yellow Pin (Head-to-Head layout) | Start empty (RSC4c) |
| Preload | Your Alliance's color/yellow Pin | red/yellow Pin (RSC2c) |
| Match Loads | None (SG11a) | 3 red/yellow Pins, 4 blue/yellow Pins, 7 Cups, red Loaders only (RSC4b, RSC2d) |
| Score | Red and blue Autonomous Period points, AWP progress | Skills points, including ending in the Midfield |

### Match Loads

In Skills, put Match Loads in a Loader from your auton at the moment the person loading them would:

```cpp
#include "match-load.h"

matchLoad(LOAD_PIN);                       // One Pin, colored half down, yellow on top
matchLoad(LOAD_PIN_CUP, LOADER_RED_TOP);   // A Cup (opaque half up) with a Pin's colored half inside it: only yellow shows
matchLoad(LOAD_PIN, LOADER_RED_BOTTOM, PIN_RED);   // Pick the red/yellow Pin
int left = matchLoadPinsLeft();            // Also matchLoadRedPinsLeft(), matchLoadBluePinsLeft(), matchLoadCupsLeft()
```

Loads drop to the bottom of the Loader in order, and the robot takes the lowest one out of the bottom opening. `matchLoad()` returns false and logs why if the manual doesn't allow it: none left, a blue Loader, or a match's Autonomous Period. The replay shows how many are left as the run goes. On the robot it doesn't move anything (a person loads them), but it keeps the same counts.

### Per-auton settings

`sim/routes.json` gives each auton (by its `addAuton()` name) its start, mode, Alliance, and time, so you don't have to type them every run:

```json
{
  "Skills for South": { "mode": "skills", "start": [-63.9, -1.0, 270] },
  "Side for South": { "mode": "match", "alliance": "red", "start": [-0.5, -63.9, 180] }
}
```

Command-line options override it.

### Your robot

Measure your robot and set `sim/robot-mechanisms.json`: its shape, the lift's motor port and inches per motor degree, the claw's piston port and position, and the roller's ratio. If the robot really moves a different distance per drive motor turn than `wheel_distance_in` says, set `"drive": { "inches_per_motor_rev": ... }` there: the simulated robot moves that far while your code keeps its own number, just like on the field.

## Limitations

- Scoring Objects move without momentum, and Field Elements are 2D shapes with heights, not full 3D physics
- Mechanisms other than the lift, claw, and Toggle roller in `sim/robot-mechanisms.json` just spin. Controller inputs read as zero, and the Brain screen draws nothing
- The SD card is the folder `sim/out/sdcard`. The Drive Calibration auton saves its log there if you give it time: `--time 20`
- Distance sensors other than the four reset sensors read "nothing detected"

If your code uses a VEX or PROS function the simulator doesn't have yet, the build error names it. Add it to `sim/vex/v5_vcs.h` (`sim/pros/pros-sim.h` on PROS), or ask on [Discord](https://discord.gg/9FHyyFe22p).
