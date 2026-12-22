package driver

import (
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestHostInputReportsProveOnlyAgreeingReads verifies which plugin reports let
// a persistent host reuse an output.
//
// A host reuses an output while each proven input still holds what the plugins
// read. A proof that survives a disagreement, a malformed value or a hook that
// proved nothing would keep a stale output, and a lost path would never
// invalidate one.
//
//  1. Give each case its own generation and run its hooks over one path, each
//     with the context the driver gives that hook.
//  2. Require the path in the inputs once, and its hash and physical path to be
//     proven, proven absent or unknown as the case says.
//
// @evidence contracts/testing.md#behavioral-verification The production contexts receive the reports, and the generation's own accessors answer.
// @evidence contracts/testing.md#independent-expectations Each case states the outcome that the reporting contract gives its reads.
// @evidence contracts/testing.md#distinguishing-cases Agreement and disagreement within one hook differ from those between hooks. Absence is a proven state, unlike a missing or malformed report, and a later agreeing report never restores a lost proof.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over the ledger. No Program is loaded and no file is read.
func TestHostInputReportsProveOnlyAgreeingReads(t *testing.T) {
  t.Parallel()
  root := t.TempDir()
  file := filepath.Join(root, "config", "rules.json")
  one, two := strings.Repeat("a", 64), strings.Repeat("b", 64)
  here, there := filepath.Join(root, "here.json"), filepath.Join(root, "there.json")
  type report = func(PluginContext)
  hash := func(value string) report {
    return func(ctx PluginContext) { ctx.ReportHostInputHash(file, &value) }
  }
  realpath := func(value string) report {
    return func(ctx PluginContext) { ctx.ReportHostInputRealpath(file, &value) }
  }
  absent := func(ctx PluginContext) {
    ctx.ReportHostInputHash(file, nil)
    ctx.ReportHostInputRealpath(file, nil)
  }
  // The plugin's own directory resolves a relative spelling.
  named := func(ctx PluginContext) { ctx.ReportHostInput(filepath.Join("config", "rules.json")) }
  blank := func(ctx PluginContext) {
    ctx.ReportHostInput(" ")
    ctx.ReportHostInputHash(" ", &one)
    ctx.ReportHostInputRealpath(" ", &here)
  }
  for _, c := range []struct {
    name           string
    hooks          [][]report
    hash, realpath string
  }{
    {"one read", [][]report{{hash(one), realpath(here)}}, one, here},
    {"an absent file", [][]report{{absent}}, "absent", "absent"},
    {"a named path", [][]report{{named}}, "unknown", "unknown"},
    {"a name, then its read", [][]report{{named, hash(one), realpath(here)}}, one, here},
    {"a repeated read", [][]report{{hash(one), hash(one), realpath(here), realpath(here)}}, one, here},
    {"only a hash", [][]report{{hash(one)}}, one, "unknown"},
    {"only a physical path", [][]report{{realpath(here)}}, "unknown", here},
    {"a change within a hook", [][]report{{hash(one), hash(two), realpath(here), realpath(there)}}, "unknown", "unknown"},
    {"a change back within a hook", [][]report{{hash(one), hash(two), hash(two), realpath(here), realpath(there), realpath(there)}}, "unknown", "unknown"},
    {"a removal within a hook", [][]report{{hash(one), realpath(here), absent}}, "unknown", "unknown"},
    {"hooks that agree", [][]report{{hash(one), realpath(here)}, {hash(one), realpath(here)}}, one, here},
    {"hooks that agree on absence", [][]report{{absent}, {absent}}, "absent", "absent"},
    {"hooks that disagree", [][]report{{hash(one), realpath(here)}, {hash(two), realpath(there)}}, "unknown", "unknown"},
    {"hooks that disagree on absence", [][]report{{absent}, {hash(one), realpath(here)}}, "unknown", "unknown"},
    {"a third hook that agrees with one of two", [][]report{{hash(one), realpath(here)}, {hash(two), realpath(there)}, {hash(two), realpath(there)}}, "unknown", "unknown"},
    {"a proof beside a bare name", [][]report{{hash(one), realpath(here)}, {named}}, "unknown", "unknown"},
    {"a proof after a bare name", [][]report{{named}, {hash(one), realpath(here)}}, "unknown", "unknown"},
    {"an absence beside a bare name", [][]report{{absent}, {named}}, "unknown", "unknown"},
    {"an upper case digest", [][]report{{hash(strings.ToUpper(one)), realpath(here)}}, "unknown", here},
    {"a short digest", [][]report{{hash(one[1:])}}, "unknown", "unknown"},
    {"a digest of other letters", [][]report{{hash(strings.Repeat("g", 64))}}, "unknown", "unknown"},
    {"an empty digest", [][]report{{hash("")}}, "unknown", "unknown"},
    {"a relative physical path", [][]report{{hash(one), realpath("here.json")}}, one, "unknown"},
    {"a blank physical path", [][]report{{hash(one), realpath(" ")}}, one, "unknown"},
    {"an unclean physical path", [][]report{{realpath(filepath.Join(root, "config") + string(filepath.Separator) + ".." + string(filepath.Separator) + "here.json")}}, "unknown", here},
    {"a malformed value between good ones", [][]report{{hash(one), hash("?"), hash(one), realpath(here), realpath("?"), realpath(here)}}, "unknown", "unknown"},
    {"a nameless report", [][]report{{hash(one), realpath(here), blank}}, one, here},
  } {
    state := linkedPluginState{cwd: root, inputs: newPluginHostInputScopes(), declarations: newPluginFileDeclarations()}
    for index, hook := range c.hooks {
      context := state.contextAt(index, PluginEntry{})
      for _, report := range hook {
        report(context)
      }
    }
    if inputs := state.hostInputs(); !slices.Equal(inputs, []string{file}) {
      t.Errorf("%s: inputs %q, want only %q", c.name, inputs, file)
    }
    if got := reportedProof(state.hostInputHashes(), file); got != c.hash {
      t.Errorf("%s: hash %s, want %s", c.name, got, c.hash)
    }
    if got := reportedProof(state.hostInputRealpaths(), file); got != c.realpath {
      t.Errorf("%s: physical path %s, want %s", c.name, got, c.realpath)
    }
  }
}

// reportedProof names what proofs state about file.
func reportedProof(proofs map[string]*string, file string) string {
  proof, known := proofs[file]
  if !known {
    return "unknown"
  }
  if proof == nil {
    return "absent"
  }
  return *proof
}
