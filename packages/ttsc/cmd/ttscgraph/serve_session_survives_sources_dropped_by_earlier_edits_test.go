package main

import (
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestServeSessionSurvivesSourcesDroppedByEarlierEdits verifies that one
// snapshot survives an earlier edit removing a later changed source from the
// Program.
//
//  1. Load a project whose only path to `b.ts` is an import inside `a.ts`.
//  2. Drop that import and edit `b.ts` before one snapshot.
//  3. Require a graph without the `b.ts` declarations.
//
// @evidence contracts/testing.md#behavioral-verification Edits two sources on disk and takes one snapshot through the session's change detection. Asserts the returned error and graph nodes, not the update loop's internals.
// @evidence contracts/testing.md#independent-expectations The tsconfig lists only main.ts, so b.ts enters the Program through a.ts alone and its beta function appears initially. After a.ts stops importing it, TypeScript no longer selects b.ts, so neither beta nor the edited gamma may appear while alpha remains.
// @evidence contracts/testing.md#distinguishing-cases Sorted change order applies a.ts before b.ts. The import edit drops b.ts first, which is the order that reached the Program update with a source the new Program no longer contains.
// @evidence contracts/testing.md#execution-ownership TestServeSessionSurvivesSourcesDroppedByEarlierEdits is a Go source-unit entry. snapshotGraphState calls the actual prepareDumpSnapshot state operation in this test process, without installing a consumer or starting a native product binary.
func TestServeSessionSurvivesSourcesDroppedByEarlierEdits(t *testing.T) {
  root := t.TempDir()
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "module": "commonjs", "strict": true },
  "files": ["src/main.ts"]
}`)
  writeGraphFile(t, filepath.Join(root, "src", "main.ts"), "import './a';\n")
  writeGraphFile(t, filepath.Join(root, "src", "a.ts"), "import './b';\nexport function alpha(): void {}\n")
  writeGraphFile(t, filepath.Join(root, "src", "b.ts"), "export function beta(): void {}\n")
  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  initial, _, _, err := snapshotGraphState(session)
  if err != nil {
    t.Fatal(err)
  }
  if names := graphNodeNames(initial); !names["alpha"] || !names["beta"] {
    t.Fatalf("initial graph lacks alpha or beta: %v", names)
  }

  writeGraphFile(t, filepath.Join(root, "src", "a.ts"), "export function alpha(): void {}\n")
  writeGraphFile(t, filepath.Join(root, "src", "b.ts"), "export function gamma(): void {}\n")
  dump, mode, changed, err := snapshotGraphState(session)
  if err != nil {
    t.Fatal(err)
  }
  if dump == nil || !changed {
    t.Fatalf("dropping b.ts = dump:%v mode:%q changed:%v", dump != nil, mode, changed)
  }
  if names := graphNodeNames(dump); !names["alpha"] || names["beta"] || names["gamma"] {
    t.Fatalf("graph after dropping b.ts: %v", names)
  }
}

func graphNodeNames(dump *graph.Dump) map[string]bool {
  names := map[string]bool{}
  if dump != nil {
    for _, node := range dump.Nodes {
      names[node.Name] = true
    }
  }
  return names
}
