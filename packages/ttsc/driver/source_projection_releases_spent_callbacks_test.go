package driver

import (
  "fmt"
  "runtime"
  "slices"
  "testing"
  "weak"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type resumeProbe struct {
  countedProjection
  states *[]weak.Pointer[[1024]byte]
}

func (p resumeProbe) ResumeSourceTransform(_ PluginContext, previous any) (func(*shimast.SourceFile) *shimast.SourceFile, any, error) {
  state := new([1024]byte)
  if prior, ok := previous.(*[1024]byte); ok {
    state[0] = prior[0] + 1
  }
  *p.states = append(*p.states, weak.Make(state))
  return func(*shimast.SourceFile) *shimast.SourceFile {
    runtime.KeepAlive(previous)
    return &shimast.SourceFile{}
  }, state, nil
}

// TestSourceProjectionReleasesSpentCallbacks verifies that a projection keeps
// only reusable results and the next resume state (samchon/ttsc#3149).
//
//  1. Resume an unsettled transform whose callback reads the prior state.
//  2. Follow it with a settled transform and require fresh downstream trees.
//  3. Retire the answer and check reachability of both states.
//  4. Compare repeated settled projections with the cost of listing sources.
//
// @evidence contracts/testing.md#behavioral-verification Real projectSources dispatch builds both stages. Weak references check callback retention and allocation counts detect rebuilt indexes.
// @evidence contracts/testing.md#independent-expectations Only the second state is needed on resume. A new input needs a new output. Stable input requires only the source lists.
// @evidence contracts/testing.md#distinguishing-cases An unsettled first stage changes inputs under a settled one. A separate fully settled pipeline receives the same inputs repeatedly.
// @evidence contracts/testing.md#execution-ownership The serial unit owns both memory projects, their plugins and their sessions. It uses no clock or external process.
func TestSourceProjectionReleasesSpentCallbacks(t *testing.T) {
  open := func(n int, entries []PluginEntry) *Program {
    t.Helper()
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", memoryConfig)
    for i := range n {
      write(fmt.Sprintf("src/member%d.ts", i), "export {};")
    }
    session := openResidentSession(t, root, LoadProgramOptions{LinkedPlugins: &entries})
    t.Cleanup(func() { _ = session.Close() })
    p := session.Program()
    p.sourceInputs, p.sourceTransforms = p.inputObserver, p.plugins.sourceTransforms()
    return p
  }
  var states []weak.Pointer[[1024]byte]
  var trees []weak.Pointer[shimast.SourceFile]
  mixed := open(2, []PluginEntry{
    {Name: "resume", Stage: "transform", Plugin: resumeProbe{states: &states}},
    {Name: "after", Stage: "transform", Plugin: treeProjection{complete: true, trees: &trees}},
  })
  first := mixed.SourceFiles()
  mixed.ResetSourceProjection()
  second := mixed.SourceFiles()
  if len(states) != 2 || len(trees) != 4 || len(second) != 2 || slices.Equal(first, second) {
    t.Fatalf("states=%d trees=%d outputs=%d", len(states), len(trees), len(second))
  }
  mixed.ResetSourceProjection()
  runtime.GC()
  if states[0].Value() != nil {
    t.Error("spent callback retained previous state")
  }
  if current := states[1].Value(); current == nil || current[0] != 1 {
    t.Fatal("lost the resumed state")
  }
  runtime.KeepAlive(mixed)

  projected := 0
  stable := open(128, []PluginEntry{
    {Name: "stable", Stage: "transform", Plugin: countedProjection{files: &projected}},
  })
  original := stable.SourceFiles()
  stable.ResetSourceProjection()
  var listed []*shimast.SourceFile
  listing := testing.AllocsPerRun(10, func() { listed = stable.sourceFilesRaw() })
  again := testing.AllocsPerRun(10, func() {
    stable.ResetSourceProjection()
    listed = stable.SourceFiles()
  })
  if projected != 128 || !slices.Equal(original, listed) {
    t.Fatalf("unchanged inputs caused %d projections", projected)
  }
  // SourceFiles also copies the returned list for its caller.
  if again > listing+1 {
    t.Errorf("settled index rebuilt: %.0f allocations for listing cost %.0f", again, listing)
  }
}
