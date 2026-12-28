package driver

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestAProgramThatWasNeverLoadedAnswers verifies the questions a host asks
// about a load that produced no Program.
//
// LoadProgram returns no Program for a project with a broken config, and hosts
// ask the result for its inputs, counters and dependencies before they look at
// the diagnostics. A question that reads the missing compiler takes the host
// down instead of reporting them, and one that claims an answer would let the
// host keep an old output.
//
//  1. Ask a missing Program for its counters, inputs, checks and dependencies:
//     each is empty, and the linked hooks have nothing to check.
//  2. Ask a Program without a compilation the same, and walk its sources.
//  3. Ask both to emit: each refuses.
//  4. Ask a Session without a Program about its members, texts and spellings.
//
// @evidence contracts/testing.md#behavioral-verification Every production method is called on the state that a failed load leaves.
// @evidence contracts/testing.md#independent-expectations Without a compilation no input, dependency or member exists, so each answer is empty and each emit is an error.
// @evidence contracts/testing.md#distinguishing-cases A missing Program and one without a compilation take different guards.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit. No project is loaded and no file is read.
func TestAProgramThatWasNeverLoadedAnswers(t *testing.T) {
  t.Parallel()
  var missing *Program
  for name, count := range map[string]int{
    "snapshot writes":    missing.CompilationSnapshotWrites(),
    "checked files":      missing.CheckedFiles(),
    "parsed files":       (&Program{}).ParsedFiles(),
    "document writes":    (*compilationSnapshotFS)(nil).Writes(),
    "host inputs":        len(missing.PluginHostInputs()),
    "input hashes":       len(missing.PluginHostInputHashes()),
    "physical paths":     len(missing.PluginHostInputRealpaths()),
    "environment":        len(missing.PluginEnvironmentInputs()),
    "zero host inputs":   len((&Program{}).PluginHostInputs()),
    "zero input hashes":  len((&Program{}).PluginHostInputHashes()),
    "zero environment":   len((&Program{}).PluginEnvironmentInputs()),
    "config chain":       len(configChain(&Program{}, "/project")),
    "canonical spelling": len(canonicalResolutionPath("", residentDisk("").CaseSensitivity())),
  } {
    if count != 0 {
      t.Errorf("%s: %d, want none", name, count)
    }
  }
  if owner, configs, inputs := missing.LinkedWorkspaceChecks(); owner != "" || configs != nil || inputs != nil {
    t.Errorf("workspace checks: %q %v %v", owner, configs, inputs)
  }
  if err := missing.CheckLinkedPlugins(); err != nil {
    t.Errorf("a missing Program has no hook to check: %v", err)
  }
  // Nothing of the preamble moved, and nothing read the path.
  if !missing.PreambleIsCurrent() || missing.PreambleReads("/project/banner.json") {
    t.Error("a missing Program has no preamble to replace")
  }
  if membership := programRootMembership(&Program{}); membership != nil {
    t.Errorf("a Program without a config has roots: %v", membership)
  }

  for name, program := range map[string]*Program{"missing": missing, "zero": {}} {
    if program.SourceFile("/project/index.ts") != nil {
      t.Errorf("%s: a source was found", name)
    }
    program.eachSourceFile(func(*shimast.SourceFile) bool {
      t.Errorf("%s: a source was visited", name)
      return false
    })
    if program.isBuildInfoOutput("/project/tsconfig.tsbuildinfo") || program.outputEscapesOutDir("/other/index.js") {
      t.Errorf("%s: an output was classified", name)
    }
    if resolutions, replayed := observeProgramResolutions(program, "/project", nil); replayed != 0 || len(resolutions.Candidates)+len(resolutions.Failures) != 0 {
      t.Errorf("%s: resolutions %v", name, resolutions)
    }
    if graph, _ := newTransformGraph(program, "/project", nil, nil); graph != nil {
      t.Errorf("%s: a graph was built", name)
    }
    graph := &TransformGraph{}
    graph.attachInputProof(program, "/project")
    if graph.InputHashes != nil || graph.InputRealpaths != nil {
      t.Errorf("%s: the graph received a proof", name)
    }
    if _, err := program.EmitWithPluginTransformers(nil, nil); err == nil {
      t.Errorf("%s: the plugin emit succeeded", name)
    }
    if _, _, err := program.EmitAllRaw(nil); err == nil {
      t.Errorf("%s: the native emit succeeded", name)
    }
    if _, _, _, err := program.EmitIncremental(nil, nil); err == nil {
      t.Errorf("%s: the incremental emit succeeded", name)
    }
    if _, err := program.EmitGeneration(); err == nil {
      t.Errorf("%s: an emit generation was made", name)
    }
  }
  if dependencies := missing.TransformDependenciesFor("/project"); len(dependencies.Complete)+len(dependencies.Dependencies) != 0 {
    t.Errorf("dependencies: %v", dependencies)
  }
  zero := &Program{}
  zero.resolveImports(false)
  zero.resolveReexports()()
  if len(zero.imports) != 0 {
    t.Errorf("imports were resolved: %v", zero.imports)
  }

  session := &Session{}
  session.rememberMissed()
  if file, _, _ := session.lookupSource("/project/index.ts"); file != nil || session.respelledSources() != nil {
    t.Error("a Session without a Program knows a source")
  }
  if known, same := session.Membership([]string{"/project/index.ts"}); known || same {
    t.Error("a Session without a Program certified its members")
  }
  if text, ok := session.SourceText("/project/index.ts"); ok || text != "" {
    t.Errorf("a Session without a Program has the text %q", text)
  }
  if err := session.Close(); err != nil {
    t.Errorf("close: %v", err)
  }
}
