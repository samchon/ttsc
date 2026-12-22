package utility

import (
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "errors"
  "io"
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// failingPreambleProbe reports the document it reads and then refuses one that
// says so, as a banner configuration that throws does.
type failingPreambleProbe struct{}

func (failingPreambleProbe) SourcePreamble(ctx driver.PluginContext) (string, error) {
  text, err := buildServePreambleProbe{}.read(ctx)
  if err == nil && text == "// broken\n" {
    err = errors.New("broken preamble")
  }
  return text, err
}

// TestFailedLoadsNameWhatTheirPluginsRead verifies that a load without a Program
// still names the files its plugins reported.
//
// Nobody else knows such a file, so a watch that is not told of it does not see
// the repair that ends the failure (samchon/ttsc#2836).
//
//  1. Refuse the document, repair it, then break the config beside a good
//     document: every reply of check-serve and build-serve names the document
//     with the text it had.
//  2. Refuse it and break the config in a one-shot check: its observation
//     document says the same and stays incomplete.
//
// @evidence contracts/testing.md#behavioral-verification The real resident hosts and the one-shot check answer over a temporary project, and their replies and document are read.
// @evidence contracts/testing.md#independent-expectations The digest of each step is that of the authored text, and only the repaired step may succeed.
// @evidence contracts/testing.md#distinguishing-cases A plugin's own error stands beside a config error after the plugin succeeded, and both beside a load that succeeds.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one small temporary project with a linked plugin as a value; it starts no process.
func TestFailedLoadsNameWhatTheirPluginsRead(t *testing.T) {
  const config = `{"compilerOptions":{"lib":["es5"],"types":[],"skipDefaultLibCheck":true,"target":"es2020","module":"commonjs","rootDir":"src","outDir":"dist"},"include":["src"]}`
  const manifest = `[{"name":"probe","stage":"transform","config":{"document":"banner.txt"}}]`
  steps := []struct {
    name, text, config string
    status             int
  }{
    {"a refused document", "// broken\n", config, 2},
    {"a repaired document", "// good\n", config, 0},
    {"a broken config", "// better\n", "{", 2},
  }
  prepare := func(t *testing.T) (root, document string) {
    root = t.TempDir()
    writeCheckServeFile(t, filepath.Join(root, "src", "main.ts"), "export const value = 1;\n")
    return root, filepath.Join(root, "banner.txt")
  }
  expect := func(t *testing.T, name, document, text string, files []string, hashes map[string]*string) {
    t.Helper()
    sum := sha256.Sum256([]byte(text))
    if hash := hashes[document]; len(files) != 1 || files[0] != document || hash == nil || *hash != hex.EncodeToString(sum[:]) {
      t.Errorf("%s: the reply names %q with %v, want %s as it was read", name, files, hashes, document)
    }
  }

  for _, command := range []string{"check-serve", "build-serve"} {
    t.Run(command, func(t *testing.T) {
      root, document := prepare(t)
      base, ok := parseHostOptions(command, []string{"--cwd", root, "--plugins-json", manifest}, nil, nil)
      if !ok {
        t.Fatal("host options rejected")
      }
      base.noEmit, base.linked = command == "check-serve", []any{failingPreambleProbe{}}
      state := &checkServeState{command: command, base: base}
      defer state.close()
      for _, step := range steps {
        writeCheckServeFile(t, document, step.text)
        writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), step.config)
        reply := serveCheckLine(t, state, checkServeRequest{Invalidate: true})
        if reply.Status != step.status {
          t.Fatalf("%s: status %d, want %d\n%s", step.name, reply.Status, step.status, reply.Stderr)
        }
        expect(t, step.name, document, step.text, reply.HostInputs, reply.HostInputHashes)
      }
    })
  }

  t.Run("check", func(t *testing.T) {
    root, document := prepare(t)
    for _, step := range steps {
      writeCheckServeFile(t, document, step.text)
      writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), step.config)
      written := filepath.Join(t.TempDir(), "observations.json")
      status := runCheck([]string{"--cwd", root, "--plugins-json", manifest, "--check-observations-json", written}, []any{failingPreambleProbe{}}, io.Discard, io.Discard)
      if status != step.status {
        t.Fatalf("%s: status %d, want %d", step.name, status, step.status)
      }
      data, err := os.ReadFile(written)
      if err != nil {
        t.Fatal(err)
      }
      var observed struct {
        HostInputs           []string           `json:"hostInputs"`
        HostInputHashes      map[string]*string `json:"hostInputHashes"`
        ObservationsComplete *bool              `json:"observationsComplete"`
      }
      if err := json.Unmarshal(data, &observed); err != nil {
        t.Fatal(err)
      }
      expect(t, step.name, document, step.text, observed.HostInputs, observed.HostInputHashes)
      if incomplete := observed.ObservationsComplete != nil && !*observed.ObservationsComplete; incomplete != (step.status != 0) {
        t.Errorf("%s: the document is marked incomplete: %t", step.name, incomplete)
      }
    }
  })
}
