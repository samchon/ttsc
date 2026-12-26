package compiler_test

import (
  "context"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationDefersCheckedDeclarations verifies a fixed check
// releases pending outputs only after declaration diagnostics run (#3306).
//
//  1. Check a project, rest and edit one body. Inspect the pending queue.
//  2. Hide a private field behind a syntax error and a semantic error.
//  3. Repair just the blocker, repeat the declaration error and repair it.
//  4. Enable incremental mode with and without a saved document.
//
// @evidence contracts/testing.md#behavioral-verification The resident command runs the declaration pass and writes its own build information. The unit counts entries on the held snapshot.
// @evidence contracts/testing.md#independent-expectations A private field prevents declaration of the exported class. The fresh compiler supplies each diagnostic and the pending file IDs and kinds.
// @evidence contracts/testing.md#distinguishing-cases A skipped pass must keep work. A completed pass with an error keeps the diagnostic alone. Restored build information can already record completed writes.
// @evidence contracts/testing.md#execution-ownership Go unit with private in-memory project disks and upstream commands in the same process.
func TestResidentCompilationDefersCheckedDeclarations(t *testing.T) {
  const plain = `"strict":true,"declaration":true`
  const incremental = plain + `,"incremental":true`
  p := openResidentProject(t, []string{"--noEmit"}, plain)
  p.compile("first", ResidentChange{})
  var client ResidentDiagnostics
  client.Diagnostics(context.Background(), p.program())
  queue := func(stage string, blocked bool) {
    t.Helper()
    commands, _ := PendingOutputCounts(p.host, &client)
    if blocked && commands == 0 {
      t.Errorf("%s lost blocked declaration checks", stage)
    } else if !blocked && commands != 0 {
      t.Errorf("fixed check retained completed declaration outputs: %s keys=%d", stage, commands)
    }
  }
  queue("first", false)
  p.host.Rest()
  queue("rest", false)
  edit := func(stage string, paths ...string) ResidentCompilationResult {
    return p.compile(stage, ResidentChange{Complete: true, Paths: paths})
  }
  edit("body", p.edit("src/value.ts", 1))
  queue("body", false)
  for _, variant := range []int{3, 2} {
    blocked := edit("blocked", p.edit("src/value.ts", variant), p.edit("src/other.ts", 3))
    if blocked.Status == 0 || strings.Contains(blocked.Output, "TS4094") {
      t.Fatalf("expected an earlier error: %+v", blocked)
    }
    queue("blocked", true)
    p.host.Rest()
    for _, paths := range [][]string{{p.edit("src/value.ts", 0)}, nil} {
      result := edit("private field", paths...)
      if !strings.Contains(result.Output, "TS4094") {
        t.Fatalf("missing private field diagnostic: %+v", result)
      }
      queue("private field", false)
    }
    edit("repair export", p.edit("src/other.ts", 0))
    queue("repaired", false)
  }

  for _, mode := range []struct {
    options string
    variant int
  }{{incremental, 0}, {incremental, 2}, {incremental + `,"declarationMap":true,"sourceMap":true`, 0}} {
    next := openResidentProject(t, []string{"--noEmit"}, plain)
    next.edit("src/value.ts", mode.variant)
    next.compile("fixed", ResidentChange{})
    next.configure(mode.options)
    next.compile("first build information", ResidentChange{Invalidate: true})
    next.buildInformation()
  }
  restored := openResidentProject(t, nil, incremental)
  restored.compile("write outputs", ResidentChange{})
  restored.buildInformation()
  restored.options.Args = append(restored.options.Args, "--noEmit")
  restored.host = NewResidentCompilation(restored.options)
  restored.configure(plain)
  restored.compile("fixed before restore", ResidentChange{})
  restored.configure(incremental)
  restored.compile("restore completed writes", ResidentChange{Invalidate: true})
}
