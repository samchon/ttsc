package utility

import (
  "bytes"
  "encoding/json"
  "path/filepath"
  "testing"
)

// TestServeDistinguishesEmptyUpdates verifies the reply kind and generation
// validation for an explicit empty update batch (#3235).
//
//  1. Query an unchanged project with an empty batch and a file lookup.
//  2. Break a disk input and require a rejected batch to preserve the lender.
//  3. Repair the input with different text and accept a fresh generation.
//
// @evidence contracts/testing.md#behavioral-verification The production line handler decodes JSON, replays the disk observations and encodes each answer.
// @evidence contracts/testing.md#independent-expectations An array requests an update regardless of length. A string assigned to a number invalidates the authored project.
// @evidence contracts/testing.md#distinguishing-cases A lookup carries found. Unchanged, broken and repaired disk inputs require different update and generation decisions.
// @evidence contracts/testing.md#execution-ownership The Go unit owns its temporary project and closes its in-process host.
func TestServeDistinguishesEmptyUpdates(t *testing.T) {
  root := writeCheckServeProject(t, "export const value: number = 1;\n")
  main := filepath.Join(root, "src", "main.ts")
  state := newTestServeState(t, root)
  defer state.close()
  initial := state.lender
  batch := func(want bool) {
    t.Helper()
    var out bytes.Buffer
    if err := state.handle(`{"updates":[]}`, json.NewEncoder(&out)); err != nil {
      t.Fatal(err)
    }
    var reply struct {
      Updated *bool `json:"updated"`
      Found   *bool `json:"found"`
    }
    if err := json.Unmarshal(out.Bytes(), &reply); err != nil {
      t.Fatal(err)
    }
    if reply.Updated == nil || *reply.Updated != want || reply.Found != nil {
      t.Fatalf("empty update reply = %s, want updated=%t", out.String(), want)
    }
  }
  batch(true)
  if state.lender != initial || !serveFile(t, state, main) {
    t.Fatal("an unchanged batch lost its generation or lookup")
  }
  writeCheckServeFile(t, main, "export const value: number = 'invalid';\n")
  batch(false)
  if state.lender != initial || !serveFile(t, state, main) {
    t.Fatal("a failed batch replaced the committed generation")
  }
  writeCheckServeFile(t, main, "export const value: number = 2;\n")
  batch(true)
  if state.lender == initial || !serveFile(t, state, main) {
    t.Fatal("the repaired source did not reach a new generation")
  }
}
