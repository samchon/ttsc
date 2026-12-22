package linthost

import (
  "encoding/binary"
  "encoding/json"
  "os"
  "path/filepath"
  "testing"
)

// TestSettledFormatsHoldOnlyWhatStillCounts verifies which formatted texts the
// store may answer for, and that it neither grows nor writes without a reason.
//
//  1. Identify one text under another name, text, rule and option. Each differs.
//     A rule that formats nothing and a format rule that is off change nothing.
//  2. Format a text that settles, one that never does, one whose rule breaks it
//     and one with a syntax error. Only the first is remembered.
//  3. Fill the editor's store to its limit and add one more text. A command's
//     store, whose texts are the files of one project, has no limit.
//  4. Save. The file holds what the command met, not what it only read. An
//     unchanged store writes nothing.
//
// @evidence contracts/testing.md#behavioral-verification The store and the per-file formatter run themselves; the identities, the remembered texts and the bytes on disk are what later commands read.
// @evidence contracts/testing.md#independent-expectations What decides a formatted text is known from the formatter's inputs. The number of texts and the digest size give each expected size.
// @evidence contracts/testing.md#distinguishing-cases Every premise changes alone. The refused texts stand beside one that settles, and the limit is met once and exceeded once.
// @evidence contracts/testing.md#execution-ownership Two small files in a folder the test removes; everything else stays in memory.
func TestSettledFormatsHoldOnlyWhatStillCounts(t *testing.T) {
  identify := func(name, text string, rules RuleConfig, options RuleOptionsMap) settledFormat {
    engine := NewEngineWithResolver(InlineRuleResolver{Rules: rules, Options: options})
    return fileFormatter{engine: engine, cycle: &cycleMemo{}}.settledFormatOf(name, text)
  }
  one, two := json.RawMessage(`{"tabWidth":2}`), json.RawMessage(`{"tabWidth":4}`)
  rules, options := RuleConfig{"format/indent": SeverityWarn}, RuleOptionsMap{"format/indent": one}
  base := identify("/a.ts", "a;\n", rules, options)
  for what, other := range map[string]settledFormat{
    "name":   identify("/a.tsx", "a;\n", rules, options),
    "text":   identify("/a.ts", "a;", rules, options),
    "option": identify("/a.ts", "a;\n", rules, RuleOptionsMap{"format/indent": two}),
    "rule":   identify("/a.ts", "a;\n", RuleConfig{"format/whitespace": SeverityWarn}, RuleOptionsMap{"format/whitespace": one}),
  } {
    if other == base {
      t.Errorf("another %s keeps the identity", what)
    }
  }
  for what, other := range map[string]RuleConfig{
    "a lint rule":           {"format/indent": SeverityWarn, "no-var": SeverityError},
    "a format rule off":     {"format/indent": SeverityWarn, "format/whitespace": SeverityOff},
    "the severity of a hit": {"format/indent": SeverityError},
  } {
    if identify("/a.ts", "a;\n", other, options) != base {
      t.Errorf("%s changes the identity", what)
    }
  }

  forth, back, breaking := alternatingForth.name, alternatingBack.name, breakingFormatRule{}.Name()
  store, err := collectConfigStore(map[string]any{
    "format": map[string]any{},
    "rules":  map[string]any{forth: "error", back: "error", breaking: "error"},
  }, "/project", "")
  if err != nil {
    t.Fatal(err)
  }
  engine, err := newFormatEngine(store, "/project")
  if err != nil {
    t.Fatal(err)
  }
  for _, row := range []struct {
    text     string
    remember int
  }{
    {"const a = 1\n", 1},
    {"const x = 0\n", 0},
    {"const broken = 1\n", 0},
    {"const = ;\n", 0},
  } {
    formatter := fileFormatter{engine: engine, currentDirectory: "/project", cycle: &cycleMemo{}, settled: newSettledFormats()}
    formatter.formatText("/project/a.ts", row.text)
    if got := len(formatter.settled.met); got != row.remember {
      t.Errorf("%q leaves %d settled texts, want %d", row.text, got, row.remember)
    }
  }

  numbered := func(i int) (text settledFormat) {
    binary.BigEndian.PutUint32(text[:], uint32(i))
    return text
  }
  for path, want := range map[string]int{"": 1, "file": settledFormatsLimit + 1} {
    s := newSettledFormats()
    s.path = path
    for i := range settledFormatsLimit {
      s.add(numbered(i))
    }
    if len(s.met) != settledFormatsLimit {
      t.Errorf("store %q holds %d texts at its limit, want %d", path, len(s.met), settledFormatsLimit)
    }
    s.add(numbered(settledFormatsLimit))
    if len(s.met) != want || !s.holds(numbered(settledFormatsLimit)) {
      t.Errorf("store %q holds %d texts past its limit, want %d with the last", path, len(s.met), want)
    }
  }

  s := newSettledFormats()
  s.path = filepath.Join(t.TempDir(), "format")
  s.stored[numbered(1)], s.stored[numbered(2)] = struct{}{}, struct{}{}
  if !s.holds(numbered(1)) || !s.holds(numbered(2)) {
    t.Fatal("a stored text is not known")
  }
  s.save()
  if _, err := os.Stat(s.path); !os.IsNotExist(err) {
    t.Errorf("an unchanged store was written: %v", err)
  }
  clear(s.met)
  s.holds(numbered(1))
  s.save()
  body, err := os.ReadFile(s.path)
  if err != nil {
    t.Fatal(err)
  }
  met := numbered(1)
  if want := string(s.host[:]) + string(met[:]); string(body) != want {
    t.Errorf("the file holds %x, want %x", body, want)
  }
}
