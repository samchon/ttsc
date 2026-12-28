package core

import (
  "runtime/debug"
  "testing"
)

// TestCompilerSettingsFollowTheirInput verifies the bridged core helpers refuse
// what they cannot use and apply what they can.
//
//  1. Print a value as indented JSON and refuse one JSON cannot hold.
//  2. Test the compiler's version against ranges, one of them no range.
//  3. Choose the concurrency of single-threaded and of free work.
//  4. Apply a stack limit from the environment and ignore unusable ones.
//
// @evidence contracts/testing.md#behavioral-verification Calls each bridged helper and reads its answer, or the runtime's own record of the limit it set.
// @evidence contracts/testing.md#independent-expectations The JSON text, verdicts and byte limit are literal.
// @evidence contracts/testing.md#distinguishing-cases A function beside a map, an unreadable range beside a satisfied and a missed one, and an absent, malformed and negative limit beside a usable one separate refusal from work.
// @evidence contracts/testing.md#execution-ownership In-package Go unit. It restores the stack limit of its process, and the test framework restores the environment.
func TestCompilerSettingsFollowTheirInput(t *testing.T) {
  if text, err := StringifyJson(map[string]int{"one": 1}, "", "  "); err != nil || text != "{\n  \"one\": 1\n}" {
    t.Errorf("JSON %q (%v)", text, err)
  }
  if text, err := StringifyJson(func() {}, "", ""); err == nil {
    t.Errorf("a function was printed as %q", text)
  }
  for text, want := range map[string]bool{">=5": true, "<5": false, "newest!": false} {
    if got := TypeScriptVersionSatisfiesRange(text); got != want {
      t.Errorf("version range %q: %v, want %v", text, got, want)
    }
  }
  if single, free := WorkGroupConcurrency(true), WorkGroupConcurrency(false); single != 1 || free != 0 {
    t.Errorf("concurrency %d and %d, want 1 and 0", single, free)
  }

  const kept, asked = 700 << 20, 600 << 20
  original := debug.SetMaxStack(kept)
  defer debug.SetMaxStack(original)
  for text, want := range map[string]int{"": kept, "many": kept, "-1": kept, "629145600": asked} {
    debug.SetMaxStack(kept)
    t.Setenv("TS_GO_DEBUG_STACK_LIMIT", text)
    ApplyDebugStackLimit()
    if got := debug.SetMaxStack(kept); got != want {
      t.Errorf("limit %q left %d bytes, want %d", text, got, want)
    }
  }
}
