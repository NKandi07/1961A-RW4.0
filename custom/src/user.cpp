#include "vex.h"
#include "motor-control.h"
#include "driver-control.h"
#include "auton-selector.h"
#include "drive-log.h"
#include "../custom/include/autonomous.h"
#include "../custom/include/robot-config.h"

// Modify autonomous, driver, or pre-auton code below

void runAutonomous() {
  // Runs the routine picked on the Brain screen (or with the controller arrows while disabled).
  // Add routines to the list in runPreAutonomous() below.
  runSelectedAuton();
}

// controller_1 input variables (snake_case)
int ch1, ch2, ch3, ch4;
bool l1, l2, r1, r2;
bool button_a, button_b, button_x, button_y;
bool button_up_arrow, button_down_arrow, button_left_arrow, button_right_arrow;
int chassis_flag = 0;

// Pneumatic toggle states and rising-edge tracking variables
// claw_state: false = closed (initial default), true = open
bool claw_state = false;
bool last_button_a = false;

// toggle_piston_state: false = retracted (initial default), true = extended
bool toggle_piston_state = false;
bool last_button_left_arrow = false;

// Manual autonomous trigger edge tracking
bool last_button_x = false;

// L2 edge tracking & auto-lower cascade to 0 deg
bool last_l2 = false;
bool last_button_down_arrow = false;
bool last_button_b = false;
bool auto_lowering = false;
int auto_lower_timeout = 0; // Safety timeout ticks (10ms each)
int auto_lower_side = 1;     // Which side of 0 the cascade started on when L2 was pressed (+1 or -1)

// Auto-lift cascade after claw activates (grabs)
bool auto_lifting = false;
double auto_lift_start_pos = 0;
int auto_lift_delay_timer = 0; // Delay ticks (10ms each) to let claw seal before lifting
int auto_lift_timeout = 0;     // Safety timeout ticks (10ms each) to prevent runaway lift
const double auto_lift_degrees = 400;  // Amount to lift after grabbing (~1 inch off floor to clear tiles)
const double auto_lift_voltage = 5.0; // Controlled lift speed to prevent momentum overshoot

void runDriver() {
  stopChassis(coast);
  heading_correction = false;

  while (true) {
    // [-100, 100] for controller stick axis values
    ch1 = controller_1.Axis1.position();
    ch2 = controller_1.Axis2.position();
    ch3 = controller_1.Axis3.position();
    ch4 = controller_1.Axis4.position();

    // true/false for controller button presses
    l1 = controller_1.ButtonL1.pressing();
    l2 = controller_1.ButtonL2.pressing();
    r1 = controller_1.ButtonR1.pressing();
    r2 = controller_1.ButtonR2.pressing();
    button_a = controller_1.ButtonA.pressing();
    button_b = controller_1.ButtonB.pressing();
    button_x = controller_1.ButtonX.pressing();
    button_y = controller_1.ButtonY.pressing();
    button_up_arrow = controller_1.ButtonUp.pressing();
    button_down_arrow = controller_1.ButtonDown.pressing();
    button_left_arrow = controller_1.ButtonLeft.pressing();
    button_right_arrow = controller_1.ButtonRight.pressing();

    // Smoothly scale drivetrain speed down from 100% (<= 900 deg) to 50% (>= 1200 deg)
    double cascade_height = std::fabs(cascade.position(deg));
    double drive_scale = 1.0;
    if (cascade_height >= 1200.0) {
      drive_scale = 0.5;
    } else if (cascade_height > 900.0) {
      drive_scale = 1.0 - 0.5 * ((cascade_height - 900.0) / 300.0);
    }

    // default tank drive or replace it with your preferred driver code here:
    driverArcade(ch3 * drive_scale, ch1 * drive_scale);
    // Arcade on the left stick:           driverArcade(ch3, ch4);
    // Split arcade (left fwd, right turn): driverArcade(ch3, ch1);
    // X-drive, mecanum or H-drive:         driverHolonomic(ch3, ch4, ch1);  or driverFieldCentric(ch3, ch4, ch1);
    // Tune feel with driver_curve and driver_deadband in custom/src/robot-config.cpp

    // Cascade lift motor control:
    // - R1: lift up
    // - R2: lift down
    // - Up Arrow: fine adjustment (4V)
    // - Down Arrow (press once): lowers the cascade to exactly 0 and stops there
    // - Auto-lift: Automatically raises cascade ~75 deg (~1 inch) after claw grabs
    double cascade_position = cascade.position(deg);
    if (r2 && !r1 && cascade_position > cascade_min_height) {
      cascade.spin(reverse, 6, volt);
      auto_lifting = false;  // Driver manual input cancels auto-lift
      auto_lowering = false; // Driver manual input cancels auto-lower
    } else if (r1 && !r2 && cascade_position < cascade_max_height) {
      cascade.spin(fwd, 12, volt); // 70% of original 12V speed
      auto_lifting = false;  // Driver manual input cancels auto-lift
      auto_lowering = false; // Driver manual input cancels auto-lower
    } else if (button_up_arrow && !button_down_arrow && cascade_position > cascade_min_height) {
      cascade.spin(reverse, 4, volt);
      auto_lifting = false;  // Driver manual input cancels auto-lift
      auto_lowering = false; // Driver manual input cancels auto-lower
    } else if (auto_lifting) {
      if (auto_lift_delay_timer > 0) {
        auto_lift_delay_timer--;       // Wait for claw pneumatics to seal tight before lifting
        auto_lift_start_pos = cascade.position(deg); // Keep updating start position right until motion begins
        cascade.stop(hold);
      } else if (std::fabs(cascade.position(deg) - auto_lift_start_pos) < auto_lift_degrees && auto_lift_timeout > 0 && cascade_position > cascade_min_height) {
        auto_lift_timeout--;
        cascade.spin(reverse, auto_lift_voltage, volt); // Smooth, controlled lift upward
      } else {
        auto_lifting = false;          // Target height reached or safety timeout
        cascade.stop(hold);
      }
    } else if (auto_lowering) {
      // Drive toward 0 and stop the moment it gets there (or crosses it), so the cascade never runs
      // past the bottom. 70% voltage, easing off over the last ~50 deg so it doesn't coast through 0.
      bool reached = auto_lower_side > 0 ? cascade_position <= 0 : cascade_position >= 0;
      if (!reached && std::fabs(cascade_position) > 3.0 && auto_lower_timeout > 0) {
        auto_lower_timeout--;
        double volts = std::fmin(8.4, std::fmax(2.0, std::fabs(cascade_position) * 0.17));
        cascade.spin(cascade_position > 0 ? reverse : fwd, volts, volt);
      } else {
        auto_lowering = false;
        cascade.stop(hold);
      }
    } else {
      cascade.stop(hold);
    }

    // Toggle motor (port 10, ratcheting):
    // - L1: spins the way that flips the Toggles
    // - R1 (cascade up): spins the other way
    // - R2 (cascade down): spins the same way as L1, so it moves with the cascade instead of jamming it
    if (l1) {
      toggle.spin(reverse, 8, volt);
    } else if (r1 && !r2) {
      toggle.spin(fwd, 8, volt);
    } else if (r2 && !r1) {
      toggle.spin(reverse, 8, volt);
    } else {
      toggle.stop(hold);
    }
    // TEMPORARY check for the port 10 toggle motor: while L1 is held, the controller screen shows
    // whether the brain sees the motor, its speed, current and temperature
    static int toggle_debug_ticks = 0;
    if (l1 && ++toggle_debug_ticks % 20 == 0) {
      controller_1.Screen.setCursor(1, 1);
      controller_1.Screen.clearLine(1);
      if (!toggle_motor.installed()) {
        controller_1.Screen.print("P10 NOT FOUND");
      } else {
        controller_1.Screen.print("P10 %.0frpm %.1fA %.0fC", toggle_motor.velocity(rpm), toggle_motor.current(amp), toggle_motor.temperature(celsius));
      }
    }

    // Down arrow: lower the cascade to 0 (handled by auto_lowering above; R1, R2 or Up cancel it)
    if (button_down_arrow && !last_button_down_arrow) {
      auto_lifting = false;
      auto_lowering = true;
      auto_lower_timeout = 400; // 4s safety cap
      auto_lower_side = cascade.position(deg) > 0 ? 1 : -1;
    }
    last_button_down_arrow = button_down_arrow;

    // L2: turned off (it used to lower the cascade to 0). Remove the /* */ to turn it back on.
    /*
    if (l2 && !last_l2) {
      auto_lifting = false;
      auto_lowering = true;
      auto_lower_timeout = 400; // 4s safety cap
      auto_lower_side = cascade.position(deg) > 0 ? 1 : -1;
    }
    */
    last_l2 = l2;

    // B: the cascade is all the way down right now, so call this 0 (if L2 stops in the wrong place)
    if (button_b && !last_button_b) {
      cascade.setPosition(0, deg);
      auto_lowering = false;
    }
    last_button_b = button_b;

    // Controller screen, line 2: where the cascade is (L2 lowers it to 0). L1's motor check uses line 1.
    static int lift_screen_ticks = 0;
    if (++lift_screen_ticks % 25 == 0) {
      controller_1.Screen.setCursor(2, 1);
      controller_1.Screen.clearLine(2);
      // Each cascade motor: its position, or -- if the brain doesn't see a motor on that port
      char p1[12], p2[12];
      if (cascade_1.installed()) snprintf(p1, sizeof(p1), "%.0f", cascade_1.position(deg)); else snprintf(p1, sizeof(p1), "--");
      if (cascade_2.installed()) snprintf(p2, sizeof(p2), "%.0f", cascade_2.position(deg)); else snprintf(p2, sizeof(p2), "--");
      controller_1.Screen.print("P1 %s P2 %s%s", p1, p2, auto_lowering ? " L2" : "");
    }

    // Claw pneumatic control:
    // Controlled ONLY by Button A as a toggle (Button B removed).
    // Uses rising-edge detection (triggering only when the button is freshly pressed)
    // to prevent rapid cycling while the button is held.
    if (button_a && !last_button_a) {
      claw_state = !claw_state;        // Invert state: open <-> closed
      claw_piston.set(claw_state);     // Apply new state to 3-wire solenoid B
    }
    last_button_a = button_a;          // Update previous button state for edge detection

    // Toggle piston pneumatic control:
    // Controlled ONLY by Left Arrow as a toggle.
    // Uses rising-edge detection to prevent rapid cycling while held.
    if (button_left_arrow && !last_button_left_arrow) {
      toggle_piston_state = !toggle_piston_state;  // Invert state: extended <-> retracted
      toggle_piston.set(toggle_piston_state);       // Apply new state to 3-wire solenoid A
    }
    last_button_left_arrow = button_left_arrow;    // Update previous button state for edge detection

    // Manual autonomous trigger:
    // Press Button X during Driver mode to run the currently selected autonomous routine
    // (such as Skills for South) without needing field control or a competition switch.
    if (button_x && !last_button_x) {
      stopChassis(coast);
      runSelectedAuton();
    }
    last_button_x = button_x;

    wait(10, msec);
  }
}

void runPreAutonomous() {
    // Initializing Robot Configuration. DO NOT REMOVE!
  vexcodeInit();
  
  // Calibrate inertial sensor
  inertial_sensor.calibrate();

  // Wait for the Inertial Sensor to calibrate
  while (inertial_sensor.isCalibrating()) {
    wait(10, msec);
  }

  // X-drive or mecanum: useHolonomicDrive(left_front, right_front, left_back, right_back);
  // H-drive: useHDrive(strafe_motor);   (see the docs: Guide > Drive Types)

  // odom tracking (picks the setup from using_horizontal_tracker / using_vertical_tracker)
  startOdometry();

  // Optional: MCL uses the distance sensors to keep odometry from drifting while driving.
  // Needs field-centered coordinates, so start each auton with setPose() at the real field position.
  // startMcl();
  // Initialize pneumatics to known initial states (closed/retracted)
  claw_piston.set(false);
  claw_state = false;
  toggle_piston.set(false);
  toggle_piston_state = false;
  // The cascade must be all the way down when the program starts: that's 0 (motors keep their count
  // between program runs, so without this L2's "lower to 0" could aim somewhere else)
  cascade.setPosition(0, deg);
  // Autonomous routines for the selector, in the order they appear on the Brain screen
  //addAuton("Left 3 Pin", southAuton);
  addAuton("Side for South", southSideAuto); 
  addAuton("Skills for South", southSkills); 
  //addAuton("Odom Test", exampleAuton2);
  //addAuton("Red Goal Rush", redGoalRush);
  //addAuton("Async Example", asyncExample);
  //addAuton("Path Example", pathExample);
  //addAuton("Profiled Example", profiledExample);
  //addAuton("Drive Calibration", calibrateDrive);  // For the simulator (see the docs: Simulator > Calibrating)
  startAutonSelector();


  // Imma also enable MCL when we get back
}