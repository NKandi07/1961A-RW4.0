// RW-Template simulator: the Override game world. Field Elements and Scoring Objects with
// physical hitboxes, the robot's shape and mechanisms (lift, claw, Toggle roller), and scoring.
// Data comes from sim/field/override.json and sim/robot-mechanisms.json.
//
// sim-engine.cpp drives it: every 1 msec physics step it calls resolveRobot() after moving the
// robot, then step() with the mechanism inputs. Recording and scoring are read at the end.
// The browser version of the simulator (sim/web/) mirrors this file, so keep the two in sync.
#pragma once
#include <cstdint>
#include <string>
#include <vector>

namespace rwsim {
namespace game {

struct Config {
  std::string field_path = "sim/field/override.json";
  std::string mechanisms_path = "sim/robot-mechanisms.json";
  std::string mode = "match";      // "match" (15 s autonomous) or "skills"
  std::string alliance = "red";
};

// A rectangle on the robot (inches, robot frame: +x right, +y forward)
struct Rect { double x0, y0, x1, y1; };

// What the mechanisms are doing this step
struct MechInputs {
  double lift_motor_deg = 0;    // Lift motor's travel since the start (motor degrees)
  bool claw_open = false;
  double roller_motor_deg = 0;  // Toggle roller motor's travel since the start
};

// Ports the engine should read for MechInputs (-1 = none)
struct MechPorts {
  int32_t lift_port = -1;
  int32_t claw_port = -1;       // 3-wire port index (A = 0)
  bool claw_open_when = true;
  int32_t roller_port = -1;
};

bool load(const Config& config, std::string& error);
bool active();
MechPorts mechPorts();
double fieldHalf();
const std::vector<Rect>& robotShape();
double robotLength();
double robotWidth();
// Real travel per drive motor turn from sim/robot-mechanisms.json, or 0 to trust wheel_distance_in
double driveInchesPerRev();
// Real inches driven per inch the code commands (sim/robot-mechanisms.json drive.travel_scale, default 1)
double driveTravelScale();
// Mechanism motor speeds from robot-mechanisms.json (motor_rpm), or 0 for the cartridge's own
double liftMotorRpm();
// The period is over: motors off, the cascade falls (what it sets down on a Goal or stack is placed)
void endPeriod();
double rollerMotorRpm();

// Puts the robot at its start (and its Preload in the claw)
void start(double x, double y, double heading_rad);
// Pushes the robot out of walls, Field Elements and Scoring Objects it can't move.
// x, y are the robot's new position; returns true if anything blocked it
bool resolveRobot(double& x, double& y, double heading_rad);
// Heading change (rad) that squares the robot up on a wall it's pushing into at an angle
double wallAlign(double x, double y, double h, double blocked_speed, double dt);
// Mechanisms, Scoring Objects being pushed, Loaders and Toggles
void step(double now_ms, double x, double y, double heading_rad, const MechInputs& in);

// Match Loads from the robot code (include/match-load.h, src/match-load.cpp). loader_slot indexes
// match_loads.skills.loaders in the field file; type 0 = Pin, 1 = Pin in a Cup, 2 = Cup;
// pin_color 0 = either, 1 = red/yellow, 2 = blue/yellow. Returns false (and logs why) if the
// manual doesn't allow it. matchLoadsLeft: kind 0 = red/yellow Pins, 1 = blue/yellow Pins, 2 = Cups
bool insertMatchLoad(int loader_slot, int type, int pin_color);
int matchLoadsLeft(int kind);

// Distance sensor ray against Field Elements and upright Scoring Objects. Returns the hit
// distance if closer than best, otherwise best
double castRay(double sx, double sy, double bx, double by, double best);

// Recording: called every recorded sample
void recordSample(int sample_index, double t_s);
// Replay data for the viewer (JSON object text)
std::string replayJson();
// Score text for the terminal
std::string scoreSummary();
// Lift height (inches) and claw state for the samples
double liftHeight();
bool clawClosed();

}  // namespace game
}  // namespace rwsim
