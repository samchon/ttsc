package main

import (
  "bytes"
  "encoding/json"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestRunDumpEmitsOnlyCheckerVerifiedMemberRelations verifies the shipped dump
// command serializes native member facts and does not revive a rejected pair.
//
// Equal method names alone cannot justify an edge. This fixture contrasts
// matching number parameters with a string-versus-number mismatch, observes
// diagnostic TS2416, and checks the public implements vocabulary. It does not
// exercise the separate overrides branch or every checker pair rule.
//
//  1. Dump a program with one valid and one TS2416-invalid implementation.
//  2. Locate the container and member nodes in the serialized document.
//  3. Require the valid member edge and its evidence, reject the invalid edge,
//     and ensure the internal native edge kind never reaches JSON.
//
// @evidence contracts/testing.md#behavioral-verification Verifies the maintained dump command serializes native member facts and does not revive a rejected pair.
// @evidence contracts/testing.md#independent-expectations Authored signatures independently define a matching number-parameter implementation and a string-versus-number mismatch. Literal edge counts (one Good container and member implementation, zero Bad member implementation), public implements vocabulary and source line 5 follow from that fixture rather than the edge builder. TS2416 in the actual dump is an additional fixture diagnostic control, not an independent reference implementation or a certificate of every checker pair rule.
// @evidence contracts/testing.md#distinguishing-cases Dump a program with one valid and one TS2416-invalid implementation; Locate the container and member nodes in the serialized document; Require the valid member edge and its evidence, reject the invalid edge, and ensure the internal native edge kind never reaches JSON.
// @evidence contracts/testing.md#execution-ownership TestRunDumpEmitsOnlyCheckerVerifiedMemberRelations is a Go source-unit entry. runSourceDumpCommand exercises the real prepareDumpCommand grammar and encode operation; it supplies the dispatch word and does not execute the top-level dispatcher. The owning operations stay in this test process, without installing a consumer or building or starting a native product binary. The separate worktree E2E owns real Git acquisition.
func TestRunDumpEmitsOnlyCheckerVerifiedMemberRelations(t *testing.T) {
  runAlone(t)
  root := t.TempDir()
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {
    "lib": ["es5"],
    "skipLibCheck": true,
    "target": "ES2022",
    "module": "commonjs",
    "strict": true,
    "rootDir": "src",
    "outDir": "dist"
  },
  "files": ["src/main.ts"]
}
`)
  writeGraphFile(t, filepath.Join(root, "src", "main.ts"), `export interface Contract {
  execute(input: number): void;
}
export class Good implements Contract {
  execute(input: number): void {}
}
export class Bad implements Contract {
  execute(input: string): void {}
}
`)

  oldStdout, oldStderr := stdout, stderr
  defer func() { stdout, stderr = oldStdout, oldStderr }()
  var out, errBuf bytes.Buffer
  stdout, stderr = &out, &errBuf

  if code := runSourceDumpCommand([]string{"dump", "--cwd", root, "--tsconfig", "tsconfig.json"}); code != 0 {
    t.Fatalf("run dump exit = %d, want 0; stderr:\n%s", code, errBuf.String())
  }
  if bytes.Contains(out.Bytes(), []byte("member-relation")) {
    t.Fatalf("internal edge kind leaked into the public dump:\n%s", out.String())
  }

  var dump graph.Dump
  if err := json.Unmarshal(out.Bytes(), &dump); err != nil {
    t.Fatalf("dump output is not valid JSON: %v\n%s", err, out.String())
  }
  seen2416 := false
  for _, diagnostic := range dump.Diagnostics {
    seen2416 = seen2416 || diagnostic.Code == 2416
  }
  if !seen2416 {
    t.Fatalf("fixture must retain TS2416 in the same snapshot: %v", dump.Diagnostics)
  }

  node := func(name, kind string) *graph.DumpNode {
    t.Helper()
    for i := range dump.Nodes {
      candidate := &dump.Nodes[i]
      declaredName := candidate.QualifiedName
      if declaredName == "" {
        declaredName = candidate.Name
      }
      if declaredName == name && candidate.Kind == kind {
        return candidate
      }
    }
    t.Fatalf("missing %s %s; nodes: %v", kind, name, dump.Nodes)
    return nil
  }
  contract := node("Contract", "interface")
  good := node("Good", "class")
  contractExecute := node("Contract.execute", "method")
  goodExecute := node("Good.execute", "method")
  badExecute := node("Bad.execute", "method")

  countEdge := func(from, to, kind string) int {
    count := 0
    for _, edge := range dump.Edges {
      if edge.From == from && edge.To == to && edge.Kind == kind {
        count++
      }
    }
    return count
  }
  if count := countEdge(good.ID, contract.ID, "implements"); count != 1 {
    t.Fatalf("container implementation edge count = %d, want 1; edges: %v", count, dump.Edges)
  }
  if count := countEdge(goodExecute.ID, contractExecute.ID, "implements"); count != 1 {
    t.Fatalf("valid member implementation edge count = %d, want 1; edges: %v", count, dump.Edges)
  }
  if count := countEdge(badExecute.ID, contractExecute.ID, "implements"); count != 0 {
    t.Fatalf("checker-invalid member implementation edge count = %d, want 0; edges: %v", count, dump.Edges)
  }
  for _, edge := range dump.Edges {
    if edge.From == goodExecute.ID && edge.To == contractExecute.ID && edge.Kind == "implements" {
      if edge.Evidence == nil || goodExecute.Evidence == nil ||
        edge.Evidence.StartLine != goodExecute.Evidence.StartLine ||
        edge.Evidence.StartLine != 5 {
        t.Fatalf("member edge evidence does not identify Good.execute: edge=%v node=%v", edge.Evidence, goodExecute.Evidence)
      }
    }
  }
}
