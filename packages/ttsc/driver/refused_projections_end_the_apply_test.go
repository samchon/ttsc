package driver

import (
  "errors"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// refusingProjection is a projecting plugin that cannot make its transform.
type refusingProjection struct {
  planProgramHook
  planCheckHook
  err error
}

func (p refusingProjection) SourceTransform(PluginContext) (func(*shimast.SourceFile) *shimast.SourceFile, error) {
  return nil, p.err
}

// TestRefusedProjectionsEndTheApply verifies a projecting plugin that fails.
//
// The projected files are what a transform request returns. If the plugins
// before the failing one had left theirs, a host would publish sources that
// only some of the plugins had seen.
//
//  1. Project a file with one plugin that answers and one that refuses.
//  2. Require the refusal from the apply, and the authored tree from the source
//     accessors.
//
// @evidence contracts/testing.md#behavioral-verification The production apply runs both plugins over a loaded Program, and its error and files are read.
// @evidence contracts/testing.md#independent-expectations The second plugin returns one error value, so no projection is complete.
// @evidence contracts/testing.md#distinguishing-cases A plugin that succeeds stands before the one that fails.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one project in memory.
func TestRefusedProjectionsEndTheApply(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  path := write("src/index.ts", "export const value = 1;\n")
  refused := errors.New("refused")
  session := openResidentSession(t, root, LoadProgramOptions{LinkedPlugins: &[]PluginEntry{
    {Name: "clone", Stage: "transform", Plugin: selectedProjection{}},
    {Name: "refusing", Stage: "transform", Plugin: refusingProjection{err: refused}},
  }})
  defer session.Close()
  program := session.Program()
  // A load projects only below a snapshot document; this one has none.
  program.sourceInputs, program.sourceTransforms = program.inputObserver, program.plugins.sourceTransforms()
  if len(program.sourceTransforms) != 2 {
    t.Fatalf("%d plugins project, want 2", len(program.sourceTransforms))
  }
  if err := program.ApplyLinkedPlugins(); !errors.Is(err, refused) {
    t.Errorf("the apply answered %v", err)
  }
  if files := program.SourceFiles(); len(files) != 1 || files[0] == nil || files[0] != program.SourceFile(path) {
    t.Errorf("a refused projection published %v", files)
  }
}
