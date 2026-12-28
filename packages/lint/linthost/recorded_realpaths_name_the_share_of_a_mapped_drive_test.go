package linthost

import (
  "strings"
  "testing"
)

// TestRecordedRealpathsNameTheShareOfAMappedDrive verifies that a config input
// on a mapped network drive is compared under one name with what the host finds.
//
// Node answers `\\server\share\a.ts` for `Z:\a.ts` and the host answers the
// drive. The two never agreed there, so every check evaluated its config again
// and no result was reused (#3717).
//
//  1. Give the host a recorded physical path of each kind over an authored
//     drive, and compare the name it goes on with, and whether it looked it up.
//  2. Record host paths for Node, and require the names of the share while the
//     host's own values stay.
//
// @evidence contracts/testing.md#behavioral-verification The production conversions of both directions run and their returned names are compared.
// @evidence contracts/testing.md#independent-expectations Every path is a literal beside its case. The authored drive stands for one share, as Windows answers it.
// @evidence contracts/testing.md#distinguishing-cases An input that moved, one that vanished, one behind a link to another share, one asked by its share and one on a local drive keep their record, and only an unmoved input on the drive takes the drive's name.
// @evidence contracts/testing.md#execution-ownership The two lookups are authored functions, so every system decides the names in process without a drive or a network.
func TestRecordedRealpathsNameTheShareOfAMappedDrive(t *testing.T) {
  const drive, share = `Z:\`, `\\server\share\`
  witness := func(physical string) string {
    if rest, mapped := strings.CutPrefix(physical, drive); mapped {
      return share + rest
    }
    return physical
  }
  text := func(value *string) string {
    if value == nil {
      return "none"
    }
    return *value
  }

  for _, scenario := range []struct {
    name     string
    location string
    recorded string
    // current is what the host finds now. Empty means nothing.
    current string
    want    string
    looked  bool
  }{
    {"an unmoved input", `Z:\app\a.ts`, `\\server\share\app\a.ts`, `Z:\app\a.ts`, `Z:\app\a.ts`, true},
    {"an input behind a link of the share", `Z:\app\a.ts`, `\\server\share\lib\a.ts`, `Z:\lib\a.ts`, `Z:\lib\a.ts`, true},
    {"an input that moved", `Z:\app\a.ts`, `\\server\share\old\a.ts`, `Z:\app\a.ts`, `\\server\share\old\a.ts`, true},
    {"an input that vanished", `Z:\app\a.ts`, `\\server\share\app\a.ts`, "", `\\server\share\app\a.ts`, true},
    {"an input on another share", `Z:\far\a.ts`, `\\server\other\a.ts`, `\\server\other\a.ts`, `\\server\other\a.ts`, true},
    {"an input asked by its share", `\\server\share\a.ts`, `\\server\share\a.ts`, `\\server\share\a.ts`, `\\server\share\a.ts`, false},
    {"a local input", `C:\app\a.ts`, `C:\app\a.ts`, `C:\app\a.ts`, `C:\app\a.ts`, false},
    {"an input that never existed", `Z:\app\a.ts`, "", "", "none", false},
  } {
    asked := 0
    physical := func(location string) *string {
      asked++
      if location != scenario.location || scenario.current == "" {
        return nil
      }
      return &scenario.current
    }
    var recorded *string
    if scenario.recorded != "" {
      recorded = &scenario.recorded
    }
    got := text(hostRealpath(scenario.location, recorded, physical, witness))
    if got != scenario.want || (asked != 0) != scenario.looked {
      t.Errorf("%s: the host goes on with %s after %d lookups, want %s, looked up %t", scenario.name, got, asked, scenario.want, scenario.looked)
    }
  }

  mapped, local := `Z:\app\a.ts`, `C:\app\b.ts`
  realpaths := map[string]*string{"a": &mapped, "b": &local, "absent": nil}
  recorded := recordedRealpaths(realpaths, witness)
  if len(recorded) != 3 || text(recorded["a"]) != `\\server\share\app\a.ts` || text(recorded["b"]) != local || recorded["absent"] != nil {
    t.Errorf("the recorded raw inputs: a %s, b %s, absent %s", text(recorded["a"]), text(recorded["b"]), text(recorded["absent"]))
  }
  if realpaths["a"] != &mapped || mapped != `Z:\app\a.ts` {
    t.Errorf("recording changed what the host holds: %s", text(realpaths["a"]))
  }
  dependencies := []configDependencyFingerprint{{Path: mapped, Realpath: &mapped}, {Path: "absent"}}
  stored := recordedDependencies(dependencies, witness)
  if len(stored) != 2 || stored[0].Path != mapped || text(stored[0].Realpath) != `\\server\share\app\a.ts` || stored[1].Realpath != nil {
    t.Errorf("the recorded config inputs: %s and %s", text(stored[0].Realpath), text(stored[1].Realpath))
  }
  if text(dependencies[0].Realpath) != mapped {
    t.Errorf("recording changed the config input the host holds: %s", text(dependencies[0].Realpath))
  }
}
