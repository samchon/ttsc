package utility

import (
  "bytes"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestHostOptionsReachTheLoad verifies which private options each command
// takes and what they ask of the load.
//
// The launcher and the host share private options that no user types. A path
// that is taken as relative writes beside whatever directory the host stands
// in, and an option of another command would change a result silently.
//
//  1. Parse the private options of every command, its own and the others', and
//     the common ones with a value of their own each.
//     Parse the summary and thread options and load batch checks with the latter.
//  2. Load a project that turns its emit off, with and without the override.
//  3. Ask for verbatim sources with manifests that are not one check.
//  4. Build with and without a summary.
//     Check a clean and a failing project whose private result cannot be
//     written: only the clean one changes its status.
//
// @evidence contracts/testing.md#behavioral-verification The production parser and loader answer each request.
// @evidence contracts/testing.md#independent-expectations The refusals and the owner of each option are authored from the launcher's protocol.
// @evidence contracts/testing.md#distinguishing-cases An absolute path differs from a relative one, the owning command from the others, and a flag without a value from one that takes the next argument. One check is the only manifest that keeps its sources.
// @evidence contracts/testing.md#execution-ownership An in-process sequential Go unit, since it sets the batch marker. Every Program holds one source of a temporary folder, and linked plugins are values.
func TestHostOptionsReachTheLoad(t *testing.T) {
  // Every load but a batch check pins one checker, whatever count it was given.
  t.Setenv("TTSC_BATCH", "1")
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

  for _, command := range []string{"build", "check", "transform", "serve"} {
    opts, ok := parseHostOptions(command, []string{
      "--cwd", filepath.Join(root, "child") + string(filepath.Separator) + "..", "--tsconfig=app.json", "--outDir", "products", "--emit",
      "--plugins-json", "[]", `--tsgo-args=["--strict"]`, "--strict", "x",
    }, nil, nil)
    if !ok || opts.cwd != root || opts.tsconfig != "app.json" || opts.outDir != "products" || !opts.emit || opts.noEmit ||
      opts.pluginsJSON != "[]" || !slices.Equal(opts.tsgoArgs, []string{"--strict"}) {
      t.Errorf("%s: accepted=%t, %+v", command, ok, opts)
    }
    if opts, ok := parseHostOptions(command, []string{"--cwd", root, "--noEmit"}, nil, nil); !ok || opts.emit || !opts.noEmit ||
      opts.tsconfig != "tsconfig.json" || opts.outDir != "" || opts.pluginsJSON != "" || opts.tsgoArgs != nil {
      t.Errorf("%s without options: accepted=%t, %+v", command, ok, opts)
    }
  }

  writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"types":[],"noEmit":true},"files":["main.ts"]}`)
  writeCheckServeFile(t, filepath.Join(root, "main.ts"), "export const value = 1;\n")
  // The threads the last loaded Program was asked to use.
  var single bool
  var checkers int
  load := func(opts hostOptions) (off, ok bool, report string) {
    var stderr bytes.Buffer
    opts.cwd, opts.tsconfig, opts.linked, opts.stderr = root, "tsconfig.json", []any{}, &stderr
    program, _, _, ok := loadUtilityProgramWithDiagnostics(opts)
    if program != nil {
      options := program.ParsedConfig.CompilerOptions()
      off, single, checkers = options.NoEmit.IsTrue(), options.SingleThreaded.IsTrue(), 0
      if options.Checkers != nil {
        checkers = *options.Checkers
      }
      _ = program.Close()
    }
    return off, ok, stderr.String()
  }
  for _, c := range []struct {
    args           []string
    quiet, verbose bool
    single         bool
    checkers       int
  }{
    {quiet: true},
    {args: []string{"--quiet=false"}},
    {args: []string{"--verbose"}, quiet: true, verbose: true},
    {args: []string{"--singleThreaded"}, quiet: true, single: true},
    {args: []string{"--checkers", "3"}, quiet: true, checkers: 3},
  } {
    opts, ok := parseHostOptions("check", append([]string{"--cwd", root}, c.args...), nil, nil)
    if !ok || opts.quiet != c.quiet || opts.verbose != c.verbose || opts.singleThreaded != c.single || opts.checkers != c.checkers {
      t.Errorf("%q: accepted=%t, %+v", c.args, ok, opts)
      continue
    }
    if !c.single && c.checkers == 0 {
      continue
    }
    if _, ok, report := load(opts); !ok || single != c.single || checkers != c.checkers {
      t.Errorf("%q: the Program has singleThreaded=%t, checkers=%d: %t, %q", c.args, single, checkers, ok, report)
    }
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

  // The launcher names the config an author wrote beside a generated wrapper. Only
  // an absolute name is one, so the refusal shows that the load received it.
  t.Setenv(driver.SemanticConfigPathEnv, "authored.json")
  if _, ok, report := load(hostOptions{}); ok || !strings.Contains(report, "authored.json") {
    t.Errorf("the load did not take the authored config's name: %t, %q", ok, report)
  }
  t.Setenv(driver.SemanticConfigPathEnv, "")

  project := []string{"--cwd", root, "--tsconfig", "tsconfig.json"}
  for _, c := range []struct {
    args    []string
    summary bool
  }{
    {args: []string{"--emit"}},
    {args: []string{"--emit", "--quiet=false"}, summary: true},
    {args: []string{"--emit", "--verbose"}, summary: true},
  } {
    var stdout, stderr bytes.Buffer
    status := runBuild(append(project[:4:4], c.args...), []any{}, &stdout, &stderr)
    want := ""
    if c.summary {
      want = "// ttsc utility: plugins=0 emit=true\n// ttsc utility: emitted=1 files\n"
    }
    if status != 0 || !strings.HasPrefix(stdout.String(), want) || (stdout.Len() != 0) != c.summary {
      t.Errorf("build %q: %d, %q, %q", c.args, status, &stdout, &stderr)
    }
  }

  // The folder of the result does not exist, so its write fails.
  unwritable := append(project[:4:4], "--check-observations-json", filepath.Join(root, "missing", "result.json"))
  for _, c := range []struct {
    text   string
    status int
  }{
    {"export const value = 1;\n", 3},
    {"export const value: string = 1;\n", 2},
  } {
    writeCheckServeFile(t, filepath.Join(root, "main.ts"), c.text)
    var stdout, stderr bytes.Buffer
    status := runCheck(unwritable, []any{}, &stdout, &stderr)
    if status != c.status || !strings.Contains(stderr.String(), "check observations write failed") {
      t.Errorf("check of %q without its result: %d, %q", c.text, status, &stderr)
    }
  }
}
