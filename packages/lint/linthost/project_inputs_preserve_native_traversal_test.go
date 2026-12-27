//go:build unix

package linthost

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestProjectInputsPreserveNativeTraversal verifies a native parent step
// can depend on a link or a previously missing directory (#3571).
//
//  1. Read through a link followed by a parent step, beside a decoy.
//  2. Repeat through a missing directory that lexical cleaning would omit.
//  3. Change only the actual file or create the missing directory. Check
//     the resident decision and the proof offered to an external consumer.
//
// @evidence contracts/testing.md#behavioral-verification A recorded native read feeds the real resident change filter and input proof recorder.
// @evidence contracts/testing.md#independent-expectations POSIX visits the directory before stepping to its parent. Its absence blocks traversal even when the decoy exists.
// @evidence contracts/testing.md#distinguishing-cases Both reads clean to the same unchanged file. One reads other bytes and the other fails until the directory exists.
// @evidence contracts/testing.md#execution-ownership This unit exercises POSIX traversal with temporary files and a single directory link.
func TestProjectInputsPreserveNativeTraversal(t *testing.T) {
  root := realProjectPath(t.TempDir())
  sub := filepath.Join(root, "other", "sub")
  if err := os.MkdirAll(sub, 0o755); err != nil {
    t.Fatal(err)
  }
  link := filepath.Join(root, "link.ts")
  linkWorkspaceDirectory(t, link, sub)
  actual := filepath.Join(root, "other", "note.ts")
  missing := filepath.Join(root, "absent.ts")
  writeFile(t, filepath.Join(root, "note.ts"), "decoy")
  writeFile(t, actual, "original")
  for _, component := range []string{link, missing} {
    name := component + "/../note.ts"
    proof := newProjectInputReader(newInputObservationFS(osvfs.FS()))
    trace := publicrule.NewProjectInputTrace(proof)
    result := &projectResult{trace: trace, proof: proof}
    results := &projectResults{byName: map[string]*projectResult{"example": result}}
    text, err := trace.ReadFile(name)
    changed := actual
    if component == link {
      if err != nil || string(text) != "original" {
        t.Fatalf("linked read: %q, %v", text, err)
      }
      writeFile(t, actual, "changed")
    } else {
      if !os.IsNotExist(err) {
        t.Fatalf("absent parent: %q, %v", text, err)
      }
      if err := os.Mkdir(missing, 0o755); err != nil {
        t.Fatal(err)
      }
      changed = missing
    }
    results.follow(true, []string{changed})
    if !result.unconfirmed || trace.Stands(nil) {
      t.Errorf("native traversal escaped replay through %s", filepath.Base(component))
    }
    if !proof.incomplete || len(proof.inputs) != 0 {
      t.Errorf("published a cleaned lookup through %s", filepath.Base(component))
    }
  }
}
