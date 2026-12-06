// RW-Template simulator: the Override game world (see game-sim.h).
//
// Collisions are 2D shapes with heights: the robot is a set of rectangles, Goals and upright
// Scoring Objects are circles, lying Pins are three circles along their length, Loader mounts are
// boxes. Scoring Objects have no momentum: the robot pushes them out of its way, they push each
// other, and they stop against walls and Goals. Stacks (Cups and Pins nested together) move as one.
#include "game-sim.h"
#include "json-lite.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <map>
#include <sstream>

namespace rwsim {
namespace game {
namespace {

const double PI = 3.14159265358979323846;

struct V2 { double x, y; };
V2 operator+(V2 a, V2 b) { return {a.x + b.x, a.y + b.y}; }
V2 operator-(V2 a, V2 b) { return {a.x - b.x, a.y - b.y}; }
V2 operator*(V2 a, double k) { return {a.x * k, a.y * k}; }
double dot(V2 a, V2 b) { return a.x * b.x + a.y * b.y; }
double cross(V2 a, V2 b) { return a.x * b.y - a.y * b.x; }
double len(V2 a) { return std::sqrt(dot(a, a)); }
// Compass heading (radians, clockwise from +y) to a unit vector
V2 compass(double h) { return {std::sin(h), std::cos(h)}; }
double clampT(double t) { return t < 0 ? 0 : (t > 1 ? 1 : t); }

// IN_LOADER: at a Loader's bottom opening, ready to take. IN_TUBE: dropped in, waiting above it
enum State { FLOOR = 0, HELD = 1, IN_GOAL = 2, IN_LOADER = 3, HIDDEN = 4, STACKED = 5, IN_TUBE = 6 };

struct Obj {
  int id = 0;
  bool pin = true;
  std::string bottom = "yellow", top = "yellow";  // Pin halves
  bool opaque_up = true;                          // Cup: opaque half on top
  double x = 0, y = 0, z = 0, angle = 0;          // angle: lying Pin, compass direction its top half points
  bool lying = false;
  int below = -1, above = -1, goal = -1, loader = -1;
  int state = HIDDEN;
  bool dirty = false;
  bool jammed = false;  // Pushed by the robot but stuck against something, so it blocks the robot
  // Last recorded values
  double rx = 1e9, ry = 0, rz = 0, ra = 0;
  int rstate = -1;
  bool rlying = false;
};

struct Goal { std::string id, type, color, quadrant; double x = 0, y = 0, h = 0; int first = -1; };
struct Toggle {
  std::string id, quadrant, axis;
  double x = 0, y = 0, angle = 0, recorded_angle = 1e9;
  std::vector<std::string> faces;
  bool touched = false, recorded_touched = false;
  std::string last_color = "yellow";
};
// A Loader tube: Match Loads dropped in from the top (SG11b) wait in order, and the lowest one sits
// at the bottom opening where the robot takes it (SG11d)
struct Loader {
  std::string id, alliance;
  double x = 0, y = 0;
  std::vector<std::vector<int>> queue;  // Stacks (bottom object first) still in the tube
  size_t next = 0;
  int current = -1;                     // Object at the bottom opening
  double drop_at = -1;                  // When the next one reaches the bottom
};
struct Quadrant { std::string id, color, toggle; };

// ---- Configuration ----
bool is_active = false;
Config config;
std::string field_text, mech_text;
double half = 70.2, wall_height = 11.54;
double midfield_l1 = 22.84, auto_line_half = 1.25;
double pin_h = 6.5, pin_nest = 2.93, pin_flange_top = 3.13, pin_r = 1.58, lying_r = 1.18, lying_half = 2.15;
double knock_speed = 18;  // in/s: a standing Pin on its own hit faster than this tips over
// Ratchet intake: with the claw closed and empty and the cascade this low (in), a Pin on its own on
// the floor within reach is pulled in, stood up and slid up into the claw
const double INTAKE_MAX_LIFT = 1.0;
double cup_h = 6.48, cup_r = 1.58;
// A Cup lying on its side: a little narrower than its rim on average (the waist), along its length
double cupLyingR() { return cup_r * 0.85; }
double cupLyingHalf() { return cup_h / 2 - cup_r * 0.85; }
double goal_r = 2.9;
double loader_depth = 3.74, loader_width = 4.02, loader_collision_depth = 1.2;
double toggle_len = 25.99, toggle_set_tol = 12;
double drop_delay_ms = 300;
// Match Loads left (RSC4b for Skills); the robot code's matchLoad() keeps the real count
int loads_red_pins = 0, loads_blue_pins = 0, loads_cups = 0, loads_start[3] = {0, 0, 0};
std::vector<std::string> skills_loaders;
std::map<std::string, double> last_touch;  // Goal id -> last time the robot touched it (msec)
struct Points { double alliance_half = 5, yellow_half = 10, midfield = 8, bonus = 12, bonus_tie = 6; int awp_halves = 6, awp_goals = 2, awp_per_goal = 2; } points;

std::vector<Rect> shape;
double robot_length = 12.625, robot_width = 12.625, robot_height = 14;
double drive_inches_per_rev = 0;  // 0 = use the code's wheel_distance_in (times drive_travel_scale)
double drive_travel_scale = 1;    // real inches per commanded inch
MechPorts ports;
double lift_in_per_deg = 0.0082, lift_max = 22;
double claw_x = 0, claw_y = -6.9, claw_reach = 1.8, claw_grip = 2.0, place_tol = 1.0;
bool claw_starts_holding = true;
bool touch_unsets_toggle = false;  // SC4b only if the robot's mechanism rests on the Toggle (robot-mechanisms.json)
double lift_motor_rpm = 0, roller_motor_rpm = 0;  // 0 = the motors' own cartridge speed
bool claw_ratchet = false;  // Ratchet claw: grabs whatever comes into reach while closed (see robot-mechanisms.json)
double roller_reach = 3.0, roller_max_off = 35 * PI / 180, roller_ratio = -0.1667;
bool has_lift = false, has_claw = false, has_roller = false;

// ---- World ----
std::vector<Obj> objs;
std::vector<Goal> goals;
std::vector<Toggle> toggles;
std::vector<Loader> loaders;
std::vector<Quadrant> quadrants;
int held = -1;
double held_dz = 0;
bool claw_was_open = false;
double last_roller_deg = 0;
double lift_h = 0;
// End of the period: every motor stops, so the cascade falls (its motors no longer hold it up).
// Fall speed: from rest, LIFT_FALL_ACCEL in/s^2 up to LIFT_FALL_MAX in/s (estimates; friction slows it).
const double LIFT_FALL_ACCEL = 150, LIFT_FALL_MAX = 60;
bool period_over = false;
double lift_fall_v = 0, last_step_ms = 0;
double robot_x = 0, robot_y = 0, robot_h = 0;
double now = 0;
bool crossed_line = false;
std::vector<int> possession_warned;

// ---- Recording ----
std::ostringstream frames, toggle_frames, events, score_line;
std::vector<std::string> event_lines;  // For the terminal
std::ostringstream load_line;          // Match Loads left over time
bool first_load = true;
bool first_frame = true, first_toggle = true, first_event = true, first_score = true;
int last_score_sample = -1000;

void event(const std::string& text) {
  char t[32];
  std::snprintf(t, sizeof(t), "%.2f", now / 1000.0);
  std::string clean;
  for (char c : text) { if (c == '"' || c == '\\') clean += '\\'; clean += c; }
  events << (first_event ? "" : ",") << "[" << t << ",\"" << clean << "\"]";
  event_lines.push_back(std::string(t) + " s  " + text);
  first_event = false;
}

std::string objName(const Obj& o) {
  if (!o.pin) return std::string(o.opaque_up ? "Cup" : "Cup (clear side up)");
  // Named like the manual (colored half first, e.g. "red/yellow"), plus which half is up
  std::string a = o.bottom, b = o.top;
  if (a == "yellow" && b != "yellow") std::swap(a, b);
  if (a == b) return a + "/" + b + " Pin";
  return a + "/" + b + " Pin, " + o.top + " up";
}

// ============================================================================
// GEOMETRY
// ============================================================================
struct Poly { V2 p[4]; };

std::vector<Poly> robotPolys(double x, double y, double h) {
  std::vector<Poly> out;
  double c = std::cos(h), s = std::sin(h);
  for (const Rect& r : shape) {
    Poly poly;
    V2 local[4] = {{r.x0, r.y0}, {r.x1, r.y0}, {r.x1, r.y1}, {r.x0, r.y1}};
    for (int i = 0; i < 4; i++) poly.p[i] = {x + local[i].x * c + local[i].y * s, y - local[i].x * s + local[i].y * c};
    out.push_back(poly);
  }
  return out;
}

V2 robotPoint(double lx, double ly) {
  double c = std::cos(robot_h), s = std::sin(robot_h);
  return {robot_x + lx * c + ly * s, robot_y - lx * s + ly * c};
}

// How far to move a circle (center c, radius r) so it no longer overlaps a convex polygon.
// Returns false if they don't overlap.
bool circlePoly(const V2* poly, int n, V2 c, double r, V2& push) {
  V2 center = {0, 0};
  for (int i = 0; i < n; i++) center = center + V2{poly[i].x / n, poly[i].y / n};  // Divide like Route Lab
  bool inside = true;
  double best_sep = -1e9;
  V2 best_normal = {0, 0};
  V2 closest = c;
  double closest_d2 = 1e18;
  for (int i = 0; i < n; i++) {
    V2 a = poly[i], b = poly[(i + 1) % n];
    V2 e = b - a;
    V2 normal = {e.y, -e.x};
    double l = len(normal);
    if (l < 1e-12) continue;
    normal = V2{normal.x / l, normal.y / l};
    if (dot(normal, a - center) < 0) normal = normal * -1.0;
    double sep = dot(c - a, normal);
    if (sep > 0) inside = false;
    if (sep > best_sep) { best_sep = sep; best_normal = normal; }
    double t = clampT(dot(c - a, e) / std::max(dot(e, e), 1e-12));
    V2 q = a + e * t;
    double d2 = dot(c - q, c - q);
    if (d2 < closest_d2) { closest_d2 = d2; closest = q; }
  }
  if (inside) { push = best_normal * (r - best_sep); return true; }
  double d = std::sqrt(closest_d2);
  if (d >= r) return false;
  V2 dir = d > 1e-9 ? V2{(c.x - closest.x) / d, (c.y - closest.y) / d} : best_normal;
  push = dir * (r - d);
  return true;
}

// Separating-axis overlap of two convex polygons. mtv moves polygon a out of b.
bool polyPoly(const V2* a, int na, const V2* b, int nb, V2& mtv) {
  double best = 1e18;
  V2 best_axis = {0, 0};
  for (int pass = 0; pass < 2; pass++) {
    const V2* p = pass ? b : a;
    int n = pass ? nb : na;
    for (int i = 0; i < n; i++) {
      V2 e = p[(i + 1) % n] - p[i];
      V2 axis = {e.y, -e.x};
      double l = len(axis);
      if (l < 1e-12) continue;
      axis = axis * (1.0 / l);
      double amin = 1e18, amax = -1e18, bmin = 1e18, bmax = -1e18;
      for (int k = 0; k < na; k++) { double v = dot(a[k], axis); amin = std::min(amin, v); amax = std::max(amax, v); }
      for (int k = 0; k < nb; k++) { double v = dot(b[k], axis); bmin = std::min(bmin, v); bmax = std::max(bmax, v); }
      double overlap = std::min(amax, bmax) - std::max(amin, bmin);
      if (overlap <= 0) return false;
      if (overlap < best) {
        best = overlap;
        best_axis = (amin + amax) / 2 < (bmin + bmax) / 2 ? axis * -1.0 : axis;
      }
    }
  }
  mtv = best_axis * best;
  return true;
}

// Loader mounts as boxes against the wall
std::vector<Poly> loaderBoxes() {
  std::vector<Poly> out;
  for (const Loader& l : loaders) {
    double wall_x = l.x < 0 ? -half : half;
    double inner = l.x < 0 ? -half + loader_collision_depth : half - loader_collision_depth;
    double x0 = std::min(wall_x, inner), x1 = std::max(wall_x, inner);
    double y0 = l.y - loader_width / 2, y1 = l.y + loader_width / 2;
    out.push_back({{{x0, y0}, {x1, y0}, {x1, y1}, {x0, y1}}});
  }
  return out;
}

// ============================================================================
// SCORING OBJECTS
// ============================================================================
double lyingRadius(const Obj& o) { return o.pin ? lying_r : cupLyingR(); }
double lyingHalfLen(const Obj& o) { return o.pin ? lying_half : cupLyingHalf(); }
double objHeight(const Obj& o) { return o.lying ? 2 * lyingRadius(o) : (o.pin ? pin_h : cup_h); }
double objRadius(const Obj& o) { return o.lying ? lyingRadius(o) : (o.pin ? pin_r : cup_r); }

int rootOf(int i) { while (objs[i].below >= 0) i = objs[i].below; return i; }
int topOf(int i) { while (objs[i].above >= 0) i = objs[i].above; return i; }

// z of an object nested on top of another
double nestZ(const Obj& below, const Obj& o) {
  if (below.pin) return below.z + pin_flange_top;    // Cup's lower half over a Pin's top half
  return below.z + cup_h - pin_nest;                 // Pin's bottom half in a Cup's upper half
}

void setChainState(int i, int state) { for (int k = i; k >= 0; k = objs[k].above) objs[k].state = state; }

void layoutAbove(int i) {
  for (int k = objs[i].above, b = i; k >= 0; b = k, k = objs[k].above) {
    objs[k].x = objs[b].x;
    objs[k].y = objs[b].y;
    objs[k].z = nestZ(objs[b], objs[k]);
    objs[k].lying = false;
  }
}

// Sub-circles of a floor object (a lying Pin is three circles along its length)
int subCircles(const Obj& o, V2* centers, double* offsets) {
  if (!o.lying) { centers[0] = {o.x, o.y}; offsets[0] = 0; return 1; }
  V2 u = compass(o.angle);
  for (int k = 0; k < 3; k++) {
    offsets[k] = (k - 1) * lyingHalfLen(o);
    centers[k] = V2{o.x, o.y} + u * offsets[k];
  }
  return 3;
}

void moveObj(Obj& o, V2 push, double offset) {
  o.x += push.x;
  o.y += push.y;
  if (o.lying && std::fabs(offset) > 1e-9) {
    // Off-center pushes turn a lying Pin (compass angles grow clockwise)
    V2 u = compass(o.angle);
    double torque = cross(u * offset, push);
    o.angle -= torque / (offset * offset + 1.0);
  }
  o.dirty = true;
}

bool isFloorRoot(const Obj& o) { return o.state == FLOOR && o.below < 0; }

// Keeps a floor object out of the walls, Goals and Loader mounts
void resolveStatics(int i) {
  Obj& o = objs[i];
  V2 c[3];
  double off[3];
  for (int iter = 0; iter < 2; iter++) {
    int n = subCircles(o, c, off);
    double r = objRadius(o);
    for (int k = 0; k < n; k++) {
      V2 push = {0, 0};
      double limit = half - r;
      if (c[k].x > limit) push.x = limit - c[k].x;
      if (c[k].x < -limit) push.x = -limit - c[k].x;
      if (c[k].y > limit) push.y = limit - c[k].y;
      if (c[k].y < -limit) push.y = -limit - c[k].y;
      if (push.x != 0 || push.y != 0) { moveObj(o, push, off[k]); n = subCircles(o, c, off); }
      for (const Goal& g : goals) {
        V2 d = c[k] - V2{g.x, g.y};
        double dist = len(d), min_d = goal_r + r;
        if (dist < min_d) {
          V2 dir = dist > 1e-9 ? V2{d.x / dist, d.y / dist} : V2{1, 0};
          moveObj(o, dir * (min_d - dist), off[k]);
          n = subCircles(o, c, off);
        }
      }
      for (const Loader& l : loaders) {
        if (l.current < 0 || l.current == i) continue;
        V2 d = c[k] - V2{objs[l.current].x, objs[l.current].y};
        double dist = len(d), min_d = pin_r + r;
        if (dist < min_d) {
          V2 dir = dist > 1e-9 ? V2{d.x / dist, d.y / dist} : V2{1, 0};
          moveObj(o, dir * (min_d - dist), off[k]);
          n = subCircles(o, c, off);
        }
      }
      for (const Poly& box : loaderBoxes()) {
        V2 push2;
        if (circlePoly(box.p, 4, c[k], r, push2)) { moveObj(o, push2, off[k]); n = subCircles(o, c, off); }
      }
    }
  }
}

// Floor objects push each other apart (equal share)
void resolvePairs() {
  for (int iter = 0; iter < 3; iter++) {
    bool any = false;
    for (size_t i = 0; i < objs.size(); i++) {
      if (!objs[i].dirty || !isFloorRoot(objs[i])) continue;
      for (size_t j = 0; j < objs.size(); j++) {
        if (j == i || !isFloorRoot(objs[j])) continue;
        Obj& a = objs[i];
        Obj& b = objs[j];
        if (std::fabs(a.x - b.x) > 9 || std::fabs(a.y - b.y) > 9) continue;
        V2 ca[3], cb[3];
        double oa[3], ob[3];
        int na = subCircles(a, ca, oa), nb = subCircles(b, cb, ob);
        double ra = objRadius(a), rb = objRadius(b);
        for (int p = 0; p < na; p++) {
          for (int q = 0; q < nb; q++) {
            V2 d = ca[p] - cb[q];
            double dist = len(d), min_d = ra + rb;
            if (dist >= min_d) continue;
            V2 dir = dist > 1e-9 ? V2{d.x / dist, d.y / dist} : V2{1, 0};  // Divide like Route Lab, so both round alike
            double depth = (min_d - dist) / 2;
            moveObj(a, dir * depth, oa[p]);
            moveObj(b, dir * -depth, ob[q]);
            any = true;
          }
        }
        if (b.dirty) resolveStatics((int)j);
      }
      resolveStatics((int)i);
    }
    if (!any) break;
  }
}

// ============================================================================
// SCORING
// ============================================================================
std::string toggleColor(const std::string& quadrant_id) {
  for (const Quadrant& q : quadrants) {
    if (q.id != quadrant_id) continue;
    for (const Toggle& t : toggles) {
      if (t.id != q.toggle) continue;
      if (t.touched && touch_unsets_toggle) return "yellow";
      double steps = t.angle / 120.0;
      double nearest = std::round(steps);
      if (std::fabs(t.angle - nearest * 120.0) > toggle_set_tol) return "yellow";
      int idx = ((int)nearest % 3 + 3) % 3;
      return t.faces.empty() ? "yellow" : t.faces[idx % t.faces.size()];
    }
  }
  return "yellow";
}

std::string quadrantColor(const std::string& quadrant_id) {
  for (const Quadrant& q : quadrants) if (q.id == quadrant_id) return q.color;
  return "";
}

// Visible Pin Halves on a Goal (SC2, SC3): a half is hidden inside the Goal or an opaque Cup half
std::vector<std::string> visibleHalves(const Goal& g) {
  std::vector<int> chain;
  for (int k = g.first; k >= 0; k = objs[k].above) chain.push_back(k);
  std::vector<std::string> out;
  for (size_t k = 0; k < chain.size(); k++) {
    const Obj& o = objs[chain[k]];
    if (!o.pin) continue;
    bool bottom_hidden = k == 0 || (!objs[chain[k - 1]].pin && objs[chain[k - 1]].opaque_up);
    bool top_hidden = k + 1 < chain.size() && !objs[chain[k + 1]].pin && !objs[chain[k + 1]].opaque_up;
    if (!bottom_hidden) out.push_back(o.bottom);
    if (!top_hidden) out.push_back(o.top);
  }
  return out;
}

bool robotInMidfield() {
  V2 diamond[4] = {{0, midfield_l1}, {midfield_l1, 0}, {0, -midfield_l1}, {-midfield_l1, 0}};
  for (const Poly& p : robotPolys(robot_x, robot_y, robot_h)) {
    V2 mtv;
    if (polyPoly(p.p, 4, diamond, 4, mtv)) return true;
  }
  return false;
}

bool robotTouchingPerimeter() {
  for (const Poly& p : robotPolys(robot_x, robot_y, robot_h))
    for (int i = 0; i < 4; i++)
      if (std::fabs(p.p[i].x) > half - 0.15 || std::fabs(p.p[i].y) > half - 0.15) return true;
  return false;
}

struct Score {
  double red = 0, blue = 0, skills = 0;
  bool midfield = false, perimeter = false;
  int awp_halves = 0, awp_goals = 0;
  std::vector<std::string> lines;
};

// end_of_match: Skills ends at 60 s and counts the Midfield. A match run is only the Autonomous
// Period, whose score leaves out everything that depends on the Midfield at the end (SC7a)
// Why a Goal's yellow halves earn nothing, for its score line ("" when they count)
std::string yellowWhy(const Goal& g, const std::vector<std::string>& halves, bool mid, const std::string& qcolor,
                      const std::string& toggle, bool skills, bool end_of_match, bool in_midfield) {
  if (std::find(halves.begin(), halves.end(), "yellow") == halves.end()) return "";
  if (mid) return end_of_match && in_midfield ? "" : " (yellow here counts only with your robot in the Midfield at the end)";
  if (skills ? toggle == qcolor : toggle != "yellow") return "";
  for (const Quadrant& q : quadrants) {
    if (q.id != g.quadrant) continue;
    for (const Toggle& t : toggles)
      if (t.id == q.toggle && t.touched && touch_unsets_toggle) return " (" + g.quadrant + " Toggle: a robot is touching it, so it isn't set to a color, SC4b)";
  }
  return toggle == "yellow" ? " (" + g.quadrant + " Toggle isn't set)" : " (" + g.quadrant + " Toggle is " + toggle + ")";
}

Score computeScore(bool end_of_match) {
  Score s;
  s.midfield = robotInMidfield();
  s.perimeter = robotTouchingPerimeter();
  bool skills = config.mode == "skills";
  for (const Goal& g : goals) {
    std::vector<std::string> halves = visibleHalves(g);
    if (halves.empty()) continue;
    bool midfield_goal = g.quadrant == "midfield";
    std::string qcolor = midfield_goal ? "" : quadrantColor(g.quadrant);
    std::string toggle = midfield_goal ? "" : toggleColor(g.quadrant);
    double goal_red = 0, goal_blue = 0, goal_skills = 0;
    int ours = 0;
    std::string detail;
    for (const std::string& h : halves) {
      detail += (detail.empty() ? "" : ", ") + h;
      if (skills) {
        if (h == "red" && (midfield_goal || qcolor == "red")) goal_skills += points.alliance_half;
        else if (h == "blue" && (midfield_goal || qcolor == "blue")) goal_skills += points.alliance_half;
        else if (h == "yellow") {
          bool owned = midfield_goal ? (end_of_match && s.midfield) : (toggle == qcolor);
          if (owned) goal_skills += points.yellow_half;
        }
      } else {
        std::string owner = h;
        if (h == "yellow") owner = midfield_goal ? (end_of_match && s.midfield ? config.alliance : "") : toggle;
        double value = h == "yellow" ? points.yellow_half : points.alliance_half;
        if (owner == "red") goal_red += value;
        if (owner == "blue") goal_blue += value;
        if (owner == config.alliance) ours++;
      }
    }
    if (!skills && (midfield_goal || qcolor == config.alliance)) {
      s.awp_halves += ours;
      if (ours >= points.awp_per_goal) s.awp_goals++;
    }
    s.red += goal_red;
    s.blue += goal_blue;
    s.skills += goal_skills;
    char line[200];
    if (skills) std::snprintf(line, sizeof(line), "Goal %s: %s -> %.0f pts", g.id.c_str(), detail.c_str(), goal_skills);
    else std::snprintf(line, sizeof(line), "Goal %s: %s -> red %.0f, blue %.0f", g.id.c_str(), detail.c_str(), goal_red, goal_blue);
    s.lines.push_back(std::string(line) + yellowWhy(g, halves, midfield_goal, qcolor, toggle, skills, end_of_match, s.midfield));
  }
  if (skills && end_of_match && s.midfield) s.skills += points.midfield;
  return s;
}

// ============================================================================
// LOADERS
// ============================================================================
// Match Loads waiting in the tube, drawn stacked above the bottom opening
void layoutTube(Loader& l) {
  double z = 3.5;
  for (size_t s = l.next; s < l.queue.size(); s++) {
    const std::vector<int>& stack = l.queue[s];
    for (size_t k = 0; k < stack.size(); k++) {
      Obj& o = objs[stack[k]];
      o.x = l.x;
      o.y = l.y;
      o.state = IN_TUBE;
      o.below = k ? stack[k - 1] : -1;
      o.above = k + 1 < stack.size() ? stack[k + 1] : -1;
    }
    objs[stack[0]].z = z;
    layoutAbove(stack[0]);
    int top = topOf(stack[0]);
    z = objs[top].z + objHeight(objs[top]);
  }
}

// The lowest Match Load in the tube drops to the bottom opening
void spawnLoad(Loader& l) {
  if (l.next >= l.queue.size()) { l.current = -1; return; }
  const std::vector<int>& stack = l.queue[l.next++];
  for (size_t k = 0; k < stack.size(); k++) {
    Obj& o = objs[stack[k]];
    o.x = l.x;
    o.y = l.y;
    o.below = k ? stack[k - 1] : -1;
    o.above = k + 1 < stack.size() ? stack[k + 1] : -1;
    o.state = IN_LOADER;
    o.loader = k ? -1 : (int)(&l - &loaders[0]);
  }
  objs[stack[0]].z = 0;
  layoutAbove(stack[0]);
  l.current = stack[0];
  layoutTube(l);
}

int makeObj(const json::Value& spec) {
  Obj o;
  o.id = (int)objs.size();
  o.pin = spec["type"].str("pin") == "pin";
  o.bottom = spec["bottom"].str("yellow");
  o.top = spec["top"].str("yellow");
  o.opaque_up = spec["up"].str("opaque") != "clear";
  objs.push_back(o);
  return o.id;
}

// A stack of objects (bottom first) on the floor
void makeStack(const json::Value& items, double x, double y, int state) {
  int prev = -1;
  for (size_t k = 0; k < items.size(); k++) {
    int id = makeObj(items[k]);
    Obj& o = objs[id];
    o.x = x;
    o.y = y;
    o.state = state;
    if (prev >= 0) { o.below = prev; objs[prev].above = id; }
    prev = id;
  }
}

bool usedInMode(const json::Value& entry) {
  if (!entry.has("modes")) return true;
  for (size_t i = 0; i < entry["modes"].size(); i++) if (entry["modes"][i].str() == config.mode) return true;
  return false;
}

// ============================================================================
// CLAW
// ============================================================================
V2 clawPoint() { return robotPoint(claw_x, claw_y); }

double distToObj(const Obj& o, V2 p) {
  if (!o.lying) return len(p - V2{o.x, o.y});
  V2 u = compass(o.angle);
  double L = lyingHalfLen(o) + lyingRadius(o);
  V2 a = V2{o.x, o.y} - u * L, b = V2{o.x, o.y} + u * L;
  V2 e = b - a;
  double t = std::max(0.0, std::min(1.0, dot(p - a, e) / dot(e, e)));
  return len(p - (a + e * t));
}

// Knocking over: a standing Pin, Cup or stack on the floor, hit fast enough, tips over away from the
// robot. Taller for its base tips easier: the speed needed is knock_speed (for a lone Pin) scaled by
// sqrt((base radius / height) / (Pin's)). Each piece lands lying where it was along the stack's length,
// and the stack comes apart. Same as Route Lab's knockOver().
bool knockOver(Obj& o, V2 push, double speed) {
  if (o.lying || o.below >= 0 || o.state != FLOOR) return false;
  std::vector<int> chain;
  for (int k = o.id; k >= 0; k = objs[k].above) chain.push_back(k);
  const Obj& top = objs[chain.back()];
  double H = top.z + objHeight(top) - o.z;
  double need = knock_speed * std::sqrt(((o.pin ? pin_r : cup_r) / H) / (pin_r / pin_h));
  if (!(speed >= need)) return false;
  double a = std::atan2(push.x, push.y), ux = std::sin(a), uy = std::cos(a);
  double bx = o.x, by = o.y, bz = o.z;
  std::string names;
  std::vector<double> along;
  for (int k : chain) { names += (names.empty() ? "" : " + ") + objName(objs[k]); along.push_back(objs[k].z - bz + objHeight(objs[k]) / 2); }
  for (size_t i = 0; i < chain.size(); i++) {
    Obj& c = objs[chain[i]];
    c.above = -1; c.below = -1; c.lying = true; c.angle = a; c.z = 0; c.state = FLOOR; c.dirty = true;
    c.x = bx + ux * along[i]; c.y = by + uy * along[i];
  }
  char text[220];
  std::snprintf(text, sizeof(text), "Knocked over %s (hit at %.0f in/s, needs %.0f)", names.c_str(), speed, need);
  event(text);
  return true;
}

// Ratchet claw intake: a Pin on its own on the floor (standing or lying) slides up into the claw
bool intake() {
  if (lift_h > INTAKE_MAX_LIFT) return false;
  V2 c = clawPoint();
  int best = -1;
  double best_d = 1e9;
  for (size_t i = 0; i < objs.size(); i++) {
    const Obj& o = objs[i];
    if (!o.pin || o.state != FLOOR || o.below >= 0 || o.above >= 0) continue;
    double d = distToObj(o, c);
    if (d <= claw_reach && d < best_d) { best = (int)i; best_d = d; }
  }
  if (best < 0) return false;
  Obj& o = objs[best];
  std::string was = objName(o) + (o.lying ? " (lying down)" : "");
  o.lying = false; o.angle = 0; o.x = c.x; o.y = c.y; o.z = lift_h;
  held = best;
  held_dz = 0;
  setChainState(best, HELD);
  event("Intook " + was + " from the floor: it slid up into the claw");
  return true;
}

void grab() {
  V2 c = clawPoint();
  double grip_z = lift_h + claw_grip;
  int best = -1;
  for (size_t i = 0; i < objs.size(); i++) {
    const Obj& o = objs[i];
    if (o.state == HIDDEN || o.state == HELD || o.state == IN_TUBE) continue;
    if (!o.pin && o.lying) continue;  // A Cup on its side can't be grabbed
    if (distToObj(o, c) > claw_reach) continue;
    if (grip_z < o.z - 0.2 || grip_z > o.z + objHeight(o) + 0.2) continue;
    // The closest one; in a stack (same spot) the lowest, so the claw carries everything on it
    if (best < 0) { best = (int)i; continue; }
    double d = distToObj(o, c), d_best = distToObj(objs[best], c);
    if (d < d_best - 0.3 || (std::fabs(d - d_best) <= 0.3 && o.z < objs[best].z)) best = (int)i;
  }
  if (best < 0) return;
  Obj& o = objs[best];
  std::string from = o.state == IN_GOAL ? "a Goal" : (o.state == IN_LOADER ? "a Loader" : "the floor");
  if (o.below >= 0) { objs[o.below].above = -1; o.below = -1; }
  if (o.goal >= 0) { goals[o.goal].first = -1; from = "Goal " + goals[o.goal].id; o.goal = -1; }
  if (o.loader >= 0) {
    Loader& l = loaders[o.loader];
    from = "Loader " + l.id;
    l.current = -1;
    if (l.next < l.queue.size()) l.drop_at = now + drop_delay_ms;  // The next one drops to the bottom
    o.loader = -1;
  }
  held = best;
  held_dz = o.z - lift_h;
  setChainState(best, HELD);
  int pins = 0, cups = 0;
  std::string what;
  for (int k = best; k >= 0; k = objs[k].above) {
    (objs[k].pin ? pins : cups)++;
    what += (what.empty() ? "" : " + ") + objName(objs[k]);
  }
  event("Grabbed " + what + " from " + from);
  if (pins > 1 || cups > 1) event("SG6: holding more than one Pin or Cup");
}

bool compatible(const Obj& below, const Obj& o) {
  if (o.lying || below.lying || below.above >= 0) return false;
  return below.pin != o.pin;
}

// The lowest a held object can go at its spot: nested into a Goal or stack top it lines up with,
// or resting on top of one it doesn't fit
double heldSupport(const Obj& o) {
  V2 p = {o.x, o.y};
  double level = 0;
  for (const Goal& g : goals) {
    double d = len(p - V2{g.x, g.y});
    if (g.first < 0) {
      if (d <= place_tol && o.pin && !o.lying) level = std::max(level, g.h - pin_nest);
      else if (d < goal_r * 0.7 + objRadius(o)) level = std::max(level, g.h);
    } else {
      int t = topOf(g.first);
      double top = objs[t].z + objHeight(objs[t]);
      if (d <= place_tol && compatible(objs[t], o)) level = std::max(level, nestZ(objs[t], o));
      else if (d < cup_r + objRadius(o)) level = std::max(level, top);
    }
  }
  for (const Obj& r : objs) {
    if (!isFloorRoot(r) || r.id == o.id) continue;
    int t = topOf(r.id);
    double d = len(p - V2{objs[t].x, objs[t].y});
    if (d > cup_r + objRadius(o)) continue;
    double top = objs[t].z + objHeight(objs[t]);
    level = std::max(level, d <= place_tol && compatible(objs[t], o) ? nestZ(objs[t], o) : top);
  }
  return level;
}

void release() {
  int i = held;
  held = -1;
  Obj& o = objs[i];
  V2 p = {o.x, o.y};
  int best_goal = -1, best_obj = -1;
  double best_top = -1e9;
  for (size_t g = 0; g < goals.size(); g++) {
    const Goal& goal = goals[g];
    if (len(p - V2{goal.x, goal.y}) > place_tol) continue;
    if (goal.first < 0) {
      if (o.pin && !o.lying && o.z >= goal.h - pin_nest - 0.3 && goal.h > best_top) { best_top = goal.h; best_goal = (int)g; best_obj = -1; }
    } else {
      int t = topOf(goal.first);
      double top = objs[t].z + objHeight(objs[t]);
      if (compatible(objs[t], o) && o.z >= top - 1.0 - pin_nest && top > best_top) { best_top = top; best_goal = -1; best_obj = t; }
    }
  }
  for (size_t k = 0; k < objs.size(); k++) {
    const Obj& r = objs[k];
    if (!isFloorRoot(r) || (int)k == i) continue;
    int t = topOf((int)k);
    double top = objs[t].z + objHeight(objs[t]);
    if (len(p - V2{objs[t].x, objs[t].y}) > place_tol) continue;
    if (compatible(objs[t], o) && o.z >= top - 1.0 - pin_nest && top > best_top) { best_top = top; best_goal = -1; best_obj = t; }
  }
  if (best_goal >= 0) {
    Goal& g = goals[best_goal];
    g.first = i;
    o.goal = best_goal;
    o.x = g.x;
    o.y = g.y;
    o.z = g.h - pin_nest;
    setChainState(i, IN_GOAL);
    layoutAbove(i);
    event("Placed " + objName(o) + " on Goal " + g.id);
    return;
  }
  if (best_obj >= 0) {
    Obj& t = objs[best_obj];
    t.above = i;
    o.below = best_obj;
    o.x = t.x;
    o.y = t.y;
    o.z = nestZ(t, o);
    int root = rootOf(best_obj);
    setChainState(i, objs[root].goal >= 0 ? IN_GOAL : STACKED);
    layoutAbove(i);
    std::string where = objs[root].goal >= 0 ? "Goal " + goals[objs[root].goal].id : "a stack on the floor";
    event("Placed " + objName(o) + " on " + objName(t) + " (" + where + ")");
    return;
  }
  // Nothing to nest on: it falls to the floor (a single Pin dropped from high up tips over)
  double drop = o.z;
  o.z = 0;
  if (o.pin && o.above < 0 && drop > 5) { o.lying = true; o.angle = robot_h + PI; }
  setChainState(i, FLOOR);
  for (int k = o.above; k >= 0; k = objs[k].above) objs[k].state = STACKED;
  layoutAbove(i);
  o.dirty = true;
  resolveStatics(i);
  layoutAbove(i);
  std::string what;
  for (int k = i; k >= 0; k = objs[k].above) what += (what.empty() ? "" : " + ") + objName(objs[k]);
  char text[240];
  std::snprintf(text, sizeof(text), "Dropped %s on the floor (from %.1f in up)%s", what.c_str(), drop, o.lying ? ", it tipped over" : "");
  event(text);
}

// Starting position rules: SG1 (both modes), plus SG1f's Autonomous Line side in matches and RSC2a's
// Quadrant in Skills. Problems are logged at 0.00 s; the run still goes ahead.
void startChecks() {
  std::vector<Poly> polys = robotPolys(robot_x, robot_y, robot_h);
  bool wall = false, line = false, goal_touch = false, loader_touch = false, zone_touch = false, object_touch = false;
  double side = config.alliance == "red" ? 1 : -1;
  double zone = 23.1;
  std::vector<Poly> boxes = loaderBoxes();
  for (const Poly& p : polys) {
    for (int i = 0; i < 4; i++) {
      if (std::fabs(p.p[i].x) > half - 0.3 || std::fabs(p.p[i].y) > half - 0.3) wall = true;
      if (side * (p.p[i].x + p.p[i].y) / std::sqrt(2.0) > -auto_line_half) line = true;
    }
    for (const Goal& g : goals) { V2 push; if (circlePoly(p.p, 4, {g.x, g.y}, goal_r + 0.05, push)) goal_touch = true; }
    for (const Poly& b : boxes) { V2 mtv; if (polyPoly(p.p, 4, b.p, 4, mtv)) loader_touch = true; }
    for (int sx = -1; sx <= 1; sx += 2)
      for (int sy = -1; sy <= 1; sy += 2) {
        double x0 = sx < 0 ? -half : half - zone, y0 = sy < 0 ? -half : half - zone;
        V2 corner[4] = {{x0, y0}, {x0 + zone, y0}, {x0 + zone, y0 + zone}, {x0, y0 + zone}};
        V2 mtv;
        if (polyPoly(p.p, 4, corner, 4, mtv)) zone_touch = true;
      }
    for (const Obj& o : objs) {
      if (o.state != FLOOR || (int)o.id == held) continue;
      V2 c[3];
      double off[3];
      int n = subCircles(o, c, off);
      for (int k = 0; k < n; k++) { V2 push; if (circlePoly(p.p, 4, c[k], objRadius(o), push)) object_touch = true; }
    }
  }
  if (!wall) event("Start (SG1f): the robot should touch the Field Perimeter");
  if (config.mode == "match" && line) event("Start (SG1f): the robot should be fully on the " + config.alliance + " side of the Autonomous Line");
  if (config.mode == "skills" && !(robot_x < -std::fabs(robot_y)))
    event("Start (RSC2a): in Skills the robot starts in the Quadrant next to the red Alliance Station (the left one)");
  if (goal_touch) event("Start (SG1c): the robot is touching a Goal");
  if (loader_touch) event("Start (SG1c): the robot is touching a Loader");
  if (zone_touch) event("Start (SG1c): the robot is touching a Load Zone");
  if (object_touch) event("Start (SG1b): the robot is touching a Scoring Object other than its Preload");
}

std::string fmt2(double v) { char b[32]; std::snprintf(b, sizeof(b), "%.2f", v); return b; }

std::string jsonString(const std::string& s) {
  std::string out = "\"";
  for (char c : s) {
    if (c == '"' || c == '\\') out += '\\';
    if (c == '\n') { out += "\\n"; continue; }
    if (c == '\r') continue;
    out += c;
  }
  return out + "\"";
}

}  // namespace

// ============================================================================
// PUBLIC
// ============================================================================
bool active() { return is_active; }
MechPorts mechPorts() { return ports; }
double fieldHalf() { return half; }
const std::vector<Rect>& robotShape() { return shape; }
double robotLength() { return robot_length; }
double robotWidth() { return robot_width; }
double driveInchesPerRev() { return drive_inches_per_rev; }
double driveTravelScale() { return drive_travel_scale; }
double liftMotorRpm() { return lift_motor_rpm; }
void endPeriod() {
  if (period_over) return;
  period_over = true;
  lift_fall_v = 0;
  if (has_lift && lift_h > 0.05) event("Period over: motors off, so the cascade drops");
}
double rollerMotorRpm() { return roller_motor_rpm; }
double liftHeight() { return lift_h; }
bool clawClosed() { return !claw_was_open; }

bool load(const Config& cfg, std::string& error) {
  config = cfg;
  json::Value field, mech;
  if (!json::loadFile(cfg.field_path, field, error)) return false;
  {
    std::ifstream in(cfg.field_path, std::ios::binary);
    std::stringstream b;
    b << in.rdbuf();
    field_text = b.str();
  }

  const json::Value& f = field["field"];
  half = f["half"].num(70.2);
  wall_height = f["wall_height"].num(11.54);
  midfield_l1 = f["midfield_half_diagonal"].num(23.55) - f["tape_width"].num(1.0) / 2 * std::sqrt(2.0);
  auto_line_half = f["autonomous_line_width"].num(2.5) / 2;
  pin_h = field["pin"]["height"].num(6.5);
  pin_nest = field["pin"]["nest_depth"].num(2.93);
  pin_flange_top = field["pin"]["flange_top"].num(3.13);
  pin_r = field["pin"]["flange_diameter"].num(3.16) / 2;
  lying_r = field["pin"]["lying_radius"].num(1.18);
  lying_half = field["pin"]["lying_half_length"].num(2.15);
  knock_speed = field["pin"]["knock_over_speed"].num(18);
  cup_h = field["cup"]["height"].num(6.48);
  cup_r = field["cup"]["diameter"].num(3.16) / 2;
  goal_r = field["goal_base"]["collision_radius"].num(2.9);
  loader_width = field["loader_shape"]["width"].num(4.02);
  loader_collision_depth = field["loader_shape"]["collision_depth"].num(1.2);
  toggle_len = field["toggle_shape"]["length"].num(25.99);
  toggle_set_tol = field["toggle_shape"]["set_tolerance_deg"].num(12);
  drop_delay_ms = field["match_loads"]["drop_delay_s"].num(0.3) * 1000;
  const json::Value& sc = field["scoring"];
  points.alliance_half = sc["alliance_pin_half"].num(5);
  points.yellow_half = sc["yellow_pin_half"].num(10);
  points.midfield = sc["robot_in_midfield"].num(8);
  points.bonus = sc["autonomous_bonus"].num(12);
  points.bonus_tie = sc["autonomous_bonus_tie"].num(6);
  points.awp_halves = (int)sc["awp"]["pin_halves"].num(6);
  points.awp_goals = (int)sc["awp"]["goals"].num(2);
  points.awp_per_goal = (int)sc["awp"]["halves_per_goal"].num(2);

  objs.clear(); goals.clear(); toggles.clear(); loaders.clear(); quadrants.clear();
  for (size_t i = 0; i < field["quadrants"].size(); i++) {
    const json::Value& q = field["quadrants"][i];
    quadrants.push_back({q["id"].str(), q["color"].str(), q["toggle"].str()});
  }
  for (size_t i = 0; i < field["goals"].size(); i++) {
    const json::Value& g = field["goals"][i];
    Goal goal;
    goal.id = g["id"].str();
    goal.type = g["type"].str();
    goal.color = g["color"].str();
    goal.quadrant = g["quadrant"].str();
    goal.x = g["x"].num();
    goal.y = g["y"].num();
    goal.h = field["goal_types"][goal.type]["height"].num(3.25);
    goals.push_back(goal);
  }
  for (size_t i = 0; i < field["toggles"].size(); i++) {
    const json::Value& t = field["toggles"][i];
    Toggle toggle;
    toggle.id = t["id"].str();
    toggle.quadrant = t["quadrant"].str();
    toggle.axis = t["axis"].str("x");
    toggle.x = t["x"].num();
    toggle.y = t["y"].num();
    for (size_t k = 0; k < t["faces"].size(); k++) toggle.faces.push_back(t["faces"][k].str());
    toggles.push_back(toggle);
  }
  for (size_t i = 0; i < field["loaders"].size(); i++) {
    const json::Value& l = field["loaders"][i];
    Loader loader;
    loader.id = l["id"].str();
    loader.alliance = l["alliance"].str();
    loader.x = l["x"].num();
    loader.y = l["y"].num();
    loaders.push_back(loader);
  }

  // Scoring Objects on the field at the start
  const json::Value& layout = field["layout"];
  for (size_t i = 0; i < layout["stacks"].size(); i++) {
    const json::Value& s = layout["stacks"][i];
    if (usedInMode(s)) makeStack(s["items"], s["x"].num(), s["y"].num(), FLOOR);
  }
  for (size_t i = 0; i < layout["lying_pins"].size(); i++) {
    const json::Value& group = layout["lying_pins"][i];
    if (!usedInMode(group)) continue;
    double cx = group["around"][0].num(), cy = group["around"][1].num(), off = group["offset"].num(4);
    for (size_t k = 0; k < group["pins"].size(); k++) {
      const json::Value& p = group["pins"][k];
      int id = makeObj(p);
      Obj& o = objs[id];
      double a = p["angle"].num() * PI / 180;
      o.lying = true;
      o.angle = a;
      o.x = cx + std::sin(a) * off;
      o.y = cy + std::cos(a) * off;
      o.z = 0;
      o.state = FLOOR;
    }
  }
  for (size_t i = 0; i < layout["goal_pins"].size(); i++) {
    const json::Value& gp = layout["goal_pins"][i];
    if (!usedInMode(gp)) continue;
    for (size_t g = 0; g < goals.size(); g++) {
      if (goals[g].id != gp["goal"].str()) continue;
      int id = makeObj(gp);
      Obj& o = objs[id];
      o.goal = (int)g;
      o.x = goals[g].x;
      o.y = goals[g].y;
      o.z = goals[g].h - pin_nest;
      o.state = IN_GOAL;
      goals[g].first = id;
    }
  }
  for (Obj& o : objs) if (o.below < 0) layoutAbove(o.id);
  for (Obj& o : objs) if (o.below >= 0 && o.state == FLOOR) o.state = STACKED;

  // Match Loads: Loaders start empty (RSC4b: they begin off the Field). The robot code puts them
  // in with matchLoad() (include/match-load.h). None in the Head-to-Head Autonomous Period (SG11a)
  const json::Value& sk = field["match_loads"]["skills"];
  loads_red_pins = cfg.mode == "skills" ? (int)sk["red_yellow_pins"].num(3) : 0;
  loads_blue_pins = cfg.mode == "skills" ? (int)sk["blue_yellow_pins"].num(4) : 0;
  loads_cups = cfg.mode == "skills" ? (int)sk["cups"].num(7) : 0;
  loads_start[0] = loads_red_pins; loads_start[1] = loads_blue_pins; loads_start[2] = loads_cups;
  skills_loaders.clear();
  for (size_t i = 0; i < sk["loaders"].size(); i++) skills_loaders.push_back(sk["loaders"][i].str());

  // The robot and its mechanisms
  // Without a mechanisms file the robot is a plain box with no lift, claw or roller
  if (!cfg.mechanisms_path.empty() && std::ifstream(cfg.mechanisms_path)) {
    if (!json::loadFile(cfg.mechanisms_path, mech, error)) return false;
    std::ifstream in(cfg.mechanisms_path, std::ios::binary);
    std::stringstream b;
    b << in.rdbuf();
    mech_text = b.str();
  }
  const json::Value& r = mech["robot"];
  robot_length = r["length"].num(12.625);
  robot_width = r["width"].num(12.625);
  robot_height = r["height"].num(14);
  drive_inches_per_rev = mech["drive"]["inches_per_motor_rev"].num(0);
  drive_travel_scale = mech["drive"]["travel_scale"].num(1);
  if (!(drive_travel_scale > 0)) drive_travel_scale = 1;
  shape.clear();
  for (size_t i = 0; i < r["shape"].size(); i++) {
    const json::Value& s = r["shape"][i];
    shape.push_back({s["x0"].num(), s["y0"].num(), s["x1"].num(), s["y1"].num()});
  }
  if (shape.empty()) shape.push_back({-robot_width / 2, -robot_length / 2, robot_width / 2, robot_length / 2});
  ports = MechPorts();
  has_lift = mech.has("lift");
  if (has_lift) {
    // VEX port numbers in the file (PORT2 = 2); the simulator counts from 0 like the VEX API
    ports.lift_port = (int32_t)mech["lift"]["port"].num(0) - 1;
    lift_in_per_deg = mech["lift"]["inches_per_deg"].num(0.0082);
    lift_max = mech["lift"]["max_height"].num(22);
    lift_motor_rpm = mech["lift"]["motor_rpm"].num(0);
  }
  has_claw = mech.has("claw");
  if (has_claw) {
    const json::Value& c = mech["claw"];
    std::string port = c["port"].str("A");
    ports.claw_port = port.empty() ? -1 : (int32_t)(std::toupper((unsigned char)port[0]) - 'A');
    ports.claw_open_when = c["open_when"].boolean(true);
    claw_x = c["x"].num(0);
    claw_y = c["y"].num(-6.9);
    claw_reach = c["reach"].num(1.8);
    claw_grip = c["grip_height"].num(2.0);
    place_tol = c["place_tolerance"].num(1.0);
    claw_starts_holding = c["starts_holding_preload"].boolean(true);
    claw_ratchet = c["type"].str("piston") == "ratchet";
  }
  has_roller = mech.has("toggle_roller");
  if (has_roller) {
    const json::Value& t = mech["toggle_roller"];
    ports.roller_port = (int32_t)t["port"].num(0) - 1;
    roller_reach = t["reach"].num(3.0);
    roller_motor_rpm = t["motor_rpm"].num(0);
    touch_unsets_toggle = t["touch_unsets_toggle"].boolean(false);
    roller_max_off = t["max_angle_off_deg"].num(35) * PI / 180;
    // Toggle degrees per motor degree: one flip (120 deg) per motor_revs_per_flip turns, reverse = forward through the faces
    double revs_per_flip = t["motor_revs_per_flip"].num(0);
    roller_ratio = revs_per_flip > 0 ? -120.0 / (360.0 * revs_per_flip) : t["toggle_deg_per_motor_deg"].num(-1.0 / 3.0);
  }

  // The Preload (SG5; Skills uses a red/yellow Pin per RSC2c)
  if (has_claw && claw_starts_holding) {
    std::string color = cfg.mode == "skills" ? "red" : cfg.alliance;
    int id = makeObj(field["preload"][color]);
    objs[id].state = HELD;
    held = id;
    held_dz = 0;
  }
  is_active = true;
  return true;
}

void start(double x, double y, double heading_rad) {
  robot_x = x;
  robot_y = y;
  robot_h = heading_rad;
  claw_was_open = false;
  if (held >= 0) {
    V2 c = clawPoint();
    objs[held].x = c.x;
    objs[held].y = c.y;
    objs[held].z = 0;
  }
  startChecks();
}

// Squaring up on a wall: pushing into a Field Perimeter wall with a corner on it, the robot pivots on
// that corner until a face sits flush (the far corner keeps going at the blocked speed). Returns the
// heading change (rad). Same as Route Lab's wallAlign().
double wallAlign(double x, double y, double h, double blocked_speed, double dt) {
  if (!(blocked_speed > 0) || !(dt > 0)) return 0;
  const double TOUCH = 0.3, QUARTER = PI / 2;
  double best = 0;
  const double normals[4][2] = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}};
  for (const auto& nrm : normals) {
    double nx = nrm[0], ny = nrm[1];
    bool touching = false;
    for (const Poly& p : robotPolys(x, y, h))
      for (int k = 0; k < 4; k++) if (p.p[k].x * nx + p.p[k].y * ny >= half - TOUCH) touching = true;
    if (!touching) continue;
    // Heading error to the nearest square-on angle (front, back or a side flush with this wall)
    double wall_h = std::atan2(nx, ny);
    double e = std::fmod(h - wall_h, QUARTER);
    if (e > QUARTER / 2) e -= QUARTER;
    if (e < -QUARTER / 2) e += QUARTER;
    if (std::fabs(e) < 0.002) continue;
    double turn = std::min(std::fabs(e), blocked_speed / std::max(robot_width / 2, 0.5) * dt);  // pivoting on a corner: lever ~ half the width
    if (turn > std::fabs(best)) best = (e > 0 ? -1 : 1) * turn;
  }
  return best;
}

bool resolveRobot(double& x, double& y, double heading_rad) {
  bool blocked = false;
  std::vector<std::string> contact;
  std::vector<Poly> boxes = loaderBoxes();
  for (int iter = 0; iter < 3; iter++) {
    bool moved = false;
    std::vector<Poly> polys = robotPolys(x, y, heading_rad);
    for (const Poly& p : polys) {
      // Walls
      double dx = 0, dy = 0;
      for (int i = 0; i < 4; i++) {
        if (p.p[i].x > half) dx = std::min(dx, half - p.p[i].x);
        if (p.p[i].x < -half) dx = std::max(dx, -half - p.p[i].x);
        if (p.p[i].y > half) dy = std::min(dy, half - p.p[i].y);
        if (p.p[i].y < -half) dy = std::max(dy, -half - p.p[i].y);
      }
      if (dx != 0 || dy != 0) { x += dx; y += dy; moved = true; }
    }
    polys = robotPolys(x, y, heading_rad);
    for (const Poly& p : polys) {
      // Goals
      for (const Goal& g : goals) {
        if (std::fabs(g.x - x) > 14 || std::fabs(g.y - y) > 14) continue;
        V2 push;
        if (circlePoly(p.p, 4, {g.x, g.y}, goal_r, push)) {
          x += push.x * -1.0;
          y += push.y * -1.0;
          moved = true;
          if (std::find(contact.begin(), contact.end(), g.id) == contact.end()) contact.push_back(g.id);
        }
      }
      // Match Loads waiting in a Loader don't move
      for (const Loader& l : loaders) {
        if (l.current < 0) continue;
        V2 push;
        if (circlePoly(p.p, 4, {objs[l.current].x, objs[l.current].y}, pin_r, push)) { x -= push.x; y -= push.y; moved = true; }
      }
      for (const Poly& box : boxes) {
        V2 mtv;
        if (polyPoly(p.p, 4, box.p, 4, mtv)) { x += mtv.x; y += mtv.y; moved = true; }
      }
      // Scoring Objects stuck against something stop the robot
      for (const Obj& o : objs) {
        if (!o.jammed || !isFloorRoot(o)) continue;
        V2 c[3];
        double off[3];
        int n = subCircles(o, c, off);
        for (int k = 0; k < n; k++) {
          V2 push;
          if (circlePoly(p.p, 4, c[k], objRadius(o), push)) { x -= push.x; y -= push.y; moved = true; }
        }
      }
    }
    if (!moved) break;
    blocked = true;
  }
  // One event per bump: the push-out leaves the robot just touching, so contact flickers step to step
  for (const std::string& id : contact) {
    auto it = last_touch.find(id);
    if (it == last_touch.end() || now - it->second > 500) event("Robot touched Goal " + id);
    last_touch[id] = now;
  }
  return blocked;
}

void step(double now_ms, double x, double y, double heading_rad, const MechInputs& in) {
  // Robot speed at its edge (driving plus turning, ~6 in out): what decides if a Pin tips over
  double hit_dt = last_step_ms > 0 ? std::max(0.0, (now_ms - last_step_ms) / 1000.0) : 0;
  double hit_speed = hit_dt > 0 ? (std::hypot(x - robot_x, y - robot_y) + std::fabs(heading_rad - robot_h) * 6) / hit_dt : 0;
  now = now_ms;
  robot_x = x;
  robot_y = y;
  robot_h = heading_rad;

  // Lift and claw
  double dt = last_step_ms > 0 ? std::max(0.0, (now - last_step_ms) / 1000.0) : 0;
  last_step_ms = now;
  if (period_over) {
    lift_fall_v = std::min(LIFT_FALL_MAX, lift_fall_v + LIFT_FALL_ACCEL * dt);
    lift_h = std::max(0.0, lift_h - lift_fall_v * dt);
  } else {
    lift_h = has_lift ? std::max(0.0, std::min(lift_max, in.lift_motor_deg * lift_in_per_deg)) : 0;
  }
  if (has_claw && !period_over) {
    if (in.claw_open && !claw_was_open && held >= 0) release();
    // Piston claw: grabs only at the moment it closes. Ratchet claw: while closed and empty, its
    // rollers take whatever comes into reach, even while driving, and center it like a grab
    if (!in.claw_open && held < 0 && claw_ratchet) intake();
    if (!in.claw_open && held < 0 && (claw_was_open || claw_ratchet)) grab();
    claw_was_open = in.claw_open;
  }
  if (held >= 0) {
    V2 c = clawPoint();
    Obj& o = objs[held];
    double prev_z = o.z;
    o.x = c.x;
    o.y = c.y;
    o.z = std::max(0.0, lift_h + held_dz);
    // Lowered onto a Goal or stack it was above: it nests in (or rests on top) instead of passing through
    double floor_z = heldSupport(o);
    bool resting_on = prev_z >= floor_z - 0.05 && o.z < floor_z;
    if (resting_on) o.z = floor_z;
    if (o.lying) o.angle = robot_h + PI / 2;
    layoutAbove(held);
    // The falling cascade set it down on a Goal or stack: it's placed there (and scored if it nests)
    if (period_over && resting_on && floor_z > 0.05) release();
  }

  // The robot pushes floor objects out of its way
  std::vector<Poly> polys = robotPolys(x, y, heading_rad);
  for (size_t i = 0; i < objs.size(); i++) {
    Obj& o = objs[i];
    if (!isFloorRoot(o)) continue;
    if (std::fabs(o.x - x) > 14 || std::fabs(o.y - y) > 14) continue;
    V2 c[3];
    double off[3];
    for (int iter = 0; iter < 2; iter++) {
      int n = subCircles(o, c, off);
      double r = objRadius(o);
      bool any = false;
      for (int k = 0; k < n; k++) {
        bool knocked = false;
        for (const Poly& p : polys) {
          V2 push;
          if (circlePoly(p.p, 4, c[k], r, push) && knockOver(o, push, hit_speed)) { n = subCircles(o, c, off); any = false; knocked = true; break; }
          if (circlePoly(p.p, 4, c[k], r, push)) { moveObj(o, push, off[k]); n = subCircles(o, c, off); any = true; }
        }
        if (knocked) break;
      }
      if (!any) break;
    }
    if (o.dirty) resolveStatics((int)i);
  }
  resolvePairs();
  for (Obj& o : objs) {
    if (o.dirty && o.below < 0) layoutAbove(o.id);
    // Still overlapping the robot after being pushed out of walls and Goals: it's jammed
    o.jammed = false;
    if (!isFloorRoot(o) || std::fabs(o.x - x) > 14 || std::fabs(o.y - y) > 14) continue;
    V2 c[3];
    double off[3];
    int n = subCircles(o, c, off);
    for (int k = 0; k < n && !o.jammed; k++)
      for (const Poly& p : polys) {
        V2 push;
        if (circlePoly(p.p, 4, c[k], objRadius(o) - 0.05, push)) { o.jammed = true; break; }
      }
  }

  // The next Match Load in a Loader drops to the bottom once the last one is taken
  for (Loader& l : loaders)
    if (l.current < 0 && l.drop_at >= 0 && now >= l.drop_at) { l.drop_at = -1; spawnLoad(l); }

  // Toggle roller on the front of the robot
  double d_roller = in.roller_motor_deg - last_roller_deg;
  last_roller_deg = in.roller_motor_deg;
  V2 fwd = compass(heading_rad);
  V2 front = V2{x, y} + fwd * (robot_length / 2);
  for (Toggle& t : toggles) {
    V2 normal = t.axis == "x" ? V2{0, t.y > 0 ? 1.0 : -1.0} : V2{t.x > 0 ? 1.0 : -1.0, 0};
    double gap = half - dot(front, normal);
    double along = t.axis == "x" ? front.x - t.x : front.y - t.y;
    bool facing = dot(fwd, normal) >= std::cos(roller_max_off);
    t.touched = has_roller && gap <= roller_reach && std::fabs(along) <= toggle_len / 2 + 1 && facing;
    if (t.touched) t.angle += roller_ratio * d_roller;
    else t.angle = std::round(t.angle / 120.0) * 120.0;  // Let go: settles onto its nearest face
    std::string color = toggleColor(t.quadrant);
    if (!t.touched && color != t.last_color) {
      event("Toggle " + t.id + " is set to " + color);
      t.last_color = color;
    }
  }

  // SG7: don't touch the foam tiles on the other side of the Autonomous Line
  if (!crossed_line && config.mode == "match") {
    double side = config.alliance == "red" ? 1 : -1;
    for (const Poly& p : polys)
      for (int i = 0; i < 4; i++)
        if (side * (p.p[i].x + p.p[i].y) / std::sqrt(2.0) > auto_line_half) {
          if (!crossed_line) event("SG7: the robot crossed the Autonomous Line");
          crossed_line = true;
        }
  }
}

int matchLoadsLeft(int kind) { return kind == 0 ? loads_red_pins : (kind == 1 ? loads_blue_pins : loads_cups); }

bool insertMatchLoad(int loader_slot, int type, int pin_color) {
  bool skills = config.mode == "skills";
  if (!skills) {
    event("matchLoad() refused (SG11a): no Match Loads during a match's Autonomous Period");
    return false;
  }
  if (loader_slot < 0 || loader_slot >= (int)skills_loaders.size()) {
    event("matchLoad() refused (RSC2d): Skills Match Loads only go in the red Loaders");
    return false;
  }
  Loader* l = nullptr;
  for (Loader& candidate : loaders) if (candidate.id == skills_loaders[loader_slot]) l = &candidate;
  if (!l) return false;
  bool pin = type != 2, cup = type != 0;
  // Which Pin: the color asked for, or whichever has more left
  std::string color;
  if (pin) {
    if (pin_color == 1) color = loads_red_pins > 0 ? "red" : "";
    else if (pin_color == 2) color = loads_blue_pins > 0 ? "blue" : "";
    else color = loads_blue_pins > loads_red_pins ? "blue" : (loads_red_pins > 0 ? "red" : "");
    if (color.empty()) {
      event(std::string("matchLoad() refused (RSC4b): no ") + (pin_color == 1 ? "red/yellow " : (pin_color == 2 ? "blue/yellow " : "")) + "Pins left");
      return false;
    }
  }
  if (cup && loads_cups <= 0) { event("matchLoad() refused (RSC4b): no Cups left"); return false; }

  // The stack goes in bottom first: a Cup (opaque half up) with the Pin's colored half inside it,
  // so only yellow shows. A lone Pin goes in colored half down, yellow on top.
  std::vector<int> stack;
  if (cup) {
    Obj o;
    o.id = (int)objs.size();
    o.pin = false;
    o.opaque_up = true;
    objs.push_back(o);
    stack.push_back(o.id);
    loads_cups--;
  }
  if (pin) {
    Obj o;
    o.id = (int)objs.size();
    o.pin = true;
    o.bottom = color;
    o.top = "yellow";
    objs.push_back(o);
    stack.push_back(o.id);
    (color == "red" ? loads_red_pins : loads_blue_pins)--;
  }
  load_line << (first_load ? "" : ",") << "[" << fmt2(now / 1000.0) << "," << loads_red_pins << "," << loads_blue_pins << "," << loads_cups << "]";
  first_load = false;
  l->queue.push_back(stack);
  layoutTube(*l);
  if (l->current < 0 && l->drop_at < 0) l->drop_at = now + drop_delay_ms;
  char text[220];
  std::snprintf(text, sizeof(text), "Match Load into %s: %s (left: %d red/yellow + %d blue/yellow Pins, %d Cups)", l->id.c_str(),
                cup && pin ? ("Cup + " + color + "/yellow Pin").c_str() : (pin ? (color + "/yellow Pin").c_str() : "Cup"),
                loads_red_pins, loads_blue_pins, loads_cups);
  event(text);
  return true;
}

double castRay(double sx, double sy, double bx, double by, double best) {
  auto circle = [&](double cx, double cy, double r) {
    double fx = sx - cx, fy = sy - cy;
    double b = fx * bx + fy * by, cc = fx * fx + fy * fy - r * r;
    double disc = b * b - cc;
    if (disc < 0) return;
    double t = -b - std::sqrt(disc);
    if (t > 0 && t < best) best = t;
  };
  for (const Goal& g : goals) circle(g.x, g.y, goal_r);
  for (const Obj& o : objs) {
    if (o.state == HIDDEN || o.state == HELD || o.state == IN_TUBE || o.lying || o.below >= 0 || o.state == IN_GOAL) continue;
    circle(o.x, o.y, objRadius(o));
  }
  for (const Poly& box : loaderBoxes()) {
    double tmin = -1e9, tmax = 1e9;
    double x0 = box.p[0].x, y0 = box.p[0].y, x1 = box.p[2].x, y1 = box.p[2].y;
    bool miss = false;
    if (std::fabs(bx) < 1e-12) { if (sx < x0 || sx > x1) miss = true; }
    else { double t1 = (x0 - sx) / bx, t2 = (x1 - sx) / bx; tmin = std::max(tmin, std::min(t1, t2)); tmax = std::min(tmax, std::max(t1, t2)); }
    if (std::fabs(by) < 1e-12) { if (sy < y0 || sy > y1) miss = true; }
    else { double t1 = (y0 - sy) / by, t2 = (y1 - sy) / by; tmin = std::max(tmin, std::min(t1, t2)); tmax = std::min(tmax, std::max(t1, t2)); }
    if (!miss && tmax >= tmin && tmin > 0 && tmin < best) best = tmin;
  }
  return best;
}

void recordSample(int sample_index, double t_s) {
  for (Obj& o : objs) {
    bool changed = o.rstate != o.state || o.rlying != o.lying || std::fabs(o.rx - o.x) > 0.05 || std::fabs(o.ry - o.y) > 0.05 ||
                   std::fabs(o.rz - o.z) > 0.05 || std::fabs(o.ra - o.angle) > 0.01;
    if (!changed) continue;
    frames << (first_frame ? "" : ",") << "[" << sample_index << "," << o.id << "," << fmt2(o.x) << "," << fmt2(o.y) << ","
           << fmt2(o.z) << "," << fmt2(o.angle * 180 / PI) << "," << (o.lying ? 1 : 0) << "," << o.state << "]";
    first_frame = false;
    o.rx = o.x; o.ry = o.y; o.rz = o.z; o.ra = o.angle; o.rstate = o.state; o.rlying = o.lying;
    o.dirty = false;
  }
  for (size_t i = 0; i < toggles.size(); i++) {
    Toggle& t = toggles[i];
    // [sample, Toggle, angle, touched]: a Toggle a Robot touches isn't set to any color (SC4b)
    if (std::fabs(t.angle - t.recorded_angle) < 0.5 && t.touched == t.recorded_touched) continue;
    toggle_frames << (first_toggle ? "" : ",") << "[" << sample_index << "," << i << "," << fmt2(t.angle) << "," << (t.touched ? 1 : 0) << "]";
    first_toggle = false;
    t.recorded_angle = t.angle;
    t.recorded_touched = t.touched;
  }
  if (sample_index - last_score_sample >= 25) {
    last_score_sample = sample_index;
    Score s = computeScore(false);
    score_line << (first_score ? "" : ",") << "[" << fmt2(t_s) << "," << fmt2(s.red) << "," << fmt2(s.blue) << "," << fmt2(s.skills) << "]";
    first_score = false;
  }
}

std::string replayJson() {
  Score s = computeScore(config.mode == "skills");
  std::ostringstream out;
  out << "{\"mode\":" << jsonString(config.mode) << ",\"alliance\":" << jsonString(config.alliance)
      << ",\"field\":" << (field_text.empty() ? "null" : field_text)
      << ",\"mechanisms\":" << (mech_text.empty() ? "null" : mech_text) << ",\"objects\":[";
  for (size_t i = 0; i < objs.size(); i++) {
    const Obj& o = objs[i];
    out << (i ? "," : "") << "[" << (o.pin ? 1 : 0) << "," << jsonString(o.bottom) << "," << jsonString(o.top) << "," << (o.opaque_up ? 1 : 0) << "]";
  }
  out << "],\"frames\":[" << frames.str() << "],\"toggles\":[" << toggle_frames.str() << "],\"events\":[" << events.str()
      << "],\"loadsLeft\":[" << load_line.str() << "],\"loadsStart\":[" << loads_start[0] << "," << loads_start[1] << "," << loads_start[2] << "],\"scoreTimeline\":[" << score_line.str() << "],\"score\":{\"red\":" << fmt2(s.red) << ",\"blue\":" << fmt2(s.blue)
      << ",\"skills\":" << fmt2(s.skills) << ",\"midfield\":" << (s.midfield ? "true" : "false")
      << ",\"perimeter\":" << (s.perimeter ? "true" : "false") << ",\"crossedLine\":" << (crossed_line ? "true" : "false")
      << ",\"awpHalves\":" << s.awp_halves << ",\"awpGoals\":" << s.awp_goals << ",\"awpNeedHalves\":" << points.awp_halves
      << ",\"awpNeedGoals\":" << points.awp_goals << ",\"lines\":[";
  for (size_t i = 0; i < s.lines.size(); i++) out << (i ? "," : "") << jsonString(s.lines[i]);
  out << "]}}";
  return out.str();
}

std::string scoreSummary() {
  Score s = computeScore(config.mode == "skills");
  std::ostringstream out;
  if (config.mode == "skills") {
    out << "  Skills score: " << (int)std::round(s.skills) << (s.midfield ? " (includes 8 for ending in the Midfield)" : "") << "\n";
  } else {
    out << "  Autonomous Period score: red " << (int)s.red << ", blue " << (int)s.blue;
    if (s.red > s.blue) out << " -> red wins the Autonomous Bonus";
    else if (s.blue > s.red) out << " -> blue wins the Autonomous Bonus";
    else out << " -> tie (6 each)";
    if (crossed_line) out << " (but SG7: crossing the Autonomous Line gives the Bonus to the other Alliance)";
    out << "\n  Autonomous Win Point progress (this robot only): " << s.awp_halves << "/" << points.awp_halves
        << " Pin Halves, " << s.awp_goals << "/" << points.awp_goals << " Goals with 2+, "
        << (s.perimeter ? "touching the perimeter (not allowed)" : "not touching the perimeter") << "\n";
  }
  for (const std::string& line : s.lines) out << "    " << line << "\n";
  if (s.lines.empty()) out << "    (no Pins Scored)\n";
  if (!event_lines.empty()) {
    out << "  What happened:\n";
    for (const std::string& e : event_lines) out << "    " << e << "\n";
  }
  return out.str();
}

}  // namespace game
}  // namespace rwsim
