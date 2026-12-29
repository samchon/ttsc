package configloader

import (
  "errors"
  "io/fs"
  "os"
  "os/exec"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// answered is an answer of the program with every kind of observation: a file, an
// absent one and one that moved, which has no proof.
const answered = `{"value":{"names":["one"]},"complete":true,"hashes":{"kept":"digest","absent":null},"inputs":["kept","absent","moved"],"realpaths":{"kept":"physical","absent":null}}`

// answeredEvaluation returns what a load makes of answered.
func answeredEvaluation() configevaluations.Evaluation {
  digest, physical := "digest", "physical"
  return configevaluations.Evaluation{
    Complete:  true,
    Hashes:    map[string]*string{"kept": &digest, "absent": nil},
    Inputs:    []string{"kept", "absent", "moved"},
    Realpaths: map[string]*string{"kept": &physical, "absent": nil},
    Value:     map[string]any{"names": []any{"one"}},
  }
}

// supplied returns an edge whose loader folder is folder and whose process is
// run. It links nothing.
func supplied(folder string, run func(*exec.Cmd) ([]byte, error)) edge {
  return edge{
    createFolder: func(string) (string, error) { return folder, os.Mkdir(folder, 0o755) },
    linkModules:  func(string, string) error { return nil },
    run:          run,
    writeFile:    os.WriteFile,
  }
}

// requireNoFolder reports a loader folder that a load left, and removes it.
func requireNoFolder(t *testing.T, label, folder string) {
  t.Helper()
  if _, err := os.Stat(folder); !errors.Is(err, fs.ErrNotExist) {
    t.Errorf("%s: the loader folder remains: %v", label, err)
    os.RemoveAll(folder)
  }
}
