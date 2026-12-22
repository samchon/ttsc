package utility

import (
  "bytes"
  "path/filepath"
  "strings"
  "testing"
)

// TestHostOptionsReachTheLoad verifies which private options each command
// takes and what they ask of the load.
//
// The launcher and the host share private options that no user types. A path
// that is taken as relative writes beside whatever directory the host stands
// in, and an option of another command would change a result silently.
//
//  1. Parse the private options of every command, its own and the others'.
//  2. Load a project that turns its emit off, with and without the override.
//  3. Ask for verbatim sources with manifests that are not one check.
//
// @evidence contracts/testing.md#behavioral-verification The production parser and loader answer each request.
// @evidence contracts/testing.md#independent-expectations The refusals and the owner of each option are authored from the launcher's protocol.
// @evidence contracts/testing.md#distinguishing-cases An absolute path differs from a relative one, the owning command from the others, and a flag without a value from one that takes the next argument. One check is the only manifest that keeps its sources.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit. Two Programs of one source are loaded from a temporary folder.
func TestHostOptionsReachTheLoad(t *testing.T) {
  t.Parallel()
  root := t.TempDir()
  result := filepath.Join(root, "result.json")
  for _, c := range []struct {
    command string
    args    []string
    reason  string
    // provenance, checked and emitted name the options that hold a path.
    provenance, checked, emitted string
    sourceOnly                   bool
  }{
    {command: "build", args: []string{"--emit-provenance-json", result}, provenance: result},
    {command: "build", args: []string{"--emit-observations-json", result}, emitted: result},
    {command: "check", args: []string{"--check-observations-json", result}, checked: result},
    {command: "build", args: []string{"--emit-provenance-json", "result.json"}, reason: "emit provenance path must be absolute"},
    {command: "build", args: []string{"--emit-observations-json", "result.json"}, reason: "emit observations path must be absolute"},
    {command: "check", args: []string{"--check-observations-json", "result.json"}, reason: "check observations path must be absolute"},
    {command: "check", args: []string{"--emit-provenance-json", "result.json", "--emit-observations-json", "result.json"}},
    {command: "transform", args: []string{"--check-observations-json", "result.json"}},
    {command: "transform", args: []string{"--source-only"}, sourceOnly: true},
    {command: "transform", args: []string{"--source-only", "--cache-dir=cache"}, sourceOnly: true},
    {command: "build", args: []string{"--source-only"}},
    {command: "build", args: []string{"--emit", "--noEmit"}, reason: "mutually exclusive"},
    {command: "build", args: []string{"--tsgo-args", "{"}, reason: "invalid --tsgo-args"},
  } {
    var report bytes.Buffer
    opts, ok := parseHostOptions(c.command, append([]string{"--cwd", root}, c.args...), nil, &report)
    if ok != (c.reason == "") || !strings.Contains(report.String(), c.reason) || ok && report.Len() != 0 {
      t.Errorf("%s %q: accepted=%t, %q, want the refusal %q", c.command, c.args, ok, &report, c.reason)
    }
    if opts.provenanceJSON != c.provenance || opts.checkObservationsJSON != c.checked ||
      opts.emitObservationsJSON != c.emitted || opts.sourceOnly != c.sourceOnly {
      t.Errorf("%s %q: %+v", c.command, c.args, opts)
    }
  }

  writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"types":[],"noEmit":true},"files":["main.ts"]}`)
  writeCheckServeFile(t, filepath.Join(root, "main.ts"), "export const value = 1;\n")
  load := func(opts hostOptions) (off, ok bool, report string) {
    var stderr bytes.Buffer
    opts.cwd, opts.tsconfig, opts.linked, opts.stderr = root, "tsconfig.json", []any{}, &stderr
    program, _, _, ok := loadUtilityProgramWithDiagnostics(opts)
    if program != nil {
      off = program.ParsedConfig.CompilerOptions().NoEmit.IsTrue()
      _ = program.Close()
    }
    return off, ok, stderr.String()
  }
  for _, emit := range []bool{false, true} {
    if off, ok, report := load(hostOptions{emit: emit}); !ok || off == emit {
      t.Errorf("emit=%t: the load answered noEmit=%t, %t, %q", emit, off, ok, report)
    }
  }
  for _, manifest := range []string{
    ``,
    `[{"name":"one","stage":"transform"}]`,
    `[{"name":"one","stage":"check"},{"name":"two","stage":"check"}]`,
  } {
    _, ok, report := load(hostOptions{sourceOnly: true, pluginsJSON: manifest})
    if ok || !strings.Contains(report, "source-only requires one check adapter") {
      t.Errorf("verbatim sources of %s: %t, %q", manifest, ok, report)
    }
  }
}
