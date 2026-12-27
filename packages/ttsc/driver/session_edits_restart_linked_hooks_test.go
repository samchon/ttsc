package driver

import (
  "errors"
  "slices"
  "testing"
)

type sessionAliasRewrite struct {
  calls int
  first error
}

func (hook *sessionAliasRewrite) ApplyProgram(p *Program, _ PluginContext) error {
  hook.calls++
  for _, file := range p.SourceFiles() {
    rewriteEmitAlias(nil, file)
  }
  if hook.calls == 1 {
    return hook.first
  }
  return nil
}

// Verifies that an edit retires both linked mutations and apply errors (#3553).
//
//  1. Rewrite an import through a check or a text lookup, optionally failing.
//  2. Edit a different file twice and inspect the untouched importer each time.
//  3. Repeat the lookup and check dispatch counts, errors and graph edges.
//
// @evidence contracts/testing.md#behavioral-verification A linked ProgramPlugin edits compiler nodes in a real session. Updates, source lookups and the transform graph consume the resulting generations.
// @evidence contracts/testing.md#independent-expectations Only the dependency text changes. The authored alias must still resolve to that dependency, and only the first failing call returns an error.
// @evidence contracts/testing.md#distinguishing-cases A mutating check leaves no apply result. A failed apply changes a tree and stores an error. Repeated reads must share one apply per generation.
// @evidence contracts/testing.md#execution-ownership TestSessionEditsRestartLinkedHooks runs in memory in the driver package and closes each session.
func TestSessionEditsRestartLinkedHooks(t *testing.T) {
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"types":[],"lib":["es5"],"paths":{"@/*":["./src/*"]}},"include":["src"]}`)
  dep := write("src/dep.ts", "export const marker = 1;\n")
  index := write("src/index.ts", "import \"@/dep\";\n")
  for _, entry := range []string{"apply", "failure", "check"} {
    t.Run(entry, func(t *testing.T) {
      hook := &sessionAliasRewrite{}
      if entry == "failure" {
        hook.first = errors.New("failed after rewrite")
      }
      entries := []PluginEntry{{Name: "alias", Stage: "transform", Plugin: hook}}
      session := openResidentSession(t, root, LoadProgramOptions{LinkedPlugins: &entries})
      defer session.Close()
      p := session.Program()
      if entry == "check" {
        if err := p.CheckLinkedPlugins(); err != nil {
          t.Fatal(err)
        }
      } else {
        session.SourceText(index)
        if err := p.ApplyLinkedPlugins(); err != hook.first {
          t.Fatalf("first result: %v", err)
        }
      }
      if hook.calls != 1 || session.sourceFile(index).Imports()[0].Text() != "./dep" {
        t.Fatal("first hook did not rewrite the alias once")
      }
      for i, text := range []string{"export const marker = 2;\n", "export const marker = 3;\n"} {
        session.Apply(dep, text)
        if got := session.sourceFile(index).Imports()[0].Text(); got != "@/dep" {
          t.Errorf("session edit carried a rewritten import %q", got)
        }
        session.SourceText(index)
        session.SourceText(index)
        if err := p.ApplyLinkedPlugins(); err != nil || hook.calls != i+2 {
          t.Errorf("session reused a previous apply result: calls=%d error=%v", hook.calls, err)
        }
        if got := NewTransformGraph(p, root).Edges["src/index.ts"]; !slices.Equal(got, []string{"src/dep.ts"}) {
          t.Errorf("edited session lost parsed dependency: %v", got)
        }
        if got := session.sourceFile(index).Imports()[0].Text(); got != "./dep" {
          t.Errorf("fresh hook left import %q", got)
        }
      }
    })
  }
}
