#include "vex.h"

using namespace vex;
using signature = vision::signature;
using code = vision::code;

// A global instance of brain used for printing to the V5 Brain screen
brain  Brain;

// VEXcode device constructors
controller controller_1 = controller(primary);

// IMPORTANT: Remember to modify the example motors according to the guide. 
// Also remember to add respective device declarations to custom/include/robot-config.h
// Format: motor(port, gearSetting, reversed)
// gearSetting is one of the following: ratio36_1(red), ratio18_1(green), ratio6_1(blue)
// all chassis motors should be reversed appropriately so that they spin vertical when given a positive voltage input
// such as driveChassis(12, 12)
// Override (2026-27) rule R11 caps drivetrain motors at 55W total, e.g. 4 x 11W, 5 x 11W, or 4 x 11W + 2 x 5.5W.
// Drive encoder readings come from the FIRST motor in each motor_group, so with mixed motors
// list an 11W motor first and set wheel_distance_in for that motor's gearing.
// Drive: all 6:1 (600 rpm). Chassis 1 is listed first in each group, so the drive encoders read it
motor left_chassis_1 = motor(PORT9, ratio6_1, true);
motor left_chassis_2 = motor(PORT16, ratio6_1, true);
motor_group left_chassis = motor_group(left_chassis_1, left_chassis_2);
motor right_chassis_1 = motor(PORT3, ratio6_1, false);
motor right_chassis_2 = motor(PORT14, ratio6_1, false);
motor_group right_chassis = motor_group(right_chassis_1, right_chassis_2);
// Cascade lift: ports 1 and 2, 18:1 (R1 up, R2 down in driver control)
motor cascade_1 = motor(PORT1, ratio18_1, true);
motor cascade_2 = motor(PORT2, ratio18_1, false);
// Port 2 first: a motor_group reads its position from its first motor, and port 1's reading doesn't come through
motor_group cascade = motor_group(cascade_2, cascade_1);
// Toggle flaps: port 10, 18:1, on a ratchet (L1 flips Toggles; R1 / R2 spin it the other way)
motor toggle_motor = motor(PORT10, ratio18_1, true);
motor_group toggle = motor_group(toggle_motor);
// Claw: port 8, 6:1 (600 rpm). On (spinning forward) grabs and holds, off lets go: setClaw(true / false)
// in custom/src/user.cpp, and A toggles it in driver control. If "on" spins the wrong way, flip false to true
motor claw_motor = motor(PORT8, ratio6_1, false);
// X-drive, mecanum or H-drive: see the docs (Guide > Drive Types) for the motors to make here and
// the line to add to runPreAutonomous() in custom/src/user.cpp

inertial inertial_sensor = inertial(PORT4);
optical example_optical_sensor = optical(PORT5);
distance example_distance_sensor = distance(PORT6);
digital_out example_piston = digital_out(Brain.ThreeWirePort.C);
digital_out toggle_piston = digital_out(Brain.ThreeWirePort.A);


// Format is rotation(port, reversed)
// just set these to random ports if you don't use tracking wheels
rotation horizontal_tracker = rotation(PORT19, false);
rotation vertical_tracker = rotation(PORT20, false);

// Distance reset sensors
// Set these to random ports if you are not using distance resets
// (left and back moved off 14 and 16, which are drive motors now)
distance front_sensor = distance(PORT13);
distance left_sensor = distance(PORT17);
distance right_sensor = distance(PORT15);
distance back_sensor = distance(PORT18);

// ============================================================================
// USER-CONFIGURABLE PARAMETERS (CHANGE BEFORE USING THIS TEMPLATE)
// ============================================================================

// Cascade driver-control limits, in motor degrees (keep minimum <= maximum), as read by the port 2 motor.
// 0 is all the way down (the Down arrow lowers it exactly to 0)
double cascade_min_height = -10000;
double cascade_max_height = 10000;

// The claw's state when the program starts: true = on (spinning, holding the preload), false = off.
// Autonomous starts with the claw this way; driver control keeps whatever state the claw is in
bool claw_starts_on = true;

// Distance between the middles of the left and right wheels of the drive (in inches)
// (mecanum: plus the distance between the front and back wheels, see the docs: Guide > Drive Types)
double distance_between_wheels = 9.75;

// motor to wheel gear ratio * wheel diameter (in inches) * pi
// (X-drive: also * 0.707, see the docs: Guide > Drive Types)
double wheel_distance_in = (36.0 / 48.0) * 3.17 * M_PI;

// PID Constants for movement
// distance_* : Linear PID for straight driving
// turn_*     : PID for turning in place
// heading_correction_* : PID for heading correction during linear movement
double distance_kp = 1.1, distance_ki = 0.15, distance_kd = 8;
double turn_kp = 0.785, turn_ki = 0, turn_kd = 5;
double heading_correction_kp = 0.25, heading_correction_ki = 0, heading_correction_kd = 3;
double cascade_kp = 0.1, cascade_ki = 0, cascade_kd = 0.5;

// Enable or disable the use of tracking wheels
bool using_horizontal_tracker = true;  // Set to true if a horizontal tracking wheel is installed and used for odometry
bool using_vertical_tracker = true;   // Set to true if a vertical tracking wheel is installed and used for odometry

// IGNORE THESE IF YOU ARE NOT USING TRACKING WHEELS
// These comments are in the perspective of a top down view of the robot when the robot is facing vertical
// Vertical distance from the center of the bot to the horizontal tracking wheel (in inches, positive is when the wheel is behind the center)
double horizontal_tracker_dist_from_center = 2.5;
// Horizontal distance from the center of the bot to the vertical tracking wheel (in inches, positive is when the wheel is to the right of the center)
double vertical_tracker_dist_from_center = .5;
double horizontal_tracker_diameter = 2; // Diameter of the horizontal tracker wheel (in inches)
double vertical_tracker_diameter = 2; // Diameter of the vertical tracker wheel (in inches)

// Distance Reset setup
// If you are not using all four distance sensors, just set the unused ones to 0
// If you are not using distance resets these values will be ignored
// Add your sensor offsets here (where the sensor's face is, relative to the robot's center)
// If a sensor is dead-center but 6.5" forward relative to the robot's center:
// double front_sensor_offsetX = 0.0; 
// double front_sensor_offsetY = 6.5;
// For the X offset, a negative value indicates that the sensor is located on the left side of the robot, while a positive value indicates that it is on the right side. 

double front_sensor_offsetX = 0.0; 
double front_sensor_offsetY = 0.0;

double left_sensor_offsetX = 0.0; 
double left_sensor_offsetY = 0.0;

double right_sensor_offsetX = 0.0;
double right_sensor_offsetY = 0.0;

double back_sensor_offsetX = 0.0;
double back_sensor_offsetY = 0.0;

// ============================================================================
// ADVANCED TUNING (OPTIONAL)
// ============================================================================

bool heading_correction = true; // Use heading correction when the bot is stationary

// Set to true for more accuracy and smoothness, false for more speed
bool dir_change_start = true;   // Less accel/decel due to expecting direction change at start of movement
bool dir_change_end = true;     // Less accel/decel due to expecting direction change at end of movement

double min_output = 10; // Minimum output voltage to motors while chaining movements

// Maximum allowed change in voltage output per 10 msec during movement
double max_slew_accel_fwd = 24;
double max_slew_decel_fwd = 24;
double max_slew_accel_rev = 24;
double max_slew_decel_rev = 24;

// Prevents too much slipping during boomerang movements
// Decrease if there is too much drifting and inconsistency during boomerang
// Increase for more speed during boomerang
double chase_power = 2;

// ============================================================================
// NEWER SETTINGS (OPTIONAL)
// Every setting here works at its default. Change one only when you use the feature it's for.
// These also have defaults in the core files, so custom folders without them still build.
// ============================================================================

// Multiplies the IMU heading. Many V5 IMUs read a little off over full turns (e.g. 357 for 360).
// Find yours with measureImuScale(), 1.0 = no correction
double imu_scale = 1.0;

// End a motion early once the robot has been stuck (not moving or turning) for this long, in msec.
// Saves time if the robot gets caught on something. 0 = off.
// Leave it off for moves meant to push into something until they time out. 350 or more avoids false exits.
double stall_exit_msec = 0;

// Distance resets: skip readings where the beam hits the wall at a steeper angle than this (degrees).
// The sensor's beam is a cone about 12 degrees wide on each side, so steep readings get less exact
double distance_reset_max_angle = 30;
// Distance resets: skip readings that would move the position more than this (inches, 0 = off).
// 6-10 helps ignore other robots and game elements in front of the wall
double distance_reset_max_jump = 0;
// Distance resets: skip readings that hit the wall this close to a corner (inches, 0 = off).
// For Override, about 18 keeps the corner loaders out of the readings
double distance_reset_corner_margin = 0;

// MCL (see startMcl() in custom/src/user.cpp): particle count (more = smoother but slower, up to 1000),
// longest distance reading it trusts (inches), and how far behind the distance sensor readings are (msec).
// If the position lags while driving toward or away from a wall, adjust the delay.
// The selector screen shows how long each MCL update takes; lower the particle count if it's more than a few msec
int mcl_particles = 200;
double mcl_max_range = 60;
double distance_sensor_delay_msec = 40;

// Multiplies every distance sensor reading (resets and MCL). V5 distance sensors often read 1-3% long.
// To measure yours: put the robot a tape-measured distance from a wall (2-4 ft), then use
// (measured distance) / (what the sensor reads). 1.0 = no correction
double distance_sensor_scale = 1.0;

// Motion profiles and path following (driveProfiled, turnProfiled, followPath, followPathRamsete).
// These use a model of your drive: drive_kS = volts to start moving, drive_kV = volts per in/s,
// drive_kA = volts per in/s^2. Leave kV and kA at 0 to estimate them from drive_motor_rpm and
// wheel_distance_in, or measure all three with measureDriveFeedforward()
double drive_kS = 0.5;
double drive_kV = 0;
double drive_kA = 0;
double drive_motor_rpm = 600;          // Drive motor cartridge: 600 (blue), 200 (green), 100 (red)
double profile_max_speed = 0;          // Top speed (in/s, 0 = 80% of the drive's top speed)
double profile_max_accel = 90;        // Speed up / slow down rate (in/s^2): lower if the wheels slip
double profile_turn_speed = 360;       // turnProfiled top speed (degrees/s)
double profile_turn_accel = 1200;      // turnProfiled acceleration (degrees/s^2)
double path_lookahead = 12;            // Pure pursuit lookahead (inches): bigger = smoother, smaller = tighter
double path_max_lateral_accel = 120;   // Slows down in curves so the robot doesn't slide (in/s^2)

// Driver control feel, used by driverTank(), driverArcade() and driverHolonomic()
double driver_curve = 0;     // 0 = linear, higher = finer control at low stick values (2-6 is typical)
double driver_deadband = 3;  // Stick values below this (percent) count as zero

// X-drives, mecanum drives and H-drives (see the docs: Guide > Drive Types): how far the robot moves
// sideways per revolution of a strafing motor (inches). 0 = the same as wheel_distance_in, right for an X-drive
double strafe_distance_in = 0;

// ============================================================================
// DO NOT CHANGE ANYTHING BELOW
// ============================================================================

// VEXcode generated functions
// define variable for remote controller enable/disable
bool RemoteControlCodeEnabled = true;

/**
 * Used to initialize code/tasks/devices added using tools in VEXcode Pro.
 * 
 * This should be called at the start of your int main function.
 */
void vexcodeInit(void) {
  // nothing to initialize
}
