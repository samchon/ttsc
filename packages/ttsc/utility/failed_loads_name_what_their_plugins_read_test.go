package utility

import (
  "bytes"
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

// failingPreambleVariable is a variable the probe reads and nobody sets.
const failingPreambleVariable = "TTSC_TEST_FAILING_PREAMBLE"

// failingPreambleProbe reads a variable, reports the document it reads and then
// refuses one that says so, as a banner configuration that throws does.
type failingPreambleProbe struct{}

func (failingPreambleProbe) SourcePreamble(ctx driver.PluginContext) (string, error) {
  ctx.Env(failingPreambleVariable)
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
//  2. Take the same steps with one-shot check, build and transform: the
//     observation document, or the envelope, says the same, and is incomplete
//     whenever the load failed. It also names the variable the plugin read. The
//     envelope carries the error too. One transform-serve host answers with the
//     same envelopes.
//  3. Transform a project without a config or a plugin: no file was named, so
//     there is no envelope that a caller could keep.
//
// @evidence contracts/testing.md#behavioral-verification The real resident hosts and one-shot commands answer over a temporary project, and their replies, documents and envelopes are read.
// @evidence contracts/testing.md#independent-expectations The digest of each step is that of the authored text, and only the repaired step may succeed.
// @evidence contracts/testing.md#distinguishing-cases A plugin's own error stands beside a config error after the plugin succeeded, both beside a load that succeeds, and an error with a named file beside one without.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one small temporary project with a linked plugin as a value, or named by the plan of its environment; it starts no process.
func TestFailedLoadsNameWhatTheirPluginsRead(t *testing.T) {
  const config = `{"compilerOptions":{"lib":["es5"],"types":[],"skipDefaultLibCheck":true,"target":"es2020","module":"commonjs","rootDir":"src","outDir":"dist"},"include":["src"]}`
  const manifest = `[{"name":"probe","stage":"transform","config":{"document":"banner.txt"}}]`
  type load struct {
    name, text, config string
    status             int
  }
  steps := []load{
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

  // A one-shot command names them in the document its option asks for, and a
  // transform in its envelope.
  observe := func(t *testing.T, step load, document string, data []byte, envelope bool) {
    t.Helper()
    var observed struct {
      Diagnostics          []transformDiagnostic `json:"diagnostics"`
      HostInputs           []string              `json:"hostInputs"`
      HostInputHashes      map[string]*string    `json:"hostInputHashes"`
      EnvironmentInputs    map[string]*string    `json:"environmentInputs"`
      ObservationsComplete *bool                 `json:"observationsComplete"`
    }
    if err := json.Unmarshal(data, &observed); err != nil {
      t.Fatalf("%s: %v in %q", step.name, err, data)
    }
    expect(t, step.name, document, step.text, observed.HostInputs, observed.HostInputHashes)
    if value, named := observed.EnvironmentInputs[failingPreambleVariable]; !named || value != nil || len(observed.EnvironmentInputs) != 1 {
      t.Errorf("%s: the variables are %v, want %s as unset", step.name, observed.EnvironmentInputs, failingPreambleVariable)
    }
    if incomplete := observed.ObservationsComplete != nil && !*observed.ObservationsComplete; incomplete != (step.status != 0) {
      t.Errorf("%s: the inputs are marked incomplete: %t", step.name, incomplete)
    }
    if envelope && (len(observed.Diagnostics) != 0) != (step.status != 0) {
      t.Errorf("%s: the envelope reports %v", step.name, observed.Diagnostics)
    }
  }
  for _, command := range []struct {
    name, document string
    run            func([]string, []any, io.Writer, io.Writer) int
  }{
    {"check", "--check-observations-json", runCheck},
    {"build", "--emit-observations-json", runBuild},
    {"transform", "", runTransform},
  } {
    t.Run(command.name, func(t *testing.T) {
      root, document := prepare(t)
      for _, step := range steps {
        writeCheckServeFile(t, document, step.text)
        writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), step.config)
        args := []string{"--cwd", root, "--plugins-json", manifest}
        written := filepath.Join(t.TempDir(), "observations.json")
        if command.document != "" {
          args = append(args, command.document, written)
        }
        var stdout, stderr bytes.Buffer
        if status := command.run(args, []any{failingPreambleProbe{}}, &stdout, &stderr); status != step.status {
          t.Fatalf("%s: status %d, want %d\n%s", step.name, status, step.status, &stderr)
        }
        data := stdout.Bytes()
        if command.document != "" {
          var err error
          if data, err = os.ReadFile(written); err != nil {
            t.Fatal(err)
          }
        }
        observe(t, step, document, data, command.document == "")
      }
    })
  }

  t.Run("transform-serve", func(t *testing.T) {
    root, document := prepare(t)
    plan := filepath.Join(t.TempDir(), "plan.json")
    writeCheckServeFile(t, plan, `{"projects":[],"entries":[-1],"registrations":[6]}`)
    t.Setenv("TTSC_LINKED_TRANSFORM_PROJECTS", plan)
    t.Setenv("TTSC_COMPILATION_SNAPSHOT", "")
    state := &transformServeState{}
    defer state.close()
    for _, step := range steps {
      writeCheckServeFile(t, document, step.text)
      writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), step.config)
      answer, stderr := askTransformServe(t, state, transformServeRequest{Nonce: step.name, Args: []string{"--cwd", root, "--plugins-json", manifest}})
      if answer.Status != step.status {
        t.Fatalf("%s: status %d, want %d\n%s", step.name, answer.Status, step.status, stderr)
      }
      observe(t, step, document, []byte(answer.Stdout), true)
    }
  })

  t.Run("transform without a named file", func(t *testing.T) {
    root, _ := prepare(t) // It has no config yet, which is a load error.
    var stdout bytes.Buffer
    if status := runTransform([]string{"--cwd", root}, []any{}, &stdout, io.Discard); status != 2 || stdout.Len() != 0 {
      t.Errorf("status %d with %q, want 2 without an envelope", status, &stdout)
    }
  })
}
