package main

import (
  "encoding/json"
  "io"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// unobservedInputsPlugin is a linked hook that cannot name everything it read.
type unobservedInputsPlugin struct{}

func (unobservedInputsPlugin) ApplyProgram(_ *driver.Program, ctx driver.PluginContext) error {
  ctx.ReportObservationIncomplete()
  return nil
}

// TestAPIAnswersStateWhatTheyLack verifies an API answer whose inputs are not
// all known, and one that nobody can read.
//
// A bundler reuses an answer while the named inputs hold. It must hear when a
// hook read more than it named, and it must not take a cut answer for a whole
// one because the command ended with 0.
//
//  1. Transform a valid project without a hook and with one that reports unnamed
//     reads. Only the second answer may deny complete observations.
//  2. Close the reader of the output of both API commands, and require status 3
//     with the cause.
//
// @evidence contracts/testing.md#behavioral-verification Each command loads the project, runs the linked hook and encodes its answer.
// @evidence contracts/testing.md#independent-expectations The public contract states the flag, status 3 and the prefix. The pipe supplies the cause.
// @evidence contracts/testing.md#distinguishing-cases The two transforms differ in the hook alone, and the failed writes follow a valid compilation.
// @evidence contracts/testing.md#execution-ownership The unit runs both commands in its process over a temporary project. Each command has streams and plugins of its own.
func TestAPIAnswersStateWhatTheyLack(t *testing.T) {
  t.Setenv(driver.LinkedPluginsEnv, "")
  root := t.TempDir()
  writeCommandProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"types":[],"skipDefaultLibCheck":true},"files":["main.ts"]}`)
  writeCommandProjectFile(t, root, "main.ts", "export const value = 1;\n")
  for name, plugins := range map[string]*[]driver.PluginEntry{
    "complete":   nil,
    "incomplete": {{Name: "unobserved", Stage: "transform", Plugin: unobservedInputsPlugin{}}},
  } {
    code, out, report := captureCommand(t, func(c command) int {
      c.plugins = plugins
      return c.run([]string{"api-transform", "--cwd", root})
    })
    var answer apiTransformResult
    if err := json.Unmarshal([]byte(out), &answer); err != nil || code != 0 || report != "" || answer.TypeScript["main.ts"] == "" {
      t.Fatalf("%s: status %d, %v, %q, %q", name, code, err, out, report)
    }
    if denied := answer.ObservationsComplete != nil && !*answer.ObservationsComplete; denied != (plugins != nil) || !denied && answer.ObservationsComplete != nil {
      t.Errorf("%s: the answer states its observations as %s", name, out)
    }
  }
  for _, name := range []string{"api-compile", "api-transform"} {
    code, _, report := captureCommand(t, func(c command) int {
      reader, writer := io.Pipe()
      _ = reader.Close()
      c.stdout = writer
      return c.run([]string{name, "--cwd", root})
    })
    if code != 3 || !strings.Contains(report, "ttsc "+name+": write result: "+io.ErrClosedPipe.Error()) {
      t.Errorf("%s without a reader ended with %d: %q", name, code, report)
    }
  }
}
