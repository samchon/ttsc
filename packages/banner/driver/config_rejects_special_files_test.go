package banner

import (
  "os"
  "os/exec"
  "path/filepath"
  "reflect"
  "runtime"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// TestBannerConfigRejectsSpecialFiles verifies that a selected device cannot
// supply JSON bytes or reach an executable loader that might wait for a writer.
//
//  1. Reject a directory and parse an ordinary config under the same name.
//  2. On POSIX, accept a link to the same regular file.
//  3. Point JSON and executable config names at the null device and require
//     a file kind error with only the selected input, with and without a store.
//
// @evidence contracts/testing.md#behavioral-verification The real banner loader returns the authored JSON object for a regular target and refuses the device before producing a digest, preparing TypeScript or running JavaScript.
// @evidence contracts/testing.md#independent-expectations The literal object, selected path and file kind diagnostic are independent of the loader. The POSIX null device would yield empty bytes to an ordinary reader.
// @evidence contracts/testing.md#distinguishing-cases A regular link loads. A device link supplies neither a content proof nor proof of absence. A directory keeps its read error.
// @evidence contracts/testing.md#execution-ownership The Go unit uses temporary files and a nonblocking null device. Local callbacks fail the test before any external process could start.
func TestBannerConfigRejectsSpecialFiles(t *testing.T) {
  root := t.TempDir()
  config := filepath.Join(root, "banner.config.json")
  if err := os.Mkdir(config, 0o700); err != nil {
    t.Fatal(err)
  }
  directory, err := loadBannerConfigFileWithInputs(configLoaderEdge{}, config, root)
  if err == nil || !strings.Contains(err.Error(), "read config file") || directory.Proven() {
    t.Fatalf("directory returned %+v, %v", directory, err)
  }
  if err := os.Remove(config); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(config, []byte(`{"text":"linked"}`), 0o600); err != nil {
    t.Fatal(err)
  }
  checkRegular := func() {
    t.Helper()
    got, err := loadBannerConfigFileWithInputs(configLoaderEdge{}, config, root)
    if err != nil || !got.Proven() || !reflect.DeepEqual(got.Value, map[string]any{"text": "linked"}) {
      t.Fatalf("regular file returned %+v, %v", got, err)
    }
  }
  checkRegular()
  if runtime.GOOS == "windows" {
    return
  }
  target := filepath.Join(root, "regular.json")
  if err := os.Rename(config, target); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink(target, config); err != nil {
    t.Fatal(err)
  }
  checkRegular()
  if err := os.Remove(config); err != nil {
    t.Fatal(err)
  }
  edge := configLoaderEdge{
    createDirectory: func(string) (string, error) {
      t.Fatal("prepared a TypeScript loader for a device")
      return "", nil
    },
    run: func(*exec.Cmd) ([]byte, error) {
      t.Fatal("ran a JavaScript loader for a device")
      return nil, nil
    },
  }
  for _, ext := range []string{"json", "js", "ts"} {
    file := filepath.Join(root, "banner.config."+ext)
    if err := os.Symlink(os.DevNull, file); err != nil {
      t.Fatal(err)
    }
    for _, store := range []*configevaluations.Store{nil, {}} {
      edge.evaluations = store
      got, err := loadBannerConfigFileWithInputs(edge, file, root)
      if ext == "json" && got.Hashes[file] != nil {
        t.Fatalf("banner read a device as JSON: %+v, %v", got, err)
      }
      if err == nil || !strings.Contains(err.Error(), "regular file") || !strings.Contains(err.Error(), file) {
        t.Fatalf("%s device error = %v", ext, err)
      }
      want := configevaluations.Evaluation{Complete: true, Inputs: []string{file}}
      if !reflect.DeepEqual(got, want) {
        t.Fatalf("%s device returned %+v, want %+v", ext, got, want)
      }
    }
  }
}
