package compiler_test

import (
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationReusesPendingOutputs verifies that reaching a script
// already queued for emit incurs no repeated allocation (#3169).
//
//  1. Load a project with scripts and declarations.
//  2. Add and repeat work on a fresh snapshot, including a pending diagnostic
//     and a consumed build information request.
//
// @evidence contracts/testing.md#behavioral-verification The test observes the pending queue used when a declaration reaches an importer.
// @evidence contracts/testing.md#independent-expectations A repeated mark cannot change an already complete queue. A newly requested kind must join the existing kind.
// @evidence contracts/testing.md#distinguishing-cases The unit covers new work, repeated work and outstanding side effects on identical kinds.
// @evidence contracts/testing.md#execution-ownership The unit uses a private resident project and counts allocations without a subprocess or wall clock.
func TestResidentCompilationReusesPendingOutputs(t *testing.T) {
  project := openResidentProject(t, nil, `"strict":true,"incremental":true`)
  if result := project.host.Compile(ResidentChange{}); result.Declined || result.Status != 0 {
    t.Fatalf("initial compile: %+v", result)
  }
  CheckPendingOutputs(t, project.program())
}
