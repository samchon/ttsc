package configloader

import (
  "errors"
  "os"
  "os/exec"
  "path/filepath"
  "strings"
  "testing"
  "time"
)

// TestALoadPreparesItsFolderBesideTheConfig verifies what a load does by itself
// outside this process, up to the start of the program.
//
// Each other unit supplies these steps. Here the folder has to have the name of
// its plugin, by which leftovers are found, and to lie in the store that the host
// names. A program that a config started may hold the output, so the wait for it
// has an end.
//
//  1. Load a typed config without and with a store of the host, and read the
//     prepared folder at the start of the process.
//  2. Run a program that does not exist by the same way.
//
// @evidence contracts/testing.md#behavioral-verification The folder, the link and the files are the ones that the program would find.
// @evidence contracts/testing.md#independent-expectations os.SameFile compares the place, and the name and the bound are written out.
// @evidence contracts/testing.md#distinguishing-cases The variable of the store alone moves the folder.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over temporary folders. os/exec refuses the absent program before a process exists.
func TestALoadPreparesItsFolderBesideTheConfig(t *testing.T) {
  shedTools(t)
  root := realTempDir(t)
  writeFile(t, filepath.Join(root, "node_modules", "ttsc", "package.json"), `{"name":"ttsc"}`)
  for _, store := range []string{"", t.TempDir()} {
    identities := filepath.Join(store, "identities")
    if store != "" {
      if err := os.Mkdir(identities, 0o755); err != nil {
        t.Fatal(err)
      }
    }
    t.Setenv("TTSC_NATIVE_PLUGIN_RECORD_ROOT", store)
    loader := &Loader{Plugin: "sample"}
    outside, prepared := loader.native(), ""
    outside.run = func(command *exec.Cmd) ([]byte, error) {
      prepared = filepath.Dir(command.Args[len(command.Args)-1])
      for _, name := range []string{"loader.mts", "tsconfig.json", "node_modules/ttsc/package.json"} {
        if _, err := os.Stat(filepath.Join(prepared, filepath.FromSlash(name))); err != nil {
          t.Errorf("the prepared folder misses %s: %v", name, err)
        }
      }
      parent, parentErr := os.Stat(filepath.Dir(prepared))
      own, ownErr := os.Stat(identities)
      if stored := parentErr == nil && ownErr == nil && os.SameFile(parent, own); stored != (store != "") {
        t.Errorf("with the store %q the folder is %q", store, prepared)
      }
      return []byte(answered), nil
    }
    if _, err := loader.load(outside, filepath.Join(root, "plugin.config.ts"), root); err != nil {
      t.Errorf("with the store %q: %v", store, err)
    }
    if !strings.HasPrefix(filepath.Base(prepared), "ttsc-sample-config-") {
      t.Errorf("the folder is %q", prepared)
    }
    requireNoFolder(t, "the folder of the load", prepared)
  }

  absent := exec.Command("ttsc-absent-program")
  if output, err := (&Loader{}).native().run(absent); !errors.Is(err, exec.ErrNotFound) || len(output) != 0 {
    t.Errorf("an absent program: %q and %v", output, err)
  }
  if absent.WaitDelay != time.Second {
    t.Errorf("the output of an ended process is waited for %v, want one second", absent.WaitDelay)
  }
}
