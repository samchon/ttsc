package configloader

import (
  "errors"
  "os"
  "os/exec"
  "path/filepath"
  "reflect"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// TestAFailedPreparationStartsNoProcess verifies the end of a load whose loader
// could not be written.
//
// A process with half of its files would fail for a reason that the user cannot
// repair, and its folder would stay in the store of the project.
//
//  1. Refuse the folder, the link and each of the five files.
//  2. Load a typed config by a relative path, and from a folder that no import
//     leads out of.
//  3. Compare the error and require no process, no later step and no folder.
//
// @evidence contracts/testing.md#behavioral-verification The production load meets the refusal at each step that writes.
// @evidence contracts/testing.md#independent-expectations The number of files and each message are written out.
// @evidence contracts/testing.md#distinguishing-cases Every step fails alone. A relative config is refused before the first step, which the empty edge would show.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over temporary folders. The refusals are supplied.
func TestAFailedPreparationStartsNoProcess(t *testing.T) {
  shedTools(t)
  root := realTempDir(t)
  config, folder := filepath.Join(root, "plugin.config.ts"), filepath.Join(root, "loader")
  broken := errors.New("disk refused")
  load := func(outside edge, config string) error {
    outside.run = func(*exec.Cmd) ([]byte, error) {
      t.Error("a process started without its loader")
      return nil, nil
    }
    got, err := (&Loader{Plugin: "sample"}).load(outside, config, root)
    if !reflect.DeepEqual(got, configevaluations.Evaluation{}) {
      t.Errorf("a failed preparation observed %+v", got)
    }
    return err
  }

  refusing := supplied(folder, nil)
  refusing.createFolder = func(string) (string, error) { return "", broken }
  if err := load(refusing, config); !errors.Is(err, broken) || err.Error() != "@ttsc/sample: create config loader tempdir: disk refused" {
    t.Errorf("a refused folder: %v", err)
  }
  refusing = supplied(folder, nil)
  refusing.linkModules = func(string, string) error { return broken }
  if err := load(refusing, config); !errors.Is(err, broken) || err.Error() != "@ttsc/sample: disk refused" {
    t.Errorf("a refused link: %v", err)
  }
  requireNoFolder(t, "a refused link", folder)
  for refusal := 1; refusal <= 5; refusal++ {
    writes := 0
    outside := supplied(folder, nil)
    outside.writeFile = func(path string, body []byte, mode os.FileMode) error {
      if writes++; writes == refusal {
        return broken
      }
      return os.WriteFile(path, body, mode)
    }
    want := "@ttsc/sample: write config loader: disk refused"
    if refusal == 5 {
      want = "@ttsc/sample: write config loader tsconfig: disk refused"
    }
    if err := load(outside, config); !errors.Is(err, broken) || err.Error() != want || writes != refusal {
      t.Errorf("file %d: %v after %d writes, want %q", refusal, err, writes, want)
    }
    requireNoFolder(t, want, folder)
  }

  if err := load(edge{}, "plugin.config.ts"); err == nil || err.Error() != "@ttsc/sample: resolve relative config import plugin.config.ts: expected an absolute config path" {
    t.Errorf("a relative config: %v", err)
  }
  // The loader removes its folder at the end, so the relative one lies in a
  // folder of the test.
  t.Chdir(root)
  relative := supplied("loader", nil)
  if err := load(relative, config); err == nil || !strings.HasPrefix(err.Error(), "@ttsc/sample: resolve relative config import "+config+": ") {
    t.Errorf("a relative folder: %v", err)
  }
  requireNoFolder(t, "a relative folder", folder)
}
