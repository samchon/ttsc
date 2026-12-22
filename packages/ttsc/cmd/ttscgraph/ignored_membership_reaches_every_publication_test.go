package main

import (
  "bytes"
  "encoding/json"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestIgnoredMembershipReachesEveryPublication verifies the membership a
// publication is completed with marks its ignored source in the dump command,
// the resident dump and every resident shard generation.
//
// The ignored source stays a graph endpoint; only its flag changes. An
// incremental generation projects the edited files alone, so a flag lost there
// would survive in the committed store until the next full build.
//
//  1. Author one source to be ignored, with a space in its path, and one visible
//     source that calls it.
//  2. Complete the dump command and the resident dump with that membership.
//  3. Edit, restore, break and repair the project over one resident session, and
//     check the committed store after each answer.
//
// @evidence contracts/testing.md#behavioral-verification The real dump command, resident dump and shard preparations build their graphs with TypeScript-Go and are completed through their own publish functions; the encoded dump and the committed shard store are read back.
// @evidence contracts/testing.md#independent-expectations The fixture names the one ignored file, so Generated must be ignored and Visible must not be, whichever publication is asked. The modes follow from each edit: a body edit is incremental and unchanged bytes publish nothing.
// @evidence contracts/testing.md#distinguishing-cases Full, incremental, restored, unchanged, failed and recovered generations are contrasted, and the ignored source is edited in one of them and its visible peer in another.
// @evidence contracts/testing.md#execution-ownership The test supplies the membership and calls the preparations in process, so no Git or built command starts. The subtests close their sessions and restore the swapped output streams.
func TestIgnoredMembershipReachesEveryPublication(t *testing.T) {
  root := t.TempDir()
  config := `{"compilerOptions":{"lib":["es5"],"skipLibCheck":true,"target":"ES2022","module":"commonjs","strict":true},"include":["src"]}`
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), config)
  source := "export function Generated(): number { return 1; }\n"
  generated := filepath.Join(root, "src", "generated code.ts")
  writeGraphFile(t, generated, source)
  visible := filepath.Join(root, "src", "visible.ts")
  writeGraphFile(t, visible, "import { Generated } from './generated code'; export function Visible(): number { return Generated(); }\n")

  membership := func(built *graph.Graph) map[string]bool {
    ignored := map[string]bool{}
    for _, node := range built.Nodes {
      if filepath.Base(node.File) == "generated code.ts" {
        ignored[node.File] = true
      }
    }
    return ignored
  }
  checkNodes := func(t *testing.T, stage string, nodes []graph.DumpNode) {
    t.Helper()
    found := map[string]bool{}
    for _, node := range nodes {
      if node.Name != "Generated" && node.Name != "Visible" {
        continue
      }
      found[node.Name] = true
      if node.Ignored != (node.Name == "Generated") {
        t.Errorf("%s %s ignored=%v", stage, node.Name, node.Ignored)
      }
    }
    for _, name := range []string{"Generated", "Visible"} {
      if !found[name] {
        t.Errorf("%s missing %s", stage, name)
      }
    }
  }

  t.Run("dump command", func(t *testing.T) {
    var output, errors bytes.Buffer
    priorOut, priorErr := stdout, stderr
    defer func() { stdout, stderr = priorOut, priorErr }()
    stdout, stderr = &output, &errors
    prepared, code := prepareDumpCommand([]string{"--cwd", root, "--tsconfig", "tsconfig.json"})
    if prepared == nil {
      t.Fatalf("dump preparation status=%d: %s", code, errors.String())
    }
    defer func() { _ = prepared.program.Close() }()
    if code := prepared.encode(membership(prepared.built)); code != 0 {
      t.Fatalf("dump status=%d: %s", code, errors.String())
    }
    var dump graph.Dump
    if err := json.Unmarshal(output.Bytes(), &dump); err != nil {
      t.Fatal(err)
    }
    checkNodes(t, "dump command", dump.Nodes)
  })

  t.Run("resident dump", func(t *testing.T) {
    session, err := newGraphSession(root, "tsconfig.json")
    if err != nil {
      t.Fatal(err)
    }
    defer session.Close()
    prepared, mode, changed, err := session.prepareDumpSnapshot()
    if err != nil || prepared == nil || mode != serveModeInitial || !changed {
      t.Fatalf("resident dump: mode=%s changed=%v error=%v", mode, changed, err)
    }
    dump, err := prepared.publish(membership(prepared.built))
    if err != nil {
      t.Fatal(err)
    }
    checkNodes(t, "resident dump", dump.Nodes)
  })

  t.Run("resident shards", func(t *testing.T) {
    session, err := newGraphSession(root, "tsconfig.json")
    if err != nil {
      t.Fatal(err)
    }
    defer session.Close()
    verify := func(stage, expectedMode string) {
      t.Helper()
      prepared, mode, _, _, _, err := session.prepareShardSnapshot()
      if err != nil {
        t.Fatalf("%s: %v", stage, err)
      }
      if (prepared == nil) != (expectedMode == serveModeUnchanged) {
        t.Fatalf("%s prepared=%v", stage, prepared != nil)
      }
      if prepared != nil {
        current := prepared
        for current != nil {
          _, _, fallback, err := completeShardProjection(current, membership(current.built))
          if err != nil {
            t.Fatalf("%s: %v", stage, err)
          }
          current = fallback
        }
        mode = prepared.change.mode
      }
      if mode != expectedMode {
        t.Errorf("%s mode=%s want=%s", stage, mode, expectedMode)
      }
      if session.graphStore == nil {
        t.Fatal(stage + " has no committed store")
      }
      var nodes []graph.DumpNode
      for _, shard := range session.graphStore.shards {
        nodes = append(nodes, shard.shard.Nodes...)
      }
      checkNodes(t, stage, nodes)
    }
    verify("full", serveModeInitial)
    verify("unchanged", serveModeUnchanged)
    writeGraphFile(t, generated, "export function Generated(): number { return 2; }\n")
    verify("partial", serveModeIncremental)
    writeGraphFile(t, generated, source)
    verify("restored", serveModeIncremental)
    writeGraphFile(t, filepath.Join(root, "tsconfig.json"), "{")
    if prepared, _, changed, _, _, err := session.prepareShardSnapshot(); err == nil || prepared != nil || changed {
      t.Error("an invalid config did not fail closed")
    }
    writeGraphFile(t, filepath.Join(root, "tsconfig.json"), config)
    verify("recovered prior config", serveModeUnchanged)
    writeGraphFile(t, visible, "import { Generated } from './generated code'; export function Visible(): number { return Generated() + 1; }\n")
    verify("edit after recovery", serveModeIncremental)
  })
}
