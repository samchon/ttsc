package linthost

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// TestResidentObservationsHoldWhatKeptAnswersRead verifies that each cycle of a
// linked check names the folders behind answers an earlier cycle resolved
// (#2981). The rule itself does not run again there.
//
//  1. Check one Program again after no change: with a full report of the changes,
//     without a report, and with a source of a folder the check does not know. The
//     last two confirm every path again.
//  2. Create and remove a file, and point the folder link at equal names.
//  3. Count the folders each cycle takes a new proof of, since each costs an edit
//     several questions to the disk.
//
// @evidence contracts/testing.md#behavioral-verification The linked check returns the observations its host stores beside the result, and its index counts the proofs it took.
// @evidence contracts/testing.md#independent-expectations Equal entries at one physical path have equal proofs. The link's two targets hold the same name, so only the physical path tells them apart. Of the three folders the missing one has no proof to keep, so a cycle takes one new proof and one more for a folder that moved.
// @evidence contracts/testing.md#distinguishing-cases A kept proof with the paths kept and with them confirmed again, a changed folder, a restored one, a missing one and a moved link.
// @evidence contracts/testing.md#execution-ownership In-process cycles over one Program of a temporary project.
func TestResidentObservationsHoldWhatKeptAnswersRead(t *testing.T) {
  root := seedBoundaryProject(t, boundaryRulesOfApp)
  prog, diagnostics, err := loadFixtureProgram(t, root, loadProgramOptions{forceNoEmit: true})
  if err != nil || len(diagnostics) != 0 || prog == nil {
    t.Fatalf("load Program: diagnostics=%v err=%v", diagnostics, err)
  }
  defer prog.close()
  args := []string{"--cwd", root, "--plugins-json", lintManifest(t)}
  shared, linked := filepath.Join(root, "src", "shared"), filepath.Join(root, "src", "linked")
  created := filepath.Join(shared, "other.ts")
  var state LoadedProgramCheckState

  steps := []struct {
    name     string
    change   func() error
    changed  []string
    reported bool
    // shared and linked tell whether the folder has another proof than at first.
    shared, linked bool
    proofs         int
  }{
    {name: "the first cycle", proofs: 3},
    {name: "no change", reported: true, proofs: 1},
    {name: "no report", proofs: 1},
    {name: "a source of an unknown folder", changed: []string{filepath.Join(root, "elsewhere", "new.ts")}, reported: true, proofs: 1},
    {name: "a created file", change: func() error { return os.WriteFile(created, nil, 0o644) }, changed: []string{created}, reported: true, shared: true, proofs: 2},
    {name: "no further change", reported: true, shared: true, proofs: 1},
    {name: "the file removed", change: func() error { return os.Remove(created) }, changed: []string{created}, reported: true, proofs: 2},
    {name: "a moved link", change: func() error {
      if err := os.Remove(linked); err != nil {
        return err
      }
      linkWorkspaceDirectory(t, linked, filepath.Join(root, "src", "two"))
      return nil
    }, changed: []string{linked}, reported: true, linked: true, proofs: 2},
    {name: "no change after it", reported: true, linked: true, proofs: 1},
  }
  var first map[string]inputledger.Observation
  var runs int64
  proofs := 0
  for _, step := range steps {
    if step.change != nil {
      if err := step.change(); err != nil {
        t.Fatal(err)
      }
    }
    result, err := state.CheckLoadedProgram(prog.tsProgram, prog.parsed, nil, osvfs.FS(), args, LoadedProgramHistory{
      Changes: func() ([]string, bool) { return step.changed, step.reported },
    })
    if err != nil {
      t.Fatalf("%s: %v", step.name, err)
    }
    observed := result.Observations
    if !observed.Complete || len(observed.InputProofFailures) != 0 {
      t.Errorf("%s: the cycle withdrew its proof: %v", step.name, observed.InputProofFailures)
    }
    if first == nil {
      first, runs = observed.InputObservations, state.fileCache.observedRuns.Load()
    }
    if taken := state.importTargets.work.proofs - proofs; taken != step.proofs {
      t.Errorf("%s: the cycle took %d new proofs, want %d", step.name, taken, step.proofs)
    }
    proofs = state.importTargets.work.proofs
    if gone := observed.InputObservations[filepath.Join(root, "src", "gone")]; gone.Stat == nil || *gone.Stat != "missing" {
      t.Errorf("%s: the missing folder has the record %+v", step.name, gone)
    }
    for folder, want := range map[string]bool{shared: step.shared, linked: step.linked} {
      before, now := listingProof(first[folder]), listingProof(observed.InputObservations[folder])
      if before == nil || now == nil {
        t.Fatalf("%s: %s has the proof %+v, and had %+v", step.name, folder, now, before)
      }
      if moved := now.Digest != before.Digest || !equalObservedString(now.Realpath, before.Realpath); moved != want {
        t.Errorf("%s: %s has another proof = %t, want %t", step.name, folder, moved, want)
      }
    }
  }
  if later := state.fileCache.observedRuns.Load() - runs; runs == 0 || later != 0 {
    t.Errorf("the rule ran on %d files at first and on %d later, want none later", runs, later)
  }
}
