package compiler_test

import (
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationDecidesRestartBeforeSignatures checks the work
// done before a known full restart and the first edit after it (#3431).
//
//  1. Rest a checked project and retain the provider's signature record.
//  2. Edit its body alongside a change that forces a graph reload.
//  3. Check which reloads need the old signature and incremental state.
//  4. Break the provider's type, repair the project and repeat the save.
//
// @evidence contracts/testing.md#behavioral-verification The resident command runs each reload on an in-memory disk. Its old FileInfo records a comparison even when the new snapshot later resets every signature.
// @evidence contracts/testing.md#independent-expectations Removing the declaration of shared makes the name unknown. The number reader rejects a string. Fresh compiler commands verify the full reports.
// @evidence contracts/testing.md#distinguishing-cases Removing a module leaves reusable results. Global removal, spelling and semantic option changes require a full check. An emitting command still needs its output history.
// @evidence contracts/testing.md#execution-ownership Each case owns its disk and compiler. The test starts no host or watcher.
func TestResidentCompilationDecidesRestartBeforeSignatures(t *testing.T) {
  const options = `"strict":true,"skipLibCheck":true,"declaration":false`
  for _, cause := range []string{"global", "spelling", "options", "module", "emit"} {
    t.Run(cause, func(t *testing.T) {
      args := []string{"--noEmit"}
      if cause == "emit" {
        args = nil
      }
      p := openResidentProject(t, args, options)
      p.disk.folds = cause == "spelling"
      global := p.edit("src/globals.d.ts", 0)
      p.edit("src/uses.ts", 0)
      if first := p.compile("first", ResidentChange{}); first.Status != 0 {
        t.Fatal(first.Output)
      }
      p.host.Rest()
      const provider = "/project/src/value.ts"
      old := CompilationFileInfo(p.host, provider)
      if old == nil || old.Signature() != old.Version() {
        t.Fatal("expected the provider's text version")
      }
      paths := []string{p.edit("src/value.ts", 1)}
      switch cause {
      case "global", "emit":
        paths = append(paths, p.edit("src/globals.d.ts", -1))
      case "spelling":
        const original = "/project/src/other.ts"
        const renamed = "/project/src/Other.ts"
        p.disk.files[renamed] = p.disk.files[original]
        delete(p.disk.files, original)
        paths = append(paths, renamed)
      case "options":
        paths = append(paths, p.configure(options+`,"noImplicitAny":false`))
      case "module":
        paths = append(paths, p.edit("src/other.ts", -1))
      }
      reload := p.compile("reload", ResidentChange{Complete: true, Paths: paths})
      missing := cause == "global" || cause == "emit"
      if !reload.Loaded || strings.Contains(reload.Output, "TS2304") != missing {
        t.Fatalf("unexpected reload: %+v", reload)
      }
      if compared := old.Signature() != old.Version(); compared != (cause == "module") {
        t.Errorf("%s: old declaration compared=%v", cause, compared)
      }
      if fresh := CompilationStartedFresh(p.host); fresh != (cause != "module" && cause != "emit") {
        t.Errorf("%s: fresh snapshot=%v", cause, fresh)
      }
      if cause != "module" && reload.Checked != len(reload.ProgramFiles) {
        t.Errorf("checked %d of %d files", reload.Checked, len(reload.ProgramFiles))
      }
      edit := ResidentChange{Complete: true, Paths: []string{provider}}
      p.edit("src/value.ts", 2)
      if bad := p.compile("bad provider", edit); !strings.Contains(bad.Output, "TS2322") {
        t.Error(bad.Output)
      }
      p.edit("src/value.ts", 0)
      if missing {
        p.edit("src/globals.d.ts", 0)
        edit.Paths = append(edit.Paths, global)
      }
      if repair := p.compile("repair", edit); repair.Status != 0 {
        t.Error(repair.Output)
      }
      if same := p.compile("same", edit); same.Parsed != 0 || same.Checked != 0 || same.Loaded {
        t.Errorf("repeated clean save did work: %+v", same)
      }
    })
  }
}
