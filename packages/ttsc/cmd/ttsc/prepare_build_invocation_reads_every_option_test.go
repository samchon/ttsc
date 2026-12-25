package main

import (
  "path/filepath"
  "reflect"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestPrepareBuildInvocationReadsEveryOption verifies what a build's arguments
// ask of the compiler and which of them are refused before it loads.
//
// An option that is parsed and then dropped leaves a build that succeeds with
// the wrong output, and no later step can tell.
//
//  1. Prepare one invocation that sets every option and one that sets none.
//  2. Require the whole request, so a lost or crossed option differs.
//  3. Refuse a relative provenance path, both emit overrides together and a
//     malformed forwarded list, each with its reason.
//  4. Hold the same for the two API commands, which force their own emit policy.
//
// @evidence contracts/testing.md#behavioral-verification The production preparation parses each argument list, and the whole request or refusal is compared.
// @evidence contracts/testing.md#independent-expectations The requests are authored from the options' documented meanings.
// @evidence contracts/testing.md#distinguishing-cases A verbose build is not quiet, an explicit quiet one stays so, and every option has a value of its own. The three refusals have three reasons.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over argument lists. Nothing is loaded.
func TestPrepareBuildInvocationReadsEveryOption(t *testing.T) {
  t.Setenv(driver.SemanticConfigPathEnv, "semantic.json")
  root := t.TempDir()
  proof := filepath.Join(root, "proof.json")
  for _, c := range []struct {
    name string
    args []string
    want buildCommandRequest
  }{
    {"defaults", []string{"--cwd", root}, buildCommandRequest{
      cwd: root, tsconfigPath: "tsconfig.json", quiet: true,
      options: driver.LoadProgramOptions{SemanticConfigPath: "semantic.json"},
    }},
    {"every option", []string{
      "--cwd", root, "--tsconfig", "app.json", "--verbose", "--emit", "--outDir", "products",
      "--manifest", "files.json", "--emit-provenance-json", proof, "--singleThreaded", "--checkers", "3",
      `--tsgo-args=["--strict"]`, "--strict",
    }, buildCommandRequest{
      cwd: root, tsconfigPath: "app.json", manifestPath: "files.json", provenancePath: proof,
      options: driver.LoadProgramOptions{
        ForceEmit: true, OutDir: "products", SemanticConfigPath: "semantic.json",
        SingleThreaded: true, Checkers: 3, TsgoArgs: []string{"--strict"},
      },
    }},
    {"analysis only", []string{"--cwd", root, "--noEmit", "--quiet"}, buildCommandRequest{
      cwd: root, tsconfigPath: "tsconfig.json", quiet: true,
      options: driver.LoadProgramOptions{ForceNoEmit: true, SemanticConfigPath: "semantic.json"},
    }},
  } {
    var got buildCommandRequest
    status, _, report := captureCommand(t, func(cmd command) int {
      var status int
      got, status = cmd.prepareBuildInvocation(c.args)
      return status
    })
    if status != 0 || report != "" || !reflect.DeepEqual(got, c.want) {
      t.Errorf("%s: %+v, status %d, %q, want %+v", c.name, got, status, report, c.want)
    }
  }
  for _, c := range []struct {
    args   []string
    reason string
  }{
    {[]string{"--emit-provenance-json", "proof.json"}, "emit provenance path must be absolute"},
    {[]string{"--emit", "--noEmit"}, "mutually exclusive"},
    {[]string{"--tsgo-args", "{"}, "invalid --tsgo-args"},
  } {
    status, _, report := captureCommand(t, func(cmd command) int {
      _, status := cmd.prepareBuildInvocation(append([]string{"--cwd", root}, c.args...))
      return status
    })
    if status != 2 || !strings.Contains(report, c.reason) {
      t.Errorf("%q: status %d, %q, want the refusal %q", c.args, status, report, c.reason)
    }
  }

  compile := driver.LoadProgramOptions{ForceEmit: true, SemanticConfigPath: "semantic.json"}
  transform := driver.LoadProgramOptions{ForceNoEmit: true, SemanticConfigPath: "semantic.json"}
  chosen := func(options driver.LoadProgramOptions) driver.LoadProgramOptions {
    options.SingleThreaded, options.Checkers, options.TsgoArgs = true, 3, []string{"--strict"}
    return options
  }
  every := []string{
    "--tsconfig", "app.json", "--singleThreaded", "--checkers", "3", `--tsgo-args=["--strict"]`, "--strict",
  }
  for _, c := range []struct {
    name    string
    prepare func(command, []string) (apiCommandRequest, int)
    args    []string
    want    apiCommandRequest
  }{
    {"compile defaults", command.prepareAPICompileInvocation, nil,
      apiCommandRequest{cwd: root, tsconfigPath: "tsconfig.json", options: compile}},
    {"compile with every option", command.prepareAPICompileInvocation, append([]string{"--incremental-emit"}, every...),
      apiCommandRequest{cwd: root, tsconfigPath: "app.json", options: chosen(compile), incrementalEmit: true}},
    {"transform defaults", command.prepareAPITransformInvocation, nil,
      apiCommandRequest{cwd: root, tsconfigPath: "tsconfig.json", options: transform}},
    {"transform with every option", command.prepareAPITransformInvocation, every,
      apiCommandRequest{cwd: root, tsconfigPath: "app.json", options: chosen(transform)}},
  } {
    var got apiCommandRequest
    status, _, report := captureCommand(t, func(cmd command) int {
      var status int
      got, status = c.prepare(cmd, append([]string{"--cwd", root}, c.args...))
      return status
    })
    if status != 0 || report != "" || !reflect.DeepEqual(got, c.want) {
      t.Errorf("%s: %+v, status %d, %q, want %+v", c.name, got, status, report, c.want)
    }
    status, _, report = captureCommand(t, func(cmd command) int {
      _, status := c.prepare(cmd, []string{"--cwd", root, "--tsgo-args", "{"})
      return status
    })
    if status != 2 || !strings.Contains(report, "invalid --tsgo-args") {
      t.Errorf("%s: a malformed forwarded list ended with %d, %q", c.name, status, report)
    }
  }
}
