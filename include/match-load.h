#pragma once

// Override Skills Match Loads, called from your autonomous code at the moment a Match Load goes
// into a Loader:
//
//   matchLoad(LOAD_PIN);                        // One Pin, colored half down, yellow on top
//   matchLoad(LOAD_PIN_CUP, LOADER_RED_TOP);    // A Cup (opaque half up) holding a Pin with its
//                                               // colored half inside the Cup, so only yellow shows
//   matchLoad(LOAD_PIN, LOADER_RED_BOTTOM, PIN_RED);   // Choose the red/yellow Pin
//
// The rules come from the Override Game Manual:
//   RSC4b  Skills has 3 red/yellow Pins, 4 blue/yellow Pins and 7 Cups as Match Loads
//   RSC2d  they only go in through the red Alliance Loaders (on the left wall, audience view)
//   RSC2e  at any time during a Skills run
//   SG11a  never during a Head-to-Head Autonomous Period
//   SG11b  dropped in through the top, alone or nested together
//
// In the simulator (sh sim/run-sim.sh) the load really appears in the Loader, and the replay and
// terminal show how many are left. On the robot nothing moves (a person loads it), but the same
// counts are kept, so matchLoadPinsLeft() and the rest work the same way in both.
// matchLoad() returns false and changes nothing if the load isn't allowed or there are none left.

enum MatchLoadType {
  LOAD_PIN,      // A single Pin with yellow on top
  LOAD_PIN_CUP,  // A Pin nested in a Cup, only yellow showing
  LOAD_CUP       // A Cup alone, opaque half up
};

enum MatchLoader {
  LOADER_RED_BOTTOM,  // Red Loader nearest the audience (field y = -58.8 in)
  LOADER_RED_TOP      // Red Loader farthest from the audience (field y = +58.8 in)
};

enum MatchLoadPinColor {
  PIN_ANY,   // Whichever has more left
  PIN_RED,   // red/yellow
  PIN_BLUE   // blue/yellow
};

bool matchLoad(MatchLoadType type, MatchLoader loader = LOADER_RED_BOTTOM, MatchLoadPinColor pin = PIN_ANY);

int matchLoadPinsLeft();      // Both colors
int matchLoadRedPinsLeft();   // red/yellow
int matchLoadBluePinsLeft();  // blue/yellow
int matchLoadCupsLeft();

// Puts the counts back to a full set (e.g. before running a Skills auton again without restarting)
void resetMatchLoads();
