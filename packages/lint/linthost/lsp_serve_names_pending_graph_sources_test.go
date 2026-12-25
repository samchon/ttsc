package linthost

import (
  "bytes"
  "encoding/json"
  "io"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// pendingGraphRule publishes one artifact and withholds what pending names.
type pendingGraphRule struct {
  pending     []publicrule.ProjectInput
  fail, crash bool
}

// pendingGraph does what its one test sets.
var pendingGraph = &pendingGraphRule{}

func init() { publicrule.RegisterProject(pendingGraph) }

func (*pendingGraphRule) Name() string           { return "test/pending-graph" }
func (*pendingGraphRule) NeedsTypeChecker() bool { return false }
func (r *pendingGraphRule) Check(ctx *publicrule.ProjectContext) {
  ctx.SetState(true)
  if r.fail {
    ctx.Report("rejected")
  }
}
func (r *pendingGraphRule) GraphNodes(*publicrule.GraphContext) []publicrule.GraphNode {
  if r.crash {
    panic("no artifacts")
  }
  return []publicrule.GraphNode{{Address: "docs/a.md", Kind: publicrule.GraphNodeMarkdownDocument}}
}
func (r *pendingGraphRule) PendingGraphInputs(*publicrule.GraphContext) []publicrule.ProjectInput {
  return r.pending
}

// TestLSPServeNamesPendingGraphSources verifies a graph-nodes reply names the
// sources whose change can add to its artifacts (#2343).
//
// The reply once carried the array alone. A resident consumer kept it until a
// document moved, so what a rule withheld for want of a source stayed missing.
// A sidecar that predates the field is told apart by its absence (#2465).
//
//  1. Ask for a complete set, and require null. Another verb's reply has no field.
//  2. Let the rule name a relative glob, and require its absolute spelling once.
//  3. Name an input that is no project source, then panic while publishing, and
//     require an empty list, since neither names what is missing.
//  4. Reject the Program, then break the project file, and require an empty list.
//
// @evidence contracts/testing.md#behavioral-verification A registered publisher answers through the resident request loop over a real project.
// @evidence contracts/testing.md#independent-expectations The authored pending inputs and the project root fix each expected list; presence is read from the raw reply, not from the decoded type.
// @evidence contracts/testing.md#distinguishing-cases A complete set, a partial one, a rejected Program and a broken project file differ in the field while the artifact and exit codes tell them apart from a failure.
// @evidence contracts/testing.md#execution-ownership The request loop runs in process over one temporary project, with a rule that only this file's test enables.
func TestLSPServeNamesPendingGraphSources(t *testing.T) {
  t.Cleanup(func() { *pendingGraph = pendingGraphRule{} })
  root := seedLintProject(t, "export const value = 1;\n")
  seedLintRules(t, root, map[string]string{pendingGraph.Name(): "error"})

  send := func(verb string) map[string]json.RawMessage {
    t.Helper()
    var out bytes.Buffer
    if code := fixtureProcess.runLSPServeWithIO(
      strings.NewReader("{\"verb\":\""+verb+"\"}\n"),
      &out,
      io.Discard,
      []string{"--cwd", root, "--plugins-json", lintManifest(t)},
    ); code != 0 {
      t.Fatalf("%s: exit %d", verb, code)
    }
    var reply map[string]json.RawMessage
    if err := json.Unmarshal(out.Bytes(), &reply); err != nil || string(reply["code"]) != "0" {
      t.Fatalf("%s: reply %s: %v", verb, out.String(), err)
    }
    return reply
  }
  ask := func(step string, want []string, artifacts int) {
    t.Helper()
    reply := send("graph-nodes")
    var nodes []publicrule.GraphNode
    if err := json.Unmarshal(reply["result"], &nodes); err != nil || len(nodes) != artifacts {
      t.Errorf("%s: artifacts %s, want %d: %v", step, reply["result"], artifacts, err)
    }
    stated, present := reply["pendingSources"]
    var got []string
    if err := json.Unmarshal(stated, &got); !present || err != nil {
      t.Fatalf("%s: pending sources = %s, present %t: %v", step, stated, present, err)
    }
    if (got == nil) != (want == nil) || !slices.Equal(got, want) {
      t.Errorf("%s: pending sources = %s, want %v", step, stated, want)
    }
  }
  if stated, present := send("project-inputs")["pendingSources"]; present {
    t.Errorf("project-inputs states pending sources: %s", stated)
  }
  ask("complete", nil, 1)
  glob := publicrule.ProjectInput{Kind: publicrule.ProjectInputGlob, Pattern: "src/events/**/*.ts"}
  pendingGraph.pending = []publicrule.ProjectInput{glob, glob}
  ask("partial", []string{filepath.ToSlash(realProjectPath(root)) + "/src/events/**/*.ts"}, 1)
  pendingGraph.pending = []publicrule.ProjectInput{glob, {Kind: "unknown", Pattern: "src/**"}}
  ask("refused input", []string{}, 1)
  pendingGraph.pending, pendingGraph.crash = nil, true
  ask("panicked", []string{}, 0)
  pendingGraph.crash, pendingGraph.fail = false, true
  ask("rejected", []string{}, 0)
  pendingGraph.fail = false
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"target":"unknown"},"include":["src"]}`)
  ask("broken", []string{}, 0)
}
