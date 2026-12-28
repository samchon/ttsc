package driver

import (
  "path/filepath"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// TestGraphReportsACandidateAsTheCompilerSawIt verifies the proof of a file that
// an import could have meant.
//
// A candidate that appeared during the load belongs to no single disk state, so
// a graph that hides it keeps output of a mixture. One that was only found is
// proven by that answer, although it has no text.
//
//  1. Ask for one candidate before and after it appears, find a second one, and
//     leave a third one unasked.
//  2. Require the change as the failure of the first, the answer as the proof of
//     the second and no failure of the third.
//
// @evidence contracts/testing.md#behavioral-verification A ledger over a disk in memory answers three questions, and the graph attaches its proof to the listed candidates.
// @evidence contracts/testing.md#independent-expectations The test itself lets the first file appear and never asks for the third.
// @evidence contracts/testing.md#distinguishing-cases A contradicted, a found and an unasked candidate of one importer stand beside each other.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a disk in memory; it loads no Program and starts no process.
func TestGraphReportsACandidateAsTheCompilerSawIt(t *testing.T) {
  t.Parallel()
  root := shimtspath.NormalizePath(t.TempDir())
  disk := newLinkedDisk(root)
  observed := inputledger.New(disk)
  ask := func(name string) bool { return observed.FileExists(shimtspath.RootedFilePath(root + "/" + name)) }
  const raced, found, unasked = "node_modules/pkg.ts", "node_modules/pkg.tsx", "node_modules/pkg.d.ts"
  disk.files[root+"/"+found] = "export {};\n"
  before := ask(raced)
  disk.files[root+"/"+raced] = "export {};\n"
  if before || !ask(raced) || !ask(found) {
    t.Fatal("the disk did not show the files as written")
  }
  graph := TransformGraph{
    Candidates: map[string][]string{"src/main.ts": {raced, found, unasked}},
    Configs:    []string{},
    Edges:      map[string][]string{"src/main.ts": {}},
    Globals:    []string{},
  }
  graph.attachInputProof(&Program{inputObserver: observed}, filepath.FromSlash(root))
  if failure := graph.InputProofFailures[raced]; failure != string(inputledger.FailureFileExistsChanged) {
    t.Errorf("a candidate that appeared has the failure %q, want %q", failure, inputledger.FailureFileExistsChanged)
  }
  proof, proven := graph.InputObservations[found]
  if !proven || proof.FileExists == nil || !*proof.FileExists {
    t.Errorf("a found candidate is proven by %+v, %v", proof, proven)
  }
  for _, name := range []string{found, unasked} {
    if failure, failed := graph.InputProofFailures[name]; failed {
      t.Errorf("%s has the failure %q", name, failure)
    }
  }
}
