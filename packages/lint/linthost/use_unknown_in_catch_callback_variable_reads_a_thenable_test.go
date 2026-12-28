package linthost

import (
  "slices"
  "strings"
  "testing"
)

// TestUseUnknownInCatchCallbackVariableReadsAThenable verifies the rule reads
// the callback of `catch` only on a value whose `then` takes a callback.
//
// A `then` method that takes none settles nothing, and its `catch` hands over no
// rejection. The rule still asked for `unknown` there.
//
//  1. Declare one value for each kind of receiver.
//  2. Pass `catch` a callback whose parameter is `any`.
//  3. Compare the receivers of the reported calls.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on a checked Program and returns its findings.
// @evidence contracts/testing.md#independent-expectations `isThenableType` of ts-api-utils, which the upstream rule asks, requires a callable first parameter.
// @evidence contracts/testing.md#distinguishing-cases Each thenable stands beside a type that differs only in the parameter of its `then`.
// @evidence contracts/testing.md#execution-ownership One text held in memory is checked by the lint Go process.
func TestUseUnknownInCatchCallbackVariableReadsAThenable(t *testing.T) {
  type receiver struct {
    typeText string
    thenable bool
  }
  receivers := []receiver{
    {"Promise<void>", true},
    {"Promise<void> | { catch(h: Handler): void }", true},
    {"Promise<void> & { tag: 1 }", true},
    {"{ then(done: () => void): void; catch(h: Handler): void }", true},
    {"{ then(): void; catch(h: Handler): void }", false},
    {"{ then(done: string): void; catch(h: Handler): void }", false},
    {"{ then: string; catch(h: Handler): void }", false},
    {"{ catch(h: Handler): void }", false},
    {"any", false},
    {"unknown", false},
  }
  var source strings.Builder
  source.WriteString("type Handler = (error: any) => void;\n")
  for _, receiver := range receivers {
    source.WriteString("{ const value = null! as " + receiver.typeText + "; value.catch((error: any) => {}); }\n")
  }
  _, _, findings := runRuleFindingsSnapshot(t, "typescript/use-unknown-in-catch-callback-variable", source.String(), nil)
  var lines []int
  for _, finding := range findings {
    lines = append(lines, strings.Count(source.String()[:finding.Pos], "\n"))
  }
  for index, receiver := range receivers {
    if got := slices.Contains(lines, index+1); got != receiver.thenable {
      t.Errorf("catch of %s: reported %t, want %t", receiver.typeText, got, receiver.thenable)
    }
  }
}
