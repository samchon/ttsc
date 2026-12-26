package compiler_test

import (
  "context"
  "encoding/json"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationReleasesDormantScripts verifies that a fixed check
// can carry all its unwritten scripts without copying a per-file queue (#3292).
//
//  1. Compare command and diagnostic queues after the first check and rest.
//  2. Edit one body, break a reader and repair it. Compare each reply with tsc.
//  3. Enable incremental output and inspect the scripts waiting on disk.
//  4. Keep queues for mutable commands and declarations. Verify actual emit.
//
// @evidence contracts/testing.md#behavioral-verification The resident command checks real source edits and writes the build information read by the test.
// @evidence contracts/testing.md#independent-expectations A fresh tsc supplies diagnostics and pending file IDs and kinds. Only the four implementation files need scripts when incremental output first turns on.
// @evidence contracts/testing.md#distinguishing-cases A body edit keeps its reader valid. A type change affects both files. Config and response-file switches may enable output again.
// @evidence contracts/testing.md#execution-ownership The resident and one-shot compilers run in the Go unit on independent in-memory disks.
func TestResidentCompilationReleasesDormantScripts(t *testing.T) {
  const plain = `"strict":true,"declaration":false`
  project := openResidentProject(t, []string{"--noEmit"}, plain)
  var client ResidentDiagnostics
  check := func(stage string, change ResidentChange, checked int) {
    t.Helper()
    result := project.compile(stage, change)
    if result.Checked != checked {
      t.Errorf("%s checked %d files, want %d", stage, result.Checked, checked)
    }
    client.Diagnostics(context.Background(), project.program())
    for _, rest := range []bool{false, true} {
      if rest {
        project.host.Rest()
      }
      command, query := PendingOutputCounts(project.host, &client)
      if command != 0 {
        t.Errorf("fixed check retained dormant scripts: %s rest=%t keys=%d", stage, rest, command)
      }
      if query == 0 {
        t.Errorf("%s lost the diagnostic client's pending outputs", stage)
      }
    }
  }
  check("load", ResidentChange{}, 4)
  for _, step := range []struct {
    name             string
    variant, checked int
  }{{"body", 1, 1}, {"break", 2, 2}, {"repair", 0, 2}} {
    change := ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", step.variant)}}
    check(step.name, change, step.checked)
  }
  // Change neither the source texts nor the output kinds. The compiler's
  // option-change handling cannot supply the missing script queue here.
  const incremental = plain + `,"incremental":true`
  project.configure(incremental)
  project.compile("first build information", ResidentChange{Invalidate: true})
  project.buildInformation()

  changed := openResidentProject(t, []string{"--noEmit"}, plain)
  changed.compile("before map change", ResidentChange{})
  changed.configure(incremental + `,"sourceMap":true`)
  changed.disk.write("/project/src/new.ts", "export const added = true;\n")
  changed.compile("changed scripts", ResidentChange{Invalidate: true})
  var document struct {
    Pending []int `json:"affectedFilesPendingEmit"`
  }
  if err := json.Unmarshal([]byte(changed.disk.files[changed.buildInformation()].text), &document); err != nil || len(document.Pending) != 4 {
    t.Fatalf("expected four pending scripts: %v, err=%v", document.Pending, err)
  }

  // A restored build can already have emitted the scripts. Its own pending
  // set must win over the in-memory check that observed no build information.
  restored := openResidentProject(t, nil, incremental)
  restored.compile("write scripts", ResidentChange{})
  restored.buildInformation()
  restored.options.Args = append(restored.options.Args, "--noEmit")
  restored.host = NewResidentCompilation(restored.options)
  restored.configure(plain)
  restored.compile("fixed check", ResidentChange{})
  restored.configure(incremental)
  restored.compile("adopt existing build information", ResidentChange{Invalidate: true})

  for _, mode := range []struct {
    name    string
    args    []string
    options string
  }{
    {"config", nil, plain + `,"noEmit":true`},
    {"response", []string{"@/project/args.txt"}, plain},
    {"declarations", []string{"--noEmit"}, `"strict":true,"declaration":true`},
    {"incremental", []string{"--noEmit"}, plain + `,"incremental":true`},
  } {
    t.Run(mode.name, func(t *testing.T) {
      p := openResidentProject(t, mode.args, mode.options)
      if mode.name == "response" {
        p.disk.write("/project/args.txt", "--noEmit")
      }
      p.compile("load", ResidentChange{})
      var query ResidentDiagnostics
      query.Diagnostics(context.Background(), p.program())
      if commands, _ := PendingOutputCounts(p.host, &query); commands == 0 {
        t.Fatal("command lost pending outputs")
      }
      switch mode.name {
      case "config":
        p.configure(plain)
      case "response":
        p.disk.write("/project/args.txt", "--noEmit false")
      case "declarations":
        p.compile("private field", ResidentChange{Complete: true, Paths: []string{p.edit("src/other.ts", 3)}})
        return
      default:
        return
      }
      p.compile("enable output", ResidentChange{Invalidate: true})
      if p.disk.files["/project/dist/value.js"].text == "" {
        t.Fatal("missing script after enabling output")
      }
    })
  }
}
