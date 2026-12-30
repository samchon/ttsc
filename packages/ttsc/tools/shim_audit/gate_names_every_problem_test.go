package main

import (
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestGateNamesEveryProblem verifies the gate and the report name each gap with
// its reason, and the gate names baseline entries that decide nothing.
//
// A gate that failed without the symbol would leave its reader to repeat the
// audit by hand. A baseline that cannot be read must not be replaced, because
// it holds reasons that nobody can compute.
//
//  1. Check one gap of each kind, one empty reason and unused entries.
//  2. Compare the report of the same gaps, as text and as markdown.
//  3. Refuse a baseline that is no JSON or no file, and leave it unchanged.
//
// @evidence contracts/testing.md#behavioral-verification Calls the gate, the baseline writer and the report, and reads the messages and files they leave.
// @evidence contracts/testing.md#independent-expectations Each line of the messages is written in the case from the authored gaps.
// @evidence contracts/testing.md#distinguishing-cases Each kind of gap occurs once. A used exemption stands beside an unused and an empty one, and a missing baseline beside an unreadable one.
// @evidence contracts/testing.md#execution-ownership The Go unit works on authored findings and its own temporary files. It loads no package.
func TestGateNamesEveryProblem(t *testing.T) {
  findings := []finding{
    {"ENUM", "ast", "Second", "a missing sibling"},
    {"ENUM_REMOVED", "ast", "Gone", "a removed constant"},
    {"FUNC", "core", "Count", "a hidden function"},
    {"ESCAPE", "core", "Hidden", "a type without a name"},
    {"ENUM?", "vfs", "Early", "a type-only enum"},
  }
  surface := newProducerSurface()
  for _, name := range []string{"Token", "Blank", "Root"} {
    surface.add(flowConsume, flowType{pkg: "core", name: name}, "core.Use"+name)
  }
  directory := t.TempDir()
  baseline := writeSource(t, directory, "baseline.json", `{
  "accepted": ["FUNC|core|Exposed"],
  "producer_exemptions": { "core.Blank": " ", "core.Root": "The caller owns it.", "core.Unused": "The caller owned it.", "nowhere": "It has no package." }
}`)
  notes, err := runCheck(findings, surface, baseline)
  if want := []string{
    "note: 1 baseline entr(y/ies) no longer match a gap; prune with -write-baseline",
    "note: unused producer exemptions: core.Blank, core.Unused, nowhere",
  }; !slices.Equal(notes, want) {
    t.Errorf("the gate notes %q, want %q", notes, want)
  }
  if err == nil {
    t.Fatal("the gate accepted every gap")
  }
  for _, line := range []string{
    "FAIL — 1 enum-family member(s) of an EXPOSED enum are not re-exported.",
    "    ENUM   ast.Second",
    "FAIL — 1 previous public constant(s) are absent from upstream. Resolve their migration before generation.",
    "    ENUM_REMOVED ast.Gone",
    "FAIL — 2 new reachable gap(s) not in the baseline.",
    "    FUNC   core.Count — a hidden function",
    "    ESCAPE core.Hidden — a type without a name",
    "FAIL — 2 consumed compiler object(s) have no public producer.",
    "    PRODUCER core.Blank — consumed by core.UseBlank but no reachable public shim operation produces it",
    "    PRODUCER core.Token — consumed by core.UseToken but no reachable public shim operation produces it",
    "FAIL — 1 producer exemption(s) have an empty rationale.",
    "    PRODUCER-EXEMPTION core.Blank",
  } {
    if !slices.Contains(strings.Split(err.Error(), "\n"), line) {
      t.Errorf("the gate lacks the line %q:\n%v", line, err)
    }
  }
  if strings.Contains(err.Error(), "core.Root") || strings.Contains(err.Error(), "Early") {
    t.Errorf("the gate refuses an explained root or a type-only enum:\n%v", err)
  }
  absent := filepath.Join(directory, "absent.json")
  if notes, err := runCheck(nil, newProducerSurface(), absent); err != nil || len(notes) != 1 || !strings.HasPrefix(notes[0], "WARNING no baseline at "+absent) {
    t.Errorf("without a baseline the gate notes %q (%v)", notes, err)
  }

  pool := []finding{{"UNEXPORTED", "core", "Owner.read", "()"}, {"UNEXPORTED", "core", "Owner.write", "()"}}
  for _, format := range []struct {
    markdown bool
    lines    []string
    others   []string
  }{
    {false, []string{
      "=== Shim closure audit ===", "[ENUM ] ast.Second — a missing sibling", "[ENUM_REMOVED] ast.Gone — a removed constant",
      "[FUNC ] core.Count — a hidden function", "[ESCAPE] core.Hidden — a type without a name",
      "  vfs              1", "  core             2",
    }, []string{"| Kind", "vfs.Early"}},
    {true, []string{
      "# Shim closure audit", "| Kind | Pkg | Symbol | Detail |", "| ENUM | ast | `Second` | a missing sibling |", "| ENUM_REMOVED | ast | `Gone` | a removed constant |",
      "| FUNC | core | `Count` | a hidden function |", "| ESCAPE | core | `Hidden` | a type without a name |",
      "  vfs              1", "  core             2",
    }, []string{"===", "Early"}},
  } {
    text := report(findings, pool, format.markdown)
    lines := strings.Split(text, "\n")
    want := append(format.lines, "Tier 1 ENUM-COMPATIBILITY (near-certain bugs): 2 | Tier 2 FUNC/PRODUCER: 1 | Tier 3 ESCAPE: 1 | Tier 4 type-only enums: 1 | Unexported demand pool: 2")
    for _, line := range want {
      if !slices.Contains(lines, line) {
        t.Errorf("the report (markdown %v) lacks the line %q:\n%s", format.markdown, line, text)
      }
    }
    for _, other := range format.others {
      if strings.Contains(text, other) {
        t.Errorf("the report (markdown %v) holds %q:\n%s", format.markdown, other, text)
      }
    }
  }

  const malformed = "{ \"producer_exemptions\": "
  broken := writeSource(t, directory, "broken.json", malformed)
  for _, path := range []string{broken, directory} {
    if notes, err := runCheck(nil, surface, path); err == nil {
      t.Errorf("the baseline %s was read, with the notes %q", path, notes)
    }
    if err := runWriteBaseline(findings, path); err == nil {
      t.Errorf("the baseline %s was replaced", path)
    }
  }
  if text, err := os.ReadFile(broken); err != nil || string(text) != malformed {
    t.Errorf("the malformed baseline holds %q (%v)", text, err)
  }
  if err := runWriteBaseline(findings, filepath.Join(directory, "absent", "baseline.json")); err == nil {
    t.Error("a baseline was written into a folder that does not exist")
  }
}
