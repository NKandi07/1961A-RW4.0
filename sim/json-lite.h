// A small JSON reader for the simulator's data files (sim/field/*.json, sim/robot-mechanisms.json,
// sim/routes.json). Reads the whole file into a tree of Values. Not a general-purpose library:
// numbers are doubles and errors just report where parsing stopped.
#pragma once
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <map>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

namespace rwsim {
namespace json {

struct Value {
  enum Kind { NUL, BOOL, NUMBER, STRING, ARRAY, OBJECT } kind = NUL;
  bool b = false;
  double n = 0;
  std::string s;
  std::vector<Value> items;
  std::vector<std::pair<std::string, Value>> fields;

  bool isNull() const { return kind == NUL; }
  bool isArray() const { return kind == ARRAY; }
  bool isObject() const { return kind == OBJECT; }
  size_t size() const { return kind == ARRAY ? items.size() : (kind == OBJECT ? fields.size() : 0); }
  const Value& operator[](size_t i) const { static Value none; return (kind == ARRAY && i < items.size()) ? items[i] : none; }
  const Value& operator[](const std::string& key) const {
    static Value none;
    if (kind != OBJECT) return none;
    for (const auto& f : fields) if (f.first == key) return f.second;
    return none;
  }
  bool has(const std::string& key) const {
    if (kind != OBJECT) return false;
    for (const auto& f : fields) if (f.first == key) return true;
    return false;
  }
  double num(double fallback = 0) const { return kind == NUMBER ? n : fallback; }
  bool boolean(bool fallback = false) const { return kind == BOOL ? b : fallback; }
  std::string str(const std::string& fallback = "") const { return kind == STRING ? s : fallback; }
};

class Parser {
  const std::string& text;
  size_t at = 0;
  std::string error;

  void skip() {
    while (at < text.size() && (text[at] == ' ' || text[at] == '\n' || text[at] == '\r' || text[at] == '\t')) at++;
  }
  bool fail(const std::string& why) {
    if (error.empty()) {
      size_t line = 1;
      for (size_t i = 0; i < at && i < text.size(); i++) if (text[i] == '\n') line++;
      error = why + " (line " + std::to_string(line) + ")";
    }
    return false;
  }
  bool parseString(std::string& out) {
    if (text[at] != '"') return fail("expected a string");
    at++;
    while (at < text.size() && text[at] != '"') {
      char c = text[at++];
      if (c == '\\' && at < text.size()) {
        char e = text[at++];
        if (e == 'n') out += '\n';
        else if (e == 't') out += '\t';
        else if (e == 'u' && at + 4 <= text.size()) {
          unsigned code = (unsigned)std::strtoul(text.substr(at, 4).c_str(), nullptr, 16);
          at += 4;
          if (code < 0x80) out += (char)code;
          else if (code < 0x800) { out += (char)(0xC0 | (code >> 6)); out += (char)(0x80 | (code & 0x3F)); }
          else { out += (char)(0xE0 | (code >> 12)); out += (char)(0x80 | ((code >> 6) & 0x3F)); out += (char)(0x80 | (code & 0x3F)); }
        } else out += e;
      } else out += c;
    }
    if (at >= text.size()) return fail("unterminated string");
    at++;
    return true;
  }
  bool parseValue(Value& v) {
    skip();
    if (at >= text.size()) return fail("unexpected end of file");
    char c = text[at];
    if (c == '{') {
      v.kind = Value::OBJECT;
      at++;
      skip();
      if (at < text.size() && text[at] == '}') { at++; return true; }
      while (true) {
        skip();
        std::string key;
        if (!parseString(key)) return false;
        skip();
        if (at >= text.size() || text[at] != ':') return fail("expected ':'");
        at++;
        v.fields.emplace_back(key, Value());
        if (!parseValue(v.fields.back().second)) return false;
        skip();
        if (at < text.size() && text[at] == ',') { at++; continue; }
        if (at < text.size() && text[at] == '}') { at++; return true; }
        return fail("expected ',' or '}'");
      }
    }
    if (c == '[') {
      v.kind = Value::ARRAY;
      at++;
      skip();
      if (at < text.size() && text[at] == ']') { at++; return true; }
      while (true) {
        v.items.emplace_back();
        if (!parseValue(v.items.back())) return false;
        skip();
        if (at < text.size() && text[at] == ',') { at++; continue; }
        if (at < text.size() && text[at] == ']') { at++; return true; }
        return fail("expected ',' or ']'");
      }
    }
    if (c == '"') { v.kind = Value::STRING; return parseString(v.s); }
    if (text.compare(at, 4, "true") == 0) { v.kind = Value::BOOL; v.b = true; at += 4; return true; }
    if (text.compare(at, 5, "false") == 0) { v.kind = Value::BOOL; v.b = false; at += 5; return true; }
    if (text.compare(at, 4, "null") == 0) { v.kind = Value::NUL; at += 4; return true; }
    const char* start = text.c_str() + at;
    char* end = nullptr;
    double number = std::strtod(start, &end);
    if (end == start) return fail(std::string("unexpected character '") + c + "'");
    v.kind = Value::NUMBER;
    v.n = number;
    at += (size_t)(end - start);
    return true;
  }

 public:
  explicit Parser(const std::string& source) : text(source) {}
  bool parse(Value& out, std::string& err) {
    bool ok = parseValue(out);
    skip();
    if (ok && at != text.size()) ok = fail("extra text after the JSON");
    err = error;
    return ok;
  }
};

// Reads a JSON file. Returns false (with a reason in err) if it can't be opened or parsed.
inline bool loadFile(const std::string& path, Value& out, std::string& err) {
  std::ifstream in(path, std::ios::binary);
  if (!in) { err = "can't open " + path; return false; }
  std::stringstream buffer;
  buffer << in.rdbuf();
  std::string text = buffer.str();
  Parser parser(text);
  if (!parser.parse(out, err)) { err = path + ": " + err; return false; }
  return true;
}

}  // namespace json
}  // namespace rwsim
