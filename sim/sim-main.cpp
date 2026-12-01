// RW-Template simulator: runs your autonomous routines on a simulated robot and field and
// writes an HTML replay. Run it with: sh sim/run-sim.sh "Auton Name"   (see the docs)
#ifdef RW_SIM_PROS
// A PROS project (sim/run-sim.sh builds it with the stand-in PROS API in sim/pros/pros-sim.h)
#include "main.h"
#include "rw/api.h"
#else
#include "vex.h"
#include "motor-control.h"
#include "../custom/include/user.h"
#endif
#include "sim-engine.h"
#include "game-sim.h"
#include "json-lite.h"

#include <algorithm>
#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>

#ifndef RW_SIM_PROS
// Normally defined in src/vexcode/main.cpp, which the simulator replaces
vex::competition Competition;
#endif

// Auton selector internals (src/auton-selector.cpp)
extern const char* auton_names[];
extern int auton_count;
extern int selected_auton;

// The motors from useHolonomicDrive() and useHDrive() (src/vexcode/hardware.cpp, or rw/hardware.cpp on PROS), or nullptr
#ifdef RW_SIM_PROS
pros::Motor* holonomicMotor(int index);
pros::Motor* hDriveMotor();
#else
vex::motor* holonomicMotor(int index);
vex::motor* hDriveMotor();
#endif

namespace {

// How the robot's code starts. PROS runs initialize() and autonomous() in src/main.cpp; on VEXcode,
// src/vexcode/main.cpp calls runPreAutonomous() and runAutonomous() in custom/src/user.cpp
#ifdef RW_SIM_PROS
const char* auton_function = "autonomous";
void startRobot() { initialize(); }
void runAuton() { autonomous(); }
void waitMsec(int msec) { pros::delay(msec); }
#else
const char* auton_function = "runAutonomous";
void startRobot() { runPreAutonomous(); }
void runAuton() { runAutonomous(); }
void waitMsec(int msec) { vex::wait(msec, vex::msec); }
#endif

struct Options {
  std::string auton;
  std::string profile = "sim/robot-profile.txt";
  bool use_profile = true;
  std::string viewer = "sim/viewer.html";
  std::string output;
  rwsim::WorldSetup world;
  double robot_size = 15;
  bool list = false;
  // The Override game (sim/game-sim.cpp)
  rwsim::game::Config game;
  bool game_enabled = true;
  std::string routes = "sim/routes.json";
  // Which options were given, so sim/routes.json doesn't override them
  bool set_start = false, set_time = false, set_mode = false, set_alliance = false, set_size = false;
};

void usage() {
  std::printf(
    "Usage: sh sim/run-sim.sh [auton name] [options]\n"
    "  --list                 List the autons added with addAuton()\n"
    "  --start X,Y,HEADING    Where the robot starts (field-centered inches, compass degrees)\n"
    "  --time SECONDS         Stop after this long (default 15, use 60 for skills)\n"
    "  --ideal                No wheel slip, IMU error, or sensor noise\n"
    "  --walls                Empty field (no Override goals, loaders, or stacks)\n"
    "  --size INCHES          Robot size for wall collisions (default 15)\n"
    "  --seed N               Random seed for slip and noise\n"
    "  --mode match|skills    Head-to-Head Autonomous Period (15 s) or a Skills run (60 s, Skills field setup)\n"
    "  --alliance red|blue    Alliance color in match mode (default red)\n"
    "  --no-game              No Scoring Objects, mechanisms or scoring (obstacle-only Override field)\n"
    "  --field FILE           Field data (default sim/field/override.json)\n"
    "  --mechanisms FILE      Robot mechanisms (default sim/robot-mechanisms.json)\n"
    "  --routes FILE          Per-auton start, mode and Match Loads (default sim/routes.json)\n"
    "  --profile FILE         Robot profile from fit-profile (default sim/robot-profile.txt if it exists)\n"
    "  --no-profile          Ignore the robot profile and use the default robot\n"
    "  --out FILE             Where to write the replay\n");
}

bool parseStart(const char* text, rwsim::WorldSetup& world) {
  return std::sscanf(text, "%lf,%lf,%lf", &world.start_x, &world.start_y, &world.start_heading_deg) == 3;
}

Options parse(int argc, char** argv) {
  Options opt;
  for (int i = 1; i < argc; i++) {
    std::string arg = argv[i];
    auto next = [&](const char* name) -> const char* {
      if (i + 1 >= argc) { std::fprintf(stderr, "%s needs a value\n", name); std::exit(1); }
      return argv[++i];
    };
    if (arg == "--list") opt.list = true;
    else if (arg == "--start") { if (!parseStart(next("--start"), opt.world)) { std::fprintf(stderr, "--start needs X,Y,HEADING\n"); std::exit(1); } opt.set_start = true; }
    else if (arg == "--time") { opt.world.time_limit_s = std::atof(next("--time")); opt.set_time = true; }
    else if (arg == "--mode") { opt.game.mode = next("--mode"); opt.set_mode = true; }
    else if (arg == "--alliance") { opt.game.alliance = next("--alliance"); opt.set_alliance = true; }
    else if (arg == "--no-game") opt.game_enabled = false;
    else if (arg == "--field") opt.game.field_path = next("--field");
    else if (arg == "--mechanisms") opt.game.mechanisms_path = next("--mechanisms");
    else if (arg == "--routes") opt.routes = next("--routes");
    else if (arg == "--ideal") opt.world.realistic = false;
    else if (arg == "--walls") opt.world.override_field = false;
    else if (arg == "--size") { opt.robot_size = std::atof(next("--size")); opt.set_size = true; }
    else if (arg == "--seed") opt.world.seed = (unsigned)std::atoi(next("--seed"));
    else if (arg == "--out") opt.output = next("--out");
    else if (arg == "--profile") opt.profile = next("--profile");
    else if (arg == "--no-profile") opt.use_profile = false;
    else if (arg == "--viewer") opt.viewer = next("--viewer");
    else if (arg == "--help" || arg == "-h") { usage(); std::exit(0); }
    else if (!arg.empty() && arg[0] == '-') { std::fprintf(stderr, "Unknown option %s\n", arg.c_str()); usage(); std::exit(1); }
    else opt.auton = arg;
  }
  return opt;
}

std::string fileName(const std::string& name) {
  std::string out;
  for (char c : name) out += (std::isalnum((unsigned char)c) ? c : '-');
  return out.empty() ? "auton" : out;
}

// Start pose, mode and time saved for this auton in sim/routes.json
void applyRoute(const std::string& name, Options& opt) {
  rwsim::json::Value routes;
  std::string err;
  std::FILE* exists = std::fopen(opt.routes.c_str(), "r");
  if (!exists) return;
  std::fclose(exists);
  if (!rwsim::json::loadFile(opt.routes, routes, err)) { std::fprintf(stderr, "Ignoring %s: %s\n", opt.routes.c_str(), err.c_str()); return; }
  const rwsim::json::Value& r = routes[name];
  if (!r.isObject()) return;
  // "start": { "x": ..., "y": ..., "heading": ... } (or [x, y, heading])
  const rwsim::json::Value& start = r["start"];
  if (!opt.set_start && start.isObject()) {
    opt.world.start_x = start["x"].num(opt.world.start_x);
    opt.world.start_y = start["y"].num(opt.world.start_y);
    opt.world.start_heading_deg = start["heading"].num(opt.world.start_heading_deg);
  } else if (!opt.set_start && start.size() == 3) {
    opt.world.start_x = start[0].num();
    opt.world.start_y = start[1].num();
    opt.world.start_heading_deg = start[2].num();
  }
  if (!opt.set_mode && r.has("mode")) opt.game.mode = r["mode"].str();
  if (!opt.set_alliance && r.has("alliance")) opt.game.alliance = r["alliance"].str();
  if (!opt.set_time && r.has("time")) { opt.world.time_limit_s = r["time"].num(); opt.set_time = true; }
}

}  // namespace

int main(int argc, char** argv) {
  Options opt = parse(argc, argv);
  rwsim::adoptMainThread();

  // The simulated robot comes from custom/src/robot-config.cpp
  rwsim::RobotSetup robot;
  robot.left_ports = left_chassis.simPorts();
  robot.right_ports = right_chassis.simPorts();
  robot.track_width_in = distance_between_wheels;
  robot.inches_per_motor_rev = wheel_distance_in;
  robot.robot_size_in = opt.robot_size;
  if (using_horizontal_tracker) {
    robot.horizontal_tracker_port = horizontal_tracker.index();
    robot.horizontal_offset_in = horizontal_tracker_dist_from_center;
    robot.horizontal_diameter_in = horizontal_tracker_diameter;
  }
  if (using_vertical_tracker) {
    robot.vertical_tracker_port = vertical_tracker.index();
    robot.vertical_offset_in = vertical_tracker_dist_from_center;
    robot.vertical_diameter_in = vertical_tracker_diameter;
  }
  robot.distance_sensors = {
    {front_sensor.index(), front_sensor_offsetX, front_sensor_offsetY, 0},
    {right_sensor.index(), right_sensor_offsetX, right_sensor_offsetY, 90},
    {back_sensor.index(), back_sensor_offsetX, back_sensor_offsetY, 180},
    {left_sensor.index(), left_sensor_offsetX, left_sensor_offsetY, 270},
  };

  // A fitted robot profile, if there is one (otherwise a typical drive for these motors and wheels)
  bool from_profile = opt.use_profile && rwsim::loadDriveModel(opt.profile.c_str(), robot.drive);
  robot.drive_from_profile = from_profile;

  rwsim::BeliefSource belief;
  belief.x = &x_pos;
  belief.y = &y_pos;
  belief.heading = getInertialHeading;
  belief.motion_running = &motion_running;
  belief.mcl_running = &mcl_running;
  belief.mcl_x = &mcl_x;
  belief.mcl_y = &mcl_y;

  // The Override game: Scoring Objects, mechanisms and scoring (sim/game-sim.cpp)
  if (!opt.auton.empty()) applyRoute(opt.auton, opt);
  if (opt.game.mode != "match" && opt.game.mode != "skills") { std::fprintf(stderr, "--mode must be match or skills\n"); std::exit(1); }
  if (opt.game.alliance != "red" && opt.game.alliance != "blue") { std::fprintf(stderr, "--alliance must be red or blue\n"); std::exit(1); }
  if (opt.game.mode == "skills" && !opt.set_time) opt.world.time_limit_s = 60;
  bool game_on = opt.game_enabled && opt.world.override_field && !opt.list;
  if (game_on && !std::ifstream(opt.game.field_path)) {
    std::printf("No %s, so the field has walls and obstacles but no Scoring Objects or scoring\n", opt.game.field_path.c_str());
    game_on = false;
  }
  if (game_on) {
    std::string err;
    if (!rwsim::game::load(opt.game, err)) { std::fprintf(stderr, "Can't load the Override game: %s\n", err.c_str()); std::exit(1); }
    if (!opt.set_size) robot.robot_size_in = std::max(rwsim::game::robotLength(), rwsim::game::robotWidth());
    // How far the real robot moves per drive motor turn, if it differs from wheel_distance_in
    if (rwsim::game::driveInchesPerRev() > 0 || rwsim::game::driveTravelScale() != 1) {
      robot.inches_per_motor_rev = rwsim::game::driveInchesPerRev() > 0 ? rwsim::game::driveInchesPerRev()
                                                                         : wheel_distance_in * rwsim::game::driveTravelScale();
      std::printf("Drive: the robot moves %.2f in per motor turn (sim/robot-mechanisms.json); the code's wheel_distance_in is %.2f\n",
                  robot.inches_per_motor_rev, wheel_distance_in);
    }
  }
  rwsim::setup(robot, opt.world, belief);
  if (game_on) {
    // Mechanism speeds (robot-mechanisms.json motor_rpm), set on every motor in each one's group
    rwsim::game::MechPorts mp = rwsim::game::mechPorts();
    rwsim::setMechanismRpm(mp.lift_port, rwsim::game::liftMotorRpm());
    rwsim::setMechanismRpm(mp.roller_port, rwsim::game::rollerMotorRpm());
  }

  // Pre-autonomous: runPreAutonomous() calibrates the IMU and starts odometry and the selector
  startRobot();

  // A holonomic drive or H-drive, if runPreAutonomous() set one up
  std::string drive_type = "tank drive";
  double strafe_ratio = (strafe_distance_in > 0 ? strafe_distance_in : wheel_distance_in) / wheel_distance_in;
  if (holonomicMotor(0)) {
    std::vector<int32_t> corners;
    for (int i = 0; i < 4; i++) corners.push_back(holonomicMotor(i)->index());
    rwsim::useHolonomicDrive(corners, strafe_ratio);
    drive_type = "holonomic drive";
  }
  if (hDriveMotor()) {
    rwsim::useStrafeWheel(hDriveMotor()->index(), strafe_ratio);
    drive_type = "H-drive";
  }

  if (opt.list || (auton_count == 0 && !opt.auton.empty())) {
    if (auton_count == 0) std::printf("No autons were added with addAuton(), so %s() decides what runs.\n", auton_function);
    for (int i = 0; i < auton_count; i++) std::printf("  %s\n", auton_names[i]);
    std::fflush(stdout);
    std::_Exit(opt.list ? 0 : 1);
  }

  // Pick the routine like tapping it on the selector
  std::string name = opt.auton;
  if (auton_count > 0) {
    if (!name.empty()) {
      int found = -1;
      for (int i = 0; i < auton_count; i++) if (name == auton_names[i]) found = i;
      if (found < 0) {
        std::fprintf(stderr, "No auton named \"%s\". Added autons:\n", name.c_str());
        for (int i = 0; i < auton_count; i++) std::fprintf(stderr, "  %s\n", auton_names[i]);
        std::_Exit(1);
      }
      selected_auton = found;
    }
    name = auton_names[selected_auton];
  } else if (name.empty()) {
    name = auton_function;
  }

  std::string output = opt.output.empty() ? "sim/out/" + fileName(name) + ".html" : opt.output;
  std::printf("Simulating \"%s\" from x %.1f, y %.1f, heading %.1f (%s, %s field, %.0f s limit)\n", name.c_str(),
              opt.world.start_x, opt.world.start_y, opt.world.start_heading_deg,
              opt.world.realistic ? "realistic" : "ideal", opt.world.override_field ? "Override" : "empty",
              opt.world.time_limit_s);
  std::printf("Robot: %s, %s\n", drive_type.c_str(), from_profile ? ("fitted profile " + opt.profile).c_str() : "default drive (no robot profile)");
  if (game_on) std::printf("Game: %s, %s Alliance, mechanisms from %s\n", opt.game.mode == "skills" ? "Skills run" : "Head-to-Head Autonomous Period",
                           opt.game.mode == "skills" ? "red" : opt.game.alliance.c_str(), opt.game.mechanisms_path.c_str());
  std::fflush(stdout);

  rwsim::startRecording(name, opt.viewer, output);
  rwsim::setCompetition(true, true);
  runAuton();
  // Keep watching a moment so the replay shows the robot settle
  waitMsec(1000);
  rwsim::finishRun("auton finished");
}
