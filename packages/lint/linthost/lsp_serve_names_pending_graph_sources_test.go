package linthost

import (
  "bytes"
  "encoding/json"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// pendingGraphRule publishes one artifact and withholds what pending names.
type pendingGraphRule struct {
  pending *[]publicrule.ProjectInput
  fail    *bool
  crash   *bool
}

func (pendingGraphRule) Name() string           { return "test/pending-graph" }
func (pendingGraphRule) NeedsTypeChecker() bool { return false }
func (r pendingGraphRule) Check(ctx *publicrule.ProjectContext) {
  ctx.SetState(true)
  if *r.fail {
    ctx.Report("rejected")
  }
}
func (r pendingGraphRule) GraphNodes(*publicrule.GraphContext) []publicrule.GraphNode {
  if *r.crash {
    panic("no artifacts")
  }
  return []publicrule.GraphNode{{Address: "docs/a.md", Kind: publicrule.GraphNodeMarkdownDocument}}
}
func (r pendingGraphRule) PendingGraphInputs(*publicrule.GraphContext) []publicrule.ProjectInput {
  return *r.pending
}

// TestLSPServeNamesPendingGraphSources verifies a graph-nodes reply names the
// sources whose change can add to its artifacts (#2343).
//
// The reply once carried the array alone. A resident consumer kept it until a
// document moved, so what a rule withheld for want of a source stayed missing.
//
//  1. Ask for a complete set, and require a reply without the field.
//  2. Let the rule name a relative glob, and require its absolute spelling once.
//  3. Name an input that is no project source, then panic while publishing, and
//     require an empty list, since neither names what is missing.
//  4. Reject the Program, then break the project file, and require an empty list.
//
// @evidence contracts/testing.md#behavioral-verification A registered publisher answers through the resident request loop over a real project.
// @evidence contracts/testing.md#independent-expectations The authored pending inputs and the project root fix each expected list; presence is read from the raw reply, not from the decoded type.
// @evidence contracts/testing.md#distinguishing-cases A complete set, a partial one, a rejected Program and a broken project file differ in the field while the artifact and exit codes tell them apart from a failure.
// @evidence contracts/testing.md#execution-ownership The request loop runs in process over one temporary project, and the registration is removed afterwards.
func TestLSPServeNamesPendingGraphSources(t *testing.T) {
  pending, fail, crash := []publicrule.ProjectInput(nil), false, false
  adapter, err := inspectProjectContributor(pendingGraphRule{pending: &pending, fail: &fail, crash: &crash})
  if err != nil {
    t.Fatal(err)
  }
  registeredProjectRules[adapter.name] = adapter
  t.Cleanup(func() { delete(registeredProjectRules, adapter.name) })
  root := seedLintProject(t, "export const value = 1;\n")
  seedLintRules(t, root, map[string]string{adapter.name: "error"})

  ask := func(step string, want []string, artifacts int) {
    t.Helper()
    var out bytes.Buffer
    if code := RunLSPServe(
      strings.NewReader("{\"verb\":\"graph-nodes\"}\n"),
      &out,
      []string{"--cwd", root, "--plugins-json", lintManifest(t)},
    ); code != 0 {
      t.Fatalf("%s: exit %d", step, code)
    }
    var reply struct {
      Result         []publicrule.GraphNode
      Code           int
      PendingSources json.RawMessage
    }
    if err := json.Unmarshal(out.Bytes(), &reply); err != nil || reply.Code != 0 {
      t.Fatalf("%s: reply %s: %v", step, out.String(), err)
    }
    if len(reply.Result) != artifacts {
      t.Errorf("%s: %d artifacts, want %d", step, len(reply.Result), artifacts)
    }
    var got []string
    if reply.PendingSources != nil {
      if err := json.Unmarshal(reply.PendingSources, &got); err != nil {
        t.Fatal(err)
      }
    }
    if (got == nil) != (want == nil) || !slices.Equal(got, want) {
      t.Errorf("%s: pending sources = %v (%s), want %v", step, got, reply.PendingSources, want)
    }
  }
  ask("complete", nil, 1)
  glob := publicrule.ProjectInput{Kind: publicrule.ProjectInputGlob, Pattern: "src/events/**/*.ts"}
  pending = []publicrule.ProjectInput{glob, glob}
  ask("partial", []string{filepath.ToSlash(realProjectPath(root)) + "/src/events/**/*.ts"}, 1)
  pending = []publicrule.ProjectInput{glob, {Kind: "unknown", Pattern: "src/**"}}
  ask("refused input", []string{}, 1)
  pending, crash = nil, true
  ask("panicked", []string{}, 0)
  crash = false
  fail = true
  ask("rejected", []string{}, 0)
  fail = false
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"target":"unknown"},"include":["src"]}`)
  ask("broken", []string{}, 0)
}
