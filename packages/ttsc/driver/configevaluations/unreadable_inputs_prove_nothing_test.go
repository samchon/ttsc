package configevaluations

import (
  "os"
  "path/filepath"
  "testing"
)

// TestUnreadableInputsProveNothing verifies evaluations without a usable proof.
//
// A kept config is reused while its inputs hold. An evaluation that observed
// nothing, or an input that can no longer be read, must not keep it alive.
//
//  1. Ask incomplete and empty evaluations: none is proven or current.
//  2. Read a config, and require its own proof to hold.
//  3. Take the permission to read. If the system enforces that, require an error
//     without a fingerprint and the former proof to fail.
//
// @evidence contracts/testing.md#behavioral-verification The answers of Proven, Current and HostInputMatches, and the observation that a failed read returns.
// @evidence contracts/testing.md#independent-expectations The states are authored: no inputs, a file that the test wrote, and that file without permission.
// @evidence contracts/testing.md#distinguishing-cases The complete and the incomplete evaluation both lack inputs. The readable and the unreadable file have the same bytes and path.
// @evidence contracts/testing.md#execution-ownership The unit reads its own temporary file. The last step does not run on Windows and for a user whom permissions do not bind.
func TestUnreadableInputsProveNothing(t *testing.T) {
  location := filepath.Join(t.TempDir(), "lint.config.json")
  if err := os.WriteFile(location, []byte("{}"), 0o600); err != nil {
    t.Fatal(err)
  }
  for _, evaluation := range []Evaluation{{}, {Complete: true}, {Inputs: []string{location}}} {
    if evaluation.Proven() || evaluation.Current() {
      t.Errorf("%+v counts as a proof", evaluation)
    }
  }
  body, observed, err := ReadConfigFile(location)
  if err != nil || string(body) != "{}" || !observed.Proven() || !observed.Current() ||
    !HostInputMatches(location, observed.Hashes[location], observed.Realpaths[location]) {
    t.Fatalf("the config reads as %q with %+v, %v", body, observed, err)
  }

  if err := os.Chmod(location, 0); err != nil {
    t.Fatal(err)
  }
  if opened, err := os.Open(location); err == nil {
    _ = opened.Close()
    return
  }
  if observed.Current() || HostInputMatches(location, observed.Hashes[location], observed.Realpaths[location]) {
    t.Error("an input that cannot be read is still current")
  }
  body, failed, err := ReadConfigFile(location)
  if !os.IsPermission(err) || body != nil || !failed.Complete || len(failed.Inputs) != 1 || failed.Inputs[0] != location || failed.Proven() {
    t.Errorf("an unreadable config reads as %q with %+v, %v", body, failed, err)
  }
}
