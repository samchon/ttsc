package driver_test

import (
  "errors"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// linkedNoopPlugin implements no linked hook.
type linkedNoopPlugin struct{}

type linkedPreambleErrorPlugin struct{}

func (linkedPreambleErrorPlugin) SourcePreamble(driver.PluginContext) (string, error) {
  return "", errors.New("preamble failed")
}

// TestLoadProgramRefusesBrokenInputs verifies that a load answers no Program for
// an input it cannot read, and says which one.
//
// A config the parser rejects is reported as diagnostics; everything the driver
// reads itself is an error. A linked entry without its package is checked again
// when the hooks run, since a transform dropped in silence would still emit.
//
//  1. Load with an absent, unclosed and invalid config, an invalid argument, a
//     broken payload in each environment variable, a linked entry without a
//     package and a preamble that fails.
//  2. Require no Program and the answer of that input.
//  3. Load with a package, take it away and require the apply to refuse.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram and ApplyLinkedPlugins run over one project; the Program, the error and the diagnostics of each row are read.
// @evidence contracts/testing.md#independent-expectations Each row authors one broken input and names the word its answer must hold.
// @evidence contracts/testing.md#distinguishing-cases Config failures answer diagnostics without an error and driver failures an error; the same entry is refused both while loading and while applying.
// @evidence contracts/testing.md#execution-ownership The driver unit changes the environment and the registry of this process alone and restores them; one Program is opened and closed.
func TestLoadProgramRefusesBrokenInputs(t *testing.T) {
  runAlone(t)
  t.Cleanup(resetLinkedPluginRegistry)
  const entry = `[{"name":"lost","stage":"transform","config":{}}]`
  root := t.TempDir()
  const options = `"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"module":"commonjs","target":"es2020"}`
  writeProjectFile(t, root, "tsconfig.json", `{`+options+`,"files":["index.ts"]}`)
  writeProjectFile(t, root, "unclosed.json", `{"compilerOptions": {"lib":["es5"],`)
  writeProjectFile(t, root, "invalid.json", `{"compilerOptions":{"module":"not-a-module-kind"},"files":["index.ts"]}`)
  writeProjectFile(t, root, "index.ts", "export const value = 1;\n")
  for _, row := range []struct {
    name     string
    config   string
    manifest string
    args     string
    plugin   any
    // want is a part of the error; empty wants diagnostics without one.
    want string
    // code is the first diagnostic's, where the row names one.
    code int32
  }{
    {name: "absent config", config: "absent.json", want: "tsconfig not found"},
    {name: "unclosed config", config: "unclosed.json"},
    {name: "invalid option", config: "invalid.json", code: 6046},
    {name: "invalid argument", args: `["--target","invalid"]`, code: 6046},
    {name: "broken arguments", args: "{not json", want: driver.TsgoArgsEnv},
    {name: "broken manifest", manifest: "{", want: driver.LinkedPluginsEnv},
    {name: "entry without a package", manifest: entry, want: "no linked plugin registered"},
    {name: "failing preamble", manifest: entry, plugin: linkedPreambleErrorPlugin{}, want: "preamble failed"},
  } {
    resetLinkedPluginRegistry()
    if row.plugin != nil {
      driver.RegisterPlugin(row.plugin)
    }
    t.Setenv(driver.LinkedPluginsEnv, row.manifest)
    t.Setenv(driver.TsgoArgsEnv, row.args)
    config := row.config
    if config == "" {
      config = "tsconfig.json"
    }
    program, diagnostics, err := driver.LoadProgram(root, config, driver.LoadProgramOptions{})
    if program != nil {
      _ = program.Close()
      t.Errorf("%s: a Program was returned", row.name)
    }
    if row.want == "" {
      if err != nil || driver.CountErrors(diagnostics) == 0 || row.code != 0 && diagnostics[0].Code != row.code {
        t.Errorf("%s: want diagnostics alone, got %v and %v", row.name, err, diagnostics)
      }
    } else if err == nil || !strings.Contains(err.Error(), row.want) || len(diagnostics) != 0 {
      t.Errorf("%s: want an error with %q, got %v and %v", row.name, row.want, err, diagnostics)
    }
  }

  resetLinkedPluginRegistry()
  driver.RegisterPlugin(linkedNoopPlugin{})
  t.Setenv(driver.LinkedPluginsEnv, entry)
  t.Setenv(driver.TsgoArgsEnv, "")
  program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{})
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %v", err, diagnostics)
  }
  defer program.Close()
  resetLinkedPluginRegistry()
  if err := program.ApplyLinkedPlugins(); err == nil || !strings.Contains(err.Error(), "no linked plugin registered") {
    t.Errorf("the apply took an entry without its package: %v", err)
  }
}
