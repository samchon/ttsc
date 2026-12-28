package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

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
