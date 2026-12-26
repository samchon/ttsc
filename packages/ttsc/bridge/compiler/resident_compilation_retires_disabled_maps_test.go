package compiler_test

import (
  "encoding/json"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationRetiresDisabledMaps verifies that changing output
// formats does not accumulate obligations in build information (#3433).
//
//  1. Defer writes under noEmit with script or declaration maps enabled.
//  2. Change only the map settings on a live or restored snapshot.
//  3. Compare pending writes with a fresh build and repeat the save.
//  4. Change declaration maps after completed script writes.
//
// @evidence contracts/testing.md#behavioral-verification Resident builds write and restore their own build information. Each change is a real config edit on an in-memory disk.
// @evidence contracts/testing.md#independent-expectations A build without the old document supplies the exact outstanding kinds for an unwritten project. A map switch cannot repair a private field or require another completed script.
// @evidence contracts/testing.md#distinguishing-cases Removal and substitution retire different bits. A restored document can carry the same stale flags as a live snapshot. A completed project must not acquire all the writes of a new one.
// @evidence contracts/testing.md#execution-ownership Go subtests use isolated compiler instances and private disks without a watch process.
func TestResidentCompilationRetiresDisabledMaps(t *testing.T) {
  const base = `"strict":true,"incremental":true`
  const scripts = base + `,"declaration":false`
  const external = scripts + `,"sourceMap":true`
  const inline = scripts + `,"inlineSourceMap":true`
  const declarations = base + `,"declarationMap":true`
  for _, row := range []struct {
    name, before, after string
    restore, private    bool
  }{
    {"external off", external, scripts, false, false},
    {"external to inline", external, inline, true, false},
    {"inline to external", inline, external, false, false},
    {"declaration map off", declarations, base, false, true},
    {"both off", declarations + `,"sourceMap":true`, scripts, true, false},
  } {
    t.Run(row.name, func(t *testing.T) {
      p := openResidentProject(t, []string{"--noEmit"}, row.before)
      if row.private {
        p.edit("src/other.ts", 3)
      }
      p.compile("defer writes", ResidentChange{})
      p.buildInformation()
      if row.restore {
        p.host = NewResidentCompilation(p.options)
      }
      p.forgets = true
      result := p.compile("change maps", ResidentChange{Complete: true, Paths: []string{p.configure(row.after)}})
      if !row.private {
        // Each of the three implementations owes every enabled script
        // output. Only a partial or obsolete set needs an explicit mask.
        var document struct {
          Pending []int `json:"affectedFilesPendingEmit"`
        }
        if err := json.Unmarshal([]byte(p.disk.files[p.buildInformation()].text), &document); err != nil || len(document.Pending) != 3 {
          t.Errorf("expected three full script writes after %s: %v, err=%v", row.name, document.Pending, err)
        }
      }
      if strings.Contains(result.Output, "TS4094") != row.private {
        t.Errorf("wrong declaration report: %s", result.Output)
      }
      if same := p.compile("same", ResidentChange{Complete: true}); same.Parsed != 0 || same.Checked != 0 {
        t.Errorf("equal save parsed %d and checked %d", same.Parsed, same.Checked)
      }
    })
  }
  p := openResidentProject(t, nil, declarations)
  p.compile("completed writes", ResidentChange{})
  const script = "/project/dist/value.js"
  before := p.disk.files[script]
  p.compile("defer declarations", ResidentChange{Complete: true, Paths: []string{p.configure(base + `,"noEmit":true`)}})
  p.compile("write declarations", ResidentChange{Complete: true, Paths: []string{p.configure(base)}})
  if before.text == "" || before != p.disk.files[script] {
    t.Error("declaration map change rewrote an unchanged script")
  }
}
