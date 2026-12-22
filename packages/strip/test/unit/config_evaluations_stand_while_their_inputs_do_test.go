package strip_test

import (
  "crypto/sha256"
  "errors"
  "fmt"
  "os"
  "os/exec"
  "path/filepath"
  "reflect"
  "testing"

  shared "github.com/samchon/ttsc/packages/strip/test/internal/shared"
  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// TestConfigEvaluationsStandWhileTheirInputsDo verifies when a resident host
// starts a process for an executable strip.config.
//
// Each edit of a source file loads the config again. The evaluation is a whole
// process, so its value is kept until something it was made from changes, and a
// value nothing proves is never kept.
//
//  1. Load both formats twice with a module in a linked package, and require one process, the same value and the same reports.
//  2. Change one input or one part of the request at a time, and require exactly one more process.
//  3. Answer without a complete proof or with a failure, and require a process for every load.
//  4. Require the driver's own edge to keep values, for every hook alike.
//
// @evidence contracts/testing.md#behavioral-verification The production config loader runs with a counted process whose value names its run, so a stale value and a needless process are both visible.
// @evidence contracts/testing.md#independent-expectations Run counts are literals. Digests are computed from the bytes each file was written with, and the directory digest is a literal of the recorder's protocol.
// @evidence contracts/testing.md#distinguishing-cases Content, disappearance, appearance, replacement by a directory and a retargeted link each change one input kind. Another config, resolution root, working directory, environment, runtime and process change only the request, and a new temporary directory changes nothing. An incomplete observation, a missing hash, a missing physical path and a failure differ in what they lack.
// @evidence contracts/testing.md#execution-ownership The loader runs in the Go test process over ordinary files, and the process is a supplied function.
func TestConfigEvaluationsStandWhileTheirInputsDo(t *testing.T) {
  t.Setenv("TTSC_PLUGIN_CONFIG_DIR", "")
  const directoryDigest = "fd0fa85627c31fbf7205edf2a65a517a63bc9e66d7907804e0c613cf5b691cb1"
  type answer struct {
    Value     any                `json:"value"`
    Complete  bool               `json:"complete"`
    Inputs    []string           `json:"inputs"`
    Hashes    map[string]*string `json:"hashes"`
    Realpaths map[string]*string `json:"realpaths"`
  }
  type fixture struct {
    root, config, module, absent, link string
    runs                               int
    failure                            error
    alter                              func(*answer)
    edge                               configLoaderEdge
  }
  prepare := func(extension string) *fixture {
    root := shared.StripRealpathIfPossible(t.TempDir())
    f := &fixture{
      root:   root,
      config: filepath.Join(root, "strip.config"+extension),
      module: filepath.Join(root, "module.cjs"),
      absent: filepath.Join(root, "module.js"),
      link:   filepath.Join(root, "link"),
    }
    shared.WriteFile(t, f.config, "config")
    shared.WriteFile(t, f.module, "module")
    for _, target := range []string{"first", "second"} {
      if err := os.Mkdir(filepath.Join(root, target), 0o755); err != nil {
        t.Fatal(err)
      }
    }
    linkDirectory(t, filepath.Join(root, "first"), f.link)
    // pnpm links a workspace package, so its modules lie below the link.
    linked, physical := filepath.Join(f.link, "index.js"), filepath.Join(root, "first", "index.js")
    shared.WriteFile(t, physical, "linked")
    // A resolution also looks below a file, where nothing can be.
    below := filepath.Join(f.module, "package.json")
    f.edge = stripNativeConfigLoaderEdge()
    f.edge.evaluations = &configevaluations.Store{}
    f.edge.run = func(*exec.Cmd) ([]byte, error) {
      f.runs++
      if f.failure != nil {
        return nil, f.failure
      }
      out := answer{
        Value:     map[string]any{"calls": []string{fmt.Sprintf("run%d", f.runs)}},
        Complete:  true,
        Inputs:    []string{f.absent, f.config, f.link, linked, f.module, below},
        Hashes:    map[string]*string{f.absent: nil, below: nil},
        Realpaths: map[string]*string{f.absent: nil, below: nil},
      }
      for _, file := range []string{f.config, f.module} {
        if stat, err := os.Stat(file); err != nil || stat.IsDir() {
          out.Hashes[file], out.Realpaths[file] = nil, nil
          continue
        }
        digest := fmt.Sprintf("%x", sha256.Sum256([]byte(readFile(t, file))))
        out.Hashes[file], out.Realpaths[file] = &digest, &file
      }
      digest, target := directoryDigest, filepath.Join(root, "first")
      out.Hashes[f.link], out.Realpaths[f.link] = &digest, &target
      content := fmt.Sprintf("%x", sha256.Sum256([]byte("linked")))
      out.Hashes[linked], out.Realpaths[linked] = &content, &physical
      if f.alter != nil {
        f.alter(&out)
      }
      return []byte(shared.MustJSON(t, out)), nil
    }
    return f
  }
  // load returns the call the config names, which tells the run it came from.
  load := func(f *fixture, base string) (string, map[string]string, error) {
    t.Helper()
    reports := map[string]string{}
    report := func(kind string) func(string, *string) {
      return func(file string, value *string) {
        reports[kind+file] = "absent"
        if value != nil {
          reports[kind+file] = *value
        }
      }
    }
    config, err := stripLoadStripConfigMapWithReporters(
      f.edge, map[string]any{"configFile": f.config}, base, "",
      func(file string) { reports["input "+file] = "" }, report("hash "), report("realpath "),
    )
    if err != nil {
      return "", reports, err
    }
    return config["calls"].([]any)[0].(string), reports, nil
  }
  expect := func(label string, f *fixture, base, want string, runs int) map[string]string {
    t.Helper()
    got, reports, err := load(f, base)
    if err != nil || got != want || f.runs != runs {
      t.Errorf("%s: value %q after %d processes, err=%v, want %q after %d", label, got, f.runs, err, want, runs)
    }
    return reports
  }

  for _, extension := range []string{".js", ".cjs", ".mjs", ".ts", ".cts", ".mts"} {
    f := prepare(extension)
    first := expect(extension, f, f.root, "run1", 1)
    second := expect(extension+" again", f, f.root, "run1", 1)
    if len(first) != 18 || !reflect.DeepEqual(first, second) {
      t.Errorf("%s: the kept value reports %v, the evaluation %v", extension, second, first)
    }
  }

  elsewhere := t.TempDir()
  for _, scenario := range []struct {
    label  string
    change func(*fixture)
    base   string
  }{
    {"an edited config", func(f *fixture) { shared.WriteFile(t, f.config, "edited") }, ""},
    {"an edited module", func(f *fixture) { shared.WriteFile(t, f.module, "edited") }, ""},
    {"a module that disappeared", func(f *fixture) {
      if err := os.Remove(f.module); err != nil {
        t.Fatal(err)
      }
    }, ""},
    {"a module that became a directory", func(f *fixture) {
      if err := errors.Join(os.Remove(f.module), os.Mkdir(f.module, 0o755)); err != nil {
        t.Fatal(err)
      }
    }, ""},
    {"an edited module of a linked package", func(f *fixture) {
      shared.WriteFile(t, filepath.Join(f.root, "first", "index.js"), "edited")
    }, ""},
    {"a file that appeared", func(f *fixture) { shared.WriteFile(t, f.absent, "") }, ""},
    {"a link without a target that appeared", func(f *fixture) {
      target := filepath.Join(f.root, "gone")
      if err := os.Mkdir(target, 0o755); err != nil {
        t.Fatal(err)
      }
      linkDirectory(t, target, f.absent)
      if err := os.Remove(target); err != nil {
        t.Fatal(err)
      }
    }, ""},
    {"a retargeted link", func(f *fixture) {
      if err := os.Remove(f.link); err != nil {
        t.Fatal(err)
      }
      // The same content leaves only the physical path to tell them apart.
      shared.WriteFile(t, filepath.Join(f.root, "second", "index.js"), "linked")
      linkDirectory(t, filepath.Join(f.root, "second"), f.link)
    }, ""},
    {"another resolution root", func(*fixture) {}, elsewhere},
    {"another working directory", func(f *fixture) { t.Chdir(f.root) }, ""},
    {"another environment", func(*fixture) { t.Setenv("STRIP_MODE", "changed") }, ""},
    {"another runtime", func(*fixture) { t.Setenv("TTSC_NODE_BINARY", "another-node") }, ""},
    // A new process, of this version or of another, begins with nothing.
    {"another process", func(f *fixture) { f.edge.evaluations = &configevaluations.Store{} }, ""},
  } {
    f := prepare(".cjs")
    expect(scenario.label+", before", f, f.root, "run1", 1)
    scenario.change(f)
    base := f.root
    if scenario.base != "" {
      base = scenario.base
    }
    expect(scenario.label, f, base, "run2", 2)
  }

  for _, scenario := range []struct {
    label string
    alter func(*fixture, *answer)
  }{
    {"an incomplete observation", func(_ *fixture, out *answer) { out.Complete = false }},
    {"an input without a hash", func(f *fixture, out *answer) { delete(out.Hashes, f.module) }},
    {"an input without a physical path", func(f *fixture, out *answer) { delete(out.Realpaths, f.module) }},
    {"an absent file without a proof", func(f *fixture, out *answer) { delete(out.Realpaths, f.absent) }},
    {"a file that could not be read", func(f *fixture, out *answer) { out.Hashes[f.module] = nil }},
    {"no input at all", func(_ *fixture, out *answer) { out.Inputs = []string{} }},
  } {
    f := prepare(".cjs")
    f.alter = func(out *answer) { scenario.alter(f, out) }
    expect(scenario.label, f, f.root, "run1", 1)
    expect(scenario.label+" again", f, f.root, "run2", 2)
  }

  // A transform host names a new temporary directory for every request.
  request := prepare(".cjs")
  expect("one request", request, request.root, "run1", 1)
  for _, name := range []string{"TEMP", "TMP", "TMPDIR"} {
    t.Setenv(name, elsewhere)
  }
  expect("the next request", request, request.root, "run1", 1)

  // Two plugin entries can name two configs of one project.
  f := prepare(".cjs")
  one, other := f.config, filepath.Join(f.root, "other.cjs")
  shared.WriteFile(t, other, "other")
  expect("one config", f, f.root, "run1", 1)
  f.config = other
  expect("another config", f, f.root, "run2", 2)
  expect("another config again", f, f.root, "run2", 2)
  f.config = one
  expect("one config again", f, f.root, "run1", 2)

  // A failure is not kept, and neither is the value it replaced.
  f = prepare(".cjs")
  expect("before a failure", f, f.root, "run1", 1)
  shared.WriteFile(t, f.config, "broken")
  f.failure = errors.New("exit status 1")
  for runs := 2; runs <= 3; runs++ {
    if _, _, err := load(f, f.root); err == nil || f.runs != runs {
      t.Errorf("a failing config: %d processes err=%v, want %d and an error", f.runs, err, runs)
    }
  }
  f.failure = nil
  shared.WriteFile(t, f.config, "config")
  expect("after a failure", f, f.root, "run4", 4)

  if kept := stripNativeConfigLoaderEdge().evaluations; kept == nil || kept != stripNativeConfigLoaderEdge().evaluations {
    t.Error("the driver's own edge keeps no value from one hook to the next")
  }
}
