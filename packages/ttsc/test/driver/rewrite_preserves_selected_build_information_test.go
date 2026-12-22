package driver_test

import (
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverRewritePreservesSelectedBuildInformation Verifies build information
// is never taken for a script, whatever its name.
//
// `tsBuildInfoFile` may be named like the script of a source. Patching it would
// corrupt the next incremental build, or fail an emit that writes nothing else.
//
//  1. Name the state file `input.js`, like the registered source's script.
//  2. Emit with and without scripts, raw and with the rewrite.
//  3. Require the raw state bytes, and the replacement where a script is written.
//  4. Fail the state writer, and require its error as an emit diagnostic.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram, EmitAllRaw and EmitAll write the state and the script, whose texts are checked; a writer's error becomes a diagnostic.
// @evidence contracts/testing.md#independent-expectations The compiler's raw state is the reference for the rewritten emit's; file names and the replacement are authored here.
// @evidence contracts/testing.md#distinguishing-cases With noEmit the state is the only output, so no script can use up the registration first; an ordinary emit writes both.
// @evidence contracts/testing.md#execution-ownership This Go unit loads one Program over a temporary project per mode in process.
func TestDriverRewritePreservesSelectedBuildInformation(t *testing.T) {
  for _, noEmit := range []bool{false, true} {
    t.Run(fmt.Sprintf("noEmit=%t", noEmit), func(t *testing.T) {
      root := t.TempDir()
      state := filepath.Join(root, "cache", "input.js")
      javascript := filepath.Join(root, "dist", "input.js")
      config, err := json.Marshal(map[string]any{
        "compilerOptions": map[string]any{
          "module": "commonjs", "target": "es2020", "strict": true,
          "lib": []string{"es5"}, "skipDefaultLibCheck": true,
          "rootDir": "src", "outDir": "dist", "incremental": true,
          "tsBuildInfoFile": "cache/input.js", "noEmit": noEmit,
        },
        "files": []string{"src/input.ts"},
      })
      if err != nil {
        t.Fatal(err)
      }
      writeProjectFile(t, root, "tsconfig.json", string(config))
      writeProjectFile(t, root, "src/input.ts", `const plugin = { make(): string { return "original"; } };
export const value = plugin.make();
`)
      program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{})
      if err != nil || program == nil || len(diagnostics) != 0 {
        t.Fatalf("load: diagnostics=%#v err=%v", diagnostics, err)
      }
      defer program.Close()
      source := program.SourceFile(filepath.Join(root, "src", "input.ts"))
      if source == nil {
        t.Fatal("missing source file")
      }
      rewrites := driver.NewRewriteSet()
      rewrites.Add(driver.Rewrite{File: source, RootName: "plugin", Method: "make", Replacement: `"selected-state-replaced"`, ConsumeParens: true})
      capture := func(outputs map[string]string) shimcompiler.WriteFile {
        return func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
          outputs[filepath.Clean(string(file))] = text
          return nil
        }
      }
      raw := map[string]string{}
      _, diagnostics, err = program.EmitAllRaw(capture(raw))
      if err != nil || len(diagnostics) != 0 {
        t.Errorf("raw: diagnostics=%#v err=%v", diagnostics, err)
      }
      output := map[string]string{}
      _, diagnostics, err = program.EmitAll(rewrites, capture(output))
      if err != nil || len(diagnostics) != 0 {
        t.Errorf("rewrite: diagnostics=%#v err=%v", diagnostics, err)
      }
      var document struct {
        Version string `json:"version"`
      }
      if jsonErr := json.Unmarshal([]byte(raw[state]), &document); jsonErr != nil || document.Version == "" {
        t.Errorf("raw selected state is not versioned JSON: %v %q", jsonErr, raw[state])
      }
      if output[state] == "" || output[state] != raw[state] {
        t.Errorf("selected state changed or omitted: raw=%q rewritten=%q", raw[state], output[state])
      }
      if noEmit {
        if len(output) != 1 {
          t.Errorf("noEmit must write only selected state: %v", sortedKeys(output))
        }
        _, diagnostics, err = program.EmitAll(rewrites, func(file shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
          return os.ErrPermission
        })
        sawWriterFailure := false
        for _, diagnostic := range diagnostics {
          if strings.Contains(diagnostic.Message, os.ErrPermission.Error()) {
            sawWriterFailure = true
          }
        }
        if err != nil || !sawWriterFailure {
          t.Errorf("metadata writer failure was not reported: diagnostics=%#v err=%v", diagnostics, err)
        }
      } else if !strings.HasPrefix(output[javascript], "\"use strict\";\n"+driver.RewriteSentinel+"\n") || !strings.Contains(output[javascript], `exports.value = "selected-state-replaced";`) {
        t.Errorf("live JavaScript rewrite missing: %s", output[javascript])
      }
    })
  }
}
