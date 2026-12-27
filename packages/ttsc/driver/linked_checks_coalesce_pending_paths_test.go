package driver

import (
  "slices"
  "testing"
)

// TestLinkedChecksCoalescePendingPaths verifies that reports accumulate by
// exact spelling until a linked check consumes them (#3209).
//
//  1. Keep the linked answer current across repeated reports of one edit.
//  2. Add a different spelling and an empty partial report.
//  3. Invalidate the answer and check the ordered changes at the plugin.
//  4. Report the same paths in reverse order in a new period.
//
// @evidence contracts/testing.md#behavioral-verification A resident Program answers cached diagnostic queries and a linked check reads the change set at invalidation.
// @evidence contracts/testing.md#independent-expectations Three distinct spellings must arrive once in first-seen order. An empty partial report still withdraws completeness.
// @evidence contracts/testing.md#distinguishing-cases Repeated and interleaved names, case variants, empty reports and reuse after consumption separate retention from dropping information.
// @evidence contracts/testing.md#execution-ownership An in-memory session and an owned check record every observation. No watcher or process starts.
func TestLinkedChecksCoalescePendingPaths(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  write("src/a.ts", "export const a = 1;")
  check := &movedCheck{root: root}
  session := openResidentSession(t, root, LoadProgramOptions{
    ForceNoEmit: true, IncrementalDiagnostics: true,
    LinkedPlugins: &[]PluginEntry{{Name: "moved", Stage: "check", Plugin: check}},
  })
  defer session.Close()
  p := session.Program()
  p.plugins.checkDiagnostics = "1"
  p.Diagnostics()
  check.notes = nil
  a, b, upper := root+"/src/a.ts", root+"/src/b.ts", root+"/src/A.ts"
  p.ReportChanges(nil, true)
  if paths, complete := p.ReportedChanges(); len(paths) != 0 || !complete {
    t.Fatal("lost a complete empty report")
  }
  for range 1024 {
    p.ReportChanges([]string{a}, true)
    p.Diagnostics()
  }
  if paths, complete := p.ReportedChanges(); !complete || len(paths) != 1 || paths[0] != a || check.notes != nil {
    t.Fatalf("pending paths after cached queries = %d, want 1", len(paths))
  }
  p.ReportChanges([]string{b, a, upper, b}, true)
  p.ReportChanges(nil, false)
  p.ReportChanges([]string{upper}, true)
  if paths, complete := p.ReportedChanges(); complete || !slices.Equal(paths, []string{a, b, upper}) {
    t.Fatalf("pending paths=%q complete=%v", paths, complete)
  }
  p.InvalidateLinkedDiagnostics()
  p.Diagnostics()
  if len(check.notes) == 0 || check.notes[0] != "src/a.ts src/b.ts src/A.ts unknown" {
    t.Fatalf("delivered %q", check.notes)
  }
  if paths, complete := p.ReportedChanges(); paths != nil || complete {
    t.Fatal("a consumed report survived")
  }
  p.ReportChanges([]string{upper, b, b, a}, true)
  if paths, complete := p.ReportedChanges(); !complete || !slices.Equal(paths, []string{upper, b, a}) {
    t.Fatalf("next period paths=%q complete=%v", paths, complete)
  }
}
