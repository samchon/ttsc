package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// TestCheckObservationsHoldWhatABoundaryRuleRead verifies that a check names the
// folders its import rules listed, so that a stored result is refused after one
// of them changed and stands while none did (#2981).
//
//  1. Check a project twice with a boundary rule, and once without.
//  2. Create a file in a listed folder, then the folder that was missing, and
//     check again after each.
//
// @evidence contracts/testing.md#behavioral-verification The production check writes the observation file a stored build is proved by.
// @evidence contracts/testing.md#independent-expectations A created file changes the entries of its folder alone. No configured glob and no compiler question lists the folders, so each record comes from the rule.
// @evidence contracts/testing.md#distinguishing-cases An unchanged folder, a changed one, a missing one that appears, and the same project without the rule.
// @evidence contracts/testing.md#execution-ownership In-process checks of one temporary project; the observation files lie outside it.
func TestCheckObservationsHoldWhatABoundaryRuleRead(t *testing.T) {
  runBesideOthers(t)
  root := seedBoundaryProject(t, boundaryRulesOfApp)
  output := filepath.Join(t.TempDir(), "check.json")
  check := func(step string) map[string]inputledger.Observation {
    t.Helper()
    var stdout, stderr bytes.Buffer
    if status := checkFixture([]string{"--cwd=" + root, "--tsconfig=tsconfig.json", "--plugins-json=" + lintManifest(t), "--check-observations-json=" + output}, &stdout, &stderr); status != 0 {
      t.Fatalf("%s: status %d: %s", step, status, &stderr)
    }
    body, err := os.ReadFile(output)
    if err != nil {
      t.Fatal(err)
    }
    var envelope struct {
      Graph                lintCheckGraph `json:"graph"`
      ObservationsComplete *bool          `json:"observationsComplete"`
    }
    if err := json.Unmarshal(body, &envelope); err != nil {
      t.Fatal(err)
    }
    if envelope.ObservationsComplete != nil {
      t.Fatalf("%s: the check withdrew its proof", step)
    }
    for _, name := range []string{"src/shared", "src/linked", "src/gone"} {
      if failure := envelope.Graph.InputProofFailures[name]; failure != "" {
        t.Fatalf("%s: %s has no proof: %s", step, name, failure)
      }
    }
    return envelope.Graph.InputObservations
  }
  missing := func(observed inputledger.Observation) bool {
    return observed.Stat != nil && *observed.Stat == "missing"
  }

  first := check("the first check")
  shared := listingProof(first["src/shared"])
  if shared == nil || listingProof(first["src/linked"]) == nil || !missing(first["src/gone"]) {
    t.Fatalf("the rule left no record: shared %+v, linked %+v, gone %+v", first["src/shared"], first["src/linked"], first["src/gone"])
  }
  if again := listingProof(check("an unchanged check")["src/shared"]); again == nil || again.Digest != shared.Digest {
    t.Errorf("an unchanged folder has the proof %+v, want %+v", again, shared)
  }

  writeFile(t, filepath.Join(root, "src", "shared", "name.tsx"), "export {};\n")
  if moved := listingProof(check("a created file")["src/shared"]); moved == nil || moved.Digest == shared.Digest {
    t.Errorf("a created file left the proof %+v", moved)
  }
  if err := os.Mkdir(filepath.Join(root, "src", "gone"), 0o755); err != nil {
    t.Fatal(err)
  }
  if created := check("a created folder")["src/gone"]; missing(created) || listingProof(created) == nil {
    t.Errorf("a created folder has the record %+v", created)
  }

  writeFile(t, filepath.Join(root, "lint.config.json"), `{"rules":{"no-var":"error"}}`)
  without := check("no rule that reads")
  for _, name := range []string{"src/shared", "src/linked", "src/gone"} {
    if proof := listingProof(without[name]); proof != nil {
      t.Errorf("%s has the proof %+v without a rule that lists it", name, proof)
    }
  }
}
