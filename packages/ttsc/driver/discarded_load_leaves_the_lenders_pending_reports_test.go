package driver

import "testing"

// TestDiscardedLoadLeavesTheLendersPendingReports verifies that a load nobody
// keeps does not change what the Program it started from still has to answer.
//
// A resident host loads from its previous Program and can fail behind the
// diagnostics, for example when it cannot publish the answer. It then keeps the
// previous Program. Both had shared one record of pending reports, so the
// discarded load consumed the report of a missing global type and the next load
// was clean, although a file still raised it (#3613).
//
//  1. Load two generators over a library without IterableIterator, then break
//     the first with a syntax error, which leaves its report pending.
//  2. Repair it, load from that Program, ask for diagnostics and drop the load.
//  3. End the need of the first generator, load from the same Program again and
//     require the report of a cold load, which the second generator raises.
//
// @evidence contracts/testing.md#behavioral-verification Real loads lend from one Program as a resident host does, and the second one's report is read.
// @evidence contracts/testing.md#independent-expectations A cold load supplies each report, and the authored sources decide that TS2318 belongs to it.
// @evidence contracts/testing.md#distinguishing-cases The discarded load stores the report with a file that no longer needs it in the next one, so only the pending record can bring it back.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over an in-memory project whose Sessions the test closes; no native binary starts.
func TestDiscardedLoadLeavesTheLendersPendingReports(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  const generator = "export function* walk() {\n  yield 1;\n}\n"
  write("src/a.ts", generator)
  write("src/b.ts", generator)
  options := LoadProgramOptions{ForceNoEmit: true, IncrementalDiagnostics: true, SingleThreaded: true}
  lender := openResidentSession(t, root, options)
  defer func() { _ = lender.Close() }()
  if first := lender.Program().Diagnostics(); !containsCode(first, 2318) {
    t.Fatalf("the fixture must miss a global type: %v", first)
  }
  const broken = "export const = ;\n"
  lender.Apply(write("src/a.ts", broken), broken)
  assertMatchesCold(t, root, "a syntax error", lender.Program(), lender.Program().Diagnostics())

  options.LendFrom = lender.Program()
  for _, load := range []struct{ name, text string }{
    {"the discarded load", "// repaired\n" + generator},
    {"the next load", "export const walk = 1;\n"},
  } {
    write("src/a.ts", load.text)
    session := openResidentSession(t, root, options)
    report := session.Program().Diagnostics()
    assertMatchesCold(t, root, load.name, session.Program(), report)
    if !containsCode(report, 2318) {
      t.Errorf("%s misses the global type that src/b.ts needs", load.name)
    }
    _ = session.Close()
  }
}
