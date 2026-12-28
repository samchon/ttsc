package finalpath

import (
  "encoding/json"
  "errors"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestLookupKeepsTheDriveOfANetworkShare verifies a physical path on a mapped
// drive is named below the drive, and every other answer stays as the system
// gave it (samchon/ttsc#3717).
//
// Windows answers for such a file by its server. TypeScript opens no path that
// names one, and a loader's temporary directory was refused because its volume
// differed from the volume of the config. The launcher has the same rule, and
// test_a_file_on_a_mapped_drive_is_named_by_its_drive holds it to the same table.
//
//  1. Read the machine and the lookups that the table records.
//  2. Look up each path, and compare the answer and the folders that the system
//     was asked about.
//  3. Look up a missing path and expect its error.
//
// @evidence contracts/testing.md#behavioral-verification Calls the lookup that Of runs, with a recorded table in place of the native call, and compares its answers and its questions.
// @evidence contracts/testing.md#independent-expectations The table states which share each name stands for, and each expected path is authored from it. Opening the expected path on that machine reaches the same file.
// @evidence contracts/testing.md#distinguishing-cases The mapped folder has a sibling with its name as a prefix, a link leaves the mapped folder, a share answers in another letter case, a folder is closed, and a local path must cost one question.
// @evidence contracts/testing.md#execution-ownership This Go unit reads one recorded file, runs in-process on every platform and opens no path of the table. No unit maps a real drive, since that crosses the network; watch-compiler-incremental-state does.
func TestLookupKeepsTheDriveOfANetworkShare(t *testing.T) {
  t.Parallel()
  text, err := os.ReadFile(filepath.Join("..", "..", "test", "fixtures", "unit", "kept-drives.json"))
  if err != nil {
    t.Fatal(err)
  }
  var table struct {
    Answers map[string]string `json:"answers"`
    Cases   []struct {
      Name     string   `json:"name"`
      Path     string   `json:"path"`
      Expected string   `json:"expected"`
      Asked    []string `json:"asked"`
    } `json:"cases"`
  }
  if err := json.Unmarshal(text, &table); err != nil || len(table.Cases) == 0 {
    t.Fatalf("the table has %d cases: %v", len(table.Cases), err)
  }
  missing := errors.New("missing")
  for _, row := range table.Cases {
    var asked []string
    got, err := lookup(row.Path, func(path string) (string, error) {
      asked = append(asked, path)
      if answer, found := table.Answers[path]; found {
        return answer, nil
      }
      return "", missing
    })
    if err != nil || got != row.Expected {
      t.Errorf("%s: %q lies at %q, want %q: %v", row.Name, row.Path, got, row.Expected, err)
    }
    if !slices.Equal(asked, row.Asked) {
      t.Errorf("%s: asked about %s, want %s", row.Name, strings.Join(asked, ", "), strings.Join(row.Asked, ", "))
    }
  }
  if got, err := lookup(`Z:\absent`, func(string) (string, error) { return "", missing }); got != "" || !errors.Is(err, missing) {
    t.Errorf("a missing path lies at %q: %v", got, err)
  }
}
