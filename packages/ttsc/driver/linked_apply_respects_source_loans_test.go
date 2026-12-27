package driver

import (
  "fmt"
  "testing"
)

type checkingAliasRewrite struct{ moduleNameRewrite }

func (*checkingAliasRewrite) CheckProgram(*Program, PluginContext) error { return nil }

// Verifies that a later apply cannot rewrite a borrower's source (#3553).
//
//  1. Load a plugin with a read-only check and an in-place apply.
//  2. Offer its untouched trees to an ordinary or read-only load.
//  3. Apply on the original Program and compare both import spellings.
//  4. Check a private apply and a mutating check beside a source projection.
//
// @evidence contracts/testing.md#behavioral-verification Two live sessions exercise LoadProgram, linked checks and in-place apply on a mapped import.
// @evidence contracts/testing.md#independent-expectations Only the donor requested the rewrite. The borrower must always see the authored alias.
// @evidence contracts/testing.md#distinguishing-cases A checking hook has a mutating counterpart. Only the check-only lender can share, and a private check-only load can still apply.
// @evidence contracts/testing.md#execution-ownership TestLinkedApplyRespectsSourceLoans uses in-memory driver sessions and a temporary projection snapshot. It closes both sides of each loan.
func TestLinkedApplyRespectsSourceLoans(t *testing.T) {
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"types":[],"lib":["es5"],"paths":{"@/*":["./src/*"]}},"include":["src"]}`)
  write("src/dep.ts", "export const marker = 1;\n")
  index := write("src/index.ts", "import \"@/dep\";\n")
  load := func(t *testing.T, checkOnly bool) *Session {
    t.Helper()
    entries := []PluginEntry{{Name: "alias", Stage: "transform", Plugin: &checkingAliasRewrite{}}}
    session := openResidentSession(t, root, LoadProgramOptions{LinkedPlugins: &entries, CheckLinkedPluginsOnly: checkOnly})
    t.Cleanup(func() { _ = session.Close() })
    if err := session.Program().CheckLinkedPlugins(); err != nil {
      t.Fatal(err)
    }
    return session
  }
  for _, checkOnly := range []bool{false, true} {
    for _, readOnly := range []bool{false, true} {
      t.Run(fmt.Sprintf("checkOnly=%v/readOnly=%v", checkOnly, readOnly), func(t *testing.T) {
        donor := load(t, checkOnly)
        p := donor.Program()
        borrower := openResidentSession(t, root, LoadProgramOptions{LendFrom: p, ReadOnly: readOnly})
        defer borrower.Close()
        file := borrower.Program().SourceFile(index)
        if p.CanLend() != checkOnly || (donor.sourceFile(index) == file) != checkOnly {
          t.Error("source loan ignored pending linked apply")
        }
        p.SourceFiles()
        if err := p.ApplyLinkedPlugins(); (err != nil) != checkOnly {
          t.Errorf("apply after loan: %v", err)
        }
        if !checkOnly && donor.sourceFile(index).Imports()[0].Text() != "./dep" {
          t.Error("private donor lost its rewrite")
        }
        if got := file.Imports()[0].Text(); got != "@/dep" {
          t.Errorf("donor rewrote borrowed import to %q", got)
        }
      })
    }
  }
  private := load(t, true)
  if err := private.Program().ApplyLinkedPlugins(); err != nil || private.sourceFile(index).Imports()[0].Text() != "./dep" || private.Program().CanLend() {
    t.Fatalf("private check-only apply: %v", err)
  }
  t.Run("projected", func(t *testing.T) {
    document := residentFixtureWriter(t, t.TempDir())("inputs.json", `{"version":1,"id":"projected","reads":{},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`)
    t.Setenv("TTSC_COMPILATION_SNAPSHOT", document)
    t.Setenv("TTSC_COMPILATION_SNAPSHOT_PUBLISH", "0")
    hook := &struct {
      moduleNameRewrite
      planDiagnosticHook
    }{}
    projected := 0
    entries := []PluginEntry{
      {Name: "check", Stage: "check", Plugin: hook},
      {Name: "project", Stage: "transform", Plugin: countedProjection{files: &projected}},
    }
    session := openResidentSession(t, root, LoadProgramOptions{SourceOutput: true, LinkedPlugins: &entries})
    defer session.Close()
    p := session.Program()
    original := p.SourceFile(index)
    if projected != 2 || original.Imports()[0].Text() != "@/dep" {
      t.Fatal("projection did not preserve the parsed import")
    }
    if err := p.CheckLinkedPlugins(); err != nil || hook.changed == nil || hook.changed.Text() != "./dep" {
      t.Fatalf("mutating check did not run: %v", err)
    }
    if original.Imports()[0].Text() != "@/dep" || !p.CanLend() {
      t.Error("mutating check changed projected inputs")
    }
  })
}
