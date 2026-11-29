// Override Skills Match Loads (see include/match-load.h)
#include "match-load.h"

#include <cstdio>

#ifdef RW_SIM
// The simulator's game world (sim/game-sim.cpp) checks the rules, places the load in the Loader and
// keeps the counts
namespace rwsim {
namespace game {
bool insertMatchLoad(int loader_slot, int type, int pin_color);
int matchLoadsLeft(int kind);
}  // namespace game
}  // namespace rwsim

bool matchLoad(MatchLoadType type, MatchLoader loader, MatchLoadPinColor pin) {
  return rwsim::game::insertMatchLoad((int)loader, (int)type, (int)pin);
}
int matchLoadRedPinsLeft() { return rwsim::game::matchLoadsLeft(0); }
int matchLoadBluePinsLeft() { return rwsim::game::matchLoadsLeft(1); }
int matchLoadCupsLeft() { return rwsim::game::matchLoadsLeft(2); }
void resetMatchLoads() {}

#else
// On the robot: count what the code has asked a person to load (RSC4b)
namespace {
int red_pins = 3, blue_pins = 4, cups = 7;
}

bool matchLoad(MatchLoadType type, MatchLoader loader, MatchLoadPinColor pin) {
  (void)loader;
  bool needs_pin = type != LOAD_CUP, needs_cup = type != LOAD_PIN;
  int* from = nullptr;
  if (needs_pin) {
    if (pin == PIN_RED) from = red_pins > 0 ? &red_pins : nullptr;
    else if (pin == PIN_BLUE) from = blue_pins > 0 ? &blue_pins : nullptr;
    else from = blue_pins > red_pins ? &blue_pins : (red_pins > 0 ? &red_pins : nullptr);
    if (!from) { std::printf("matchLoad: no Pins of that color left\n"); return false; }
  }
  if (needs_cup && cups <= 0) { std::printf("matchLoad: no Cups left\n"); return false; }
  if (from) (*from)--;
  if (needs_cup) cups--;
  return true;
}
int matchLoadRedPinsLeft() { return red_pins; }
int matchLoadBluePinsLeft() { return blue_pins; }
int matchLoadCupsLeft() { return cups; }
void resetMatchLoads() { red_pins = 3; blue_pins = 4; cups = 7; }
#endif

int matchLoadPinsLeft() { return matchLoadRedPinsLeft() + matchLoadBluePinsLeft(); }
