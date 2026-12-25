package linthost

import (
  "bytes"
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "os"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// seedBoundaryProject writes a project whose one file imports a module, a module
// of a linked folder and one of a folder that does not exist.
func seedBoundaryProject(t *testing.T, rules string) string {
  t.Helper()
  root := realProjectPath(t.TempDir())
  writeFile(t, filepath.Join(root, "src", "app", "main.ts"),
    "import \"../shared/name\";\nimport \"../linked/module\";\n// @ts-ignore\nimport \"../gone/later\";\nexport {};\n")
  writeFile(t, filepath.Join(root, "src", "shared", "name.ts"), "export {};\n")
  for _, target := range []string{"one", "two"} {
    writeFile(t, filepath.Join(root, "src", target, "module.ts"), "export {};\n")
  }
  linked := filepath.Join(root, "src", "linked")
  linkWorkspaceDirectory(t, linked, filepath.Join(root, "src", "one"))
  t.Cleanup(func() { _ = os.Remove(linked) })
  writeFile(t, filepath.Join(root, "tsconfig.json"),
    `{"compilerOptions":{"skipDefaultLibCheck":true,"module":"ESNext","moduleResolution":"Bundler","noEmit":true},"files":["src/app/main.ts"]}`)
  writeFile(t, filepath.Join(root, "lint.config.json"), rules)
  return root
}

const boundaryRulesOfApp = `{"rules":{"boundaries/element-types":["error",{
  "default":"allow",
  "elements":[{"type":"app","pattern":"src/app/**"},{"type":"shared","pattern":"src/shared/**"}]
}]}}`

// listingProof returns the recorded proof of a directory's entries, or nil.
func listingProof(observed transformInputObservation) *nativeInputPredicate {
  for i := range observed.NativePredicates {
    if observed.NativePredicates[i].Kind == "directory" {
      return &observed.NativePredicates[i]
    }
  }
  return nil
}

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
  check := func(step string) map[string]transformInputObservation {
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
  missing := func(observed transformInputObservation) bool {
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
  var first map[string]transformInputObservation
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

// TestUnwatchedInputsRecordEachAnswer verifies the reader a built-in rule gets
// for a file outside the Program and for the clock (#2981).
//
//  1. Read a present and a missing file, and ask what each path is.
//  2. Ask the clock. Require that the proof is withdrawn, but not by a failure.
//  3. Repeat without a record of inputs.
//
// @evidence contracts/testing.md#behavioral-verification A rule's Context answers from real files, and the check's own projection says what was recorded.
// @evidence contracts/testing.md#independent-expectations The digest is the SHA-256 of the authored bytes, and a missing file has none.
// @evidence contracts/testing.md#distinguishing-cases A present and a missing file, a read before and after the clock, and a check that nobody asked for its inputs.
// @evidence contracts/testing.md#execution-ownership One temporary folder and values authored in memory.
func TestUnwatchedInputsRecordEachAnswer(t *testing.T) {
  root := t.TempDir()
  present, absent := filepath.Join(root, "package.json"), filepath.Join(root, "browserslist")
  writeFile(t, present, "{}")
  reader := newProjectInputReader(newInputObservationFS(osvfs.FS()))
  for name, memo := range map[string]*cycleMemo{"recorded": {inputs: reader}, "not recorded": {}} {
    ctx := &Context{cycleMemo: memo, external: &externalReads{}}
    inputs := ctx.unwatchedInputs()
    if !ctx.external.unwatched {
      t.Errorf("%s: the file may keep its findings", name)
    }
    if body, err := inputs.ReadFile(present); err != nil || string(body) != "{}" {
      t.Errorf("%s: the present file is %q (%v)", name, body, err)
    }
    if _, err := inputs.ReadFile(absent); !os.IsNotExist(err) {
      t.Errorf("%s: the missing file answered %v", name, err)
    }
    if info, err := inputs.Stat(present); err != nil || !info.Mode().IsRegular() {
      t.Errorf("%s: the present file is %v (%v)", name, info, err)
    }
    if _, err := inputs.Stat(absent); !os.IsNotExist(err) {
      t.Errorf("%s: the missing path answered %v", name, err)
    }
  }
  prog := &program{inputReader: reader}
  hashes, _, complete := prog.rawRuleInputs()
  sum := sha256.Sum256([]byte("{}"))
  if digest := hashes[present]; !complete || digest == nil || *digest != hex.EncodeToString(sum[:]) {
    t.Errorf("the present file is recorded as %v, complete = %t", digest, complete)
  }
  if digest, recorded := hashes[absent]; !recorded || digest != nil {
    t.Errorf("the missing file is recorded = %t as %v", recorded, digest)
  }
  for path, want := range map[string]string{present: "file", absent: "missing"} {
    if proof, failure := reader.compiler.predicateProof(path); failure != "" || proof.Stat == nil || *proof.Stat != want {
      t.Errorf("%s has the record %+v (%s), want %s", path, proof, failure, want)
    }
  }

  recording := &Context{cycleMemo: &cycleMemo{inputs: reader}}
  if recording.unwatchedInputs().Now().IsZero() || (ruleInputs{}).Now().IsZero() || (*Context)(nil).unwatchedInputs().Now().IsZero() {
    t.Error("the clock has no time")
  }
  if _, _, complete := prog.rawRuleInputs(); complete || reader.incomplete {
    t.Errorf("after the clock the proof is complete = %t and its reads failed = %t", complete, reader.incomplete)
  }
  merged := newProjectInputReader(newInputObservationFS(osvfs.FS()))
  merged.mergeFrom(reader)
  if !merged.clock || merged.incomplete {
    t.Errorf("a merged reader depends on the clock = %t and has failed reads = %t", merged.clock, merged.incomplete)
  }
}
