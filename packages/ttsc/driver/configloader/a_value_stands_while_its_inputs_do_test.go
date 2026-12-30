package configloader

import (
  "crypto/sha256"
  "encoding/json"
  "errors"
  "fmt"
  "os"
  "os/exec"
  "path/filepath"
  "reflect"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// counted is a config with one input of each kind and a process that counts its
// runs. The value of a run is its number.
type counted struct {
  root, config, module, absent, link string
  runs                               int
  failure                            error
  alter                              func(*configevaluations.Evaluation)
  loader                             *Loader
  outside                            edge
}

func newCounted(t *testing.T, extension string) *counted {
  t.Helper()
  root := realTempDir(t)
  c := &counted{
    root:   root,
    config: filepath.Join(root, "plugin.config"+extension),
    module: filepath.Join(root, "module.cjs"),
    absent: filepath.Join(root, "module.js"),
    link:   filepath.Join(root, "link"),
    loader: &Loader{Plugin: "sample"},
  }
  writeFile(t, c.config, "config")
  writeFile(t, c.module, "module")
  // pnpm links a package of the workspace, so its modules lie below the link.
  first := filepath.Join(root, "first")
  physical := filepath.Join(first, "index.js")
  writeFile(t, physical, "linked")
  linkFolder(t, first, c.link)
  linked := filepath.Join(c.link, "index.js")
  // A resolution also looks below a file, where nothing can be.
  below := filepath.Join(c.module, "package.json")
  c.outside = supplied(filepath.Join(root, "loader"), func(*exec.Cmd) ([]byte, error) {
    c.runs++
    if c.failure != nil {
      return nil, c.failure
    }
    folder, content := configevaluations.DirectoryDigest, digestOf("linked")
    seen := configevaluations.Evaluation{
      Value:     c.runs,
      Complete:  true,
      Inputs:    []string{c.absent, c.config, c.link, linked, c.module, below},
      Hashes:    map[string]*string{c.absent: nil, below: nil, c.link: &folder, linked: &content},
      Realpaths: map[string]*string{c.absent: nil, below: nil, c.link: &first, linked: &physical},
    }
    for _, file := range []string{c.config, c.module} {
      seen.Hashes[file], seen.Realpaths[file] = nil, nil
      if body, err := os.ReadFile(file); err == nil {
        digest := digestOf(string(body))
        seen.Hashes[file], seen.Realpaths[file] = &digest, &file
      }
    }
    if c.alter != nil {
      c.alter(&seen)
    }
    return json.Marshal(map[string]any{
      "value": seen.Value, "complete": seen.Complete, "inputs": seen.Inputs, "hashes": seen.Hashes, "realpaths": seen.Realpaths,
    })
  })
  return c
}

func digestOf(text string) string {
  return fmt.Sprintf("%x", sha256.Sum256([]byte(text)))
}

// expect loads the config and compares the run that its value comes from and the
// number of processes.
func (c *counted) expect(t *testing.T, label, root string, want, runs int) configevaluations.Evaluation {
  t.Helper()
  got, err := c.loader.load(c.outside, c.config, root)
  if err != nil || got.Value != float64(want) || c.runs != runs {
    t.Errorf("%s: value %v after %d processes and %v, want %d after %d", label, got.Value, c.runs, err, want, runs)
  }
  return got
}

// TestAValueStandsWhileItsInputsDo verifies when a load starts a process.
//
// A resident host loads a config again for each of its Programs, and an
// evaluation is a whole process. Its value has to stand until something changes
// that it was made from, and a value without a proof may not stand at all.
//
//  1. Load each executable format twice, and require one process and the same
//     evaluation.
//  2. Change one input or one part of the request, and require one process more.
//  3. Load without a complete proof or with a failure, and require a process for
//     every load.
//  4. Load two configs of one project by turns.
//
// @evidence contracts/testing.md#behavioral-verification The production load runs with a counted process whose value names its run, so an old value and a needless process are both visible.
// @evidence contracts/testing.md#independent-expectations Run counts are literals, and the digests are computed from the bytes that were written.
// @evidence contracts/testing.md#distinguishing-cases Content, disappearance, appearance, replacement by a folder and a moved link change one kind of input each. Another root, working directory, environment, runtime and process change the request alone, and another temporary folder changes nothing.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over ordinary files. The process is a supplied function.
func TestAValueStandsWhileItsInputsDo(t *testing.T) {
  shedTools(t)
  for _, extension := range []string{".js", ".cjs", ".mjs", ".ts", ".cts", ".mts"} {
    c := newCounted(t, extension)
    first := c.expect(t, extension, c.root, 1, 1)
    second := c.expect(t, extension+" again", c.root, 1, 1)
    if len(first.Inputs) != 6 || !reflect.DeepEqual(first, second) {
      t.Errorf("%s: the kept evaluation is %+v, the first was %+v", extension, second, first)
    }
  }

  must := func(t *testing.T, errs ...error) {
    t.Helper()
    if err := errors.Join(errs...); err != nil {
      t.Fatal(err)
    }
  }
  elsewhere := t.TempDir()
  for _, row := range []struct {
    name   string
    change func(t *testing.T, c *counted)
  }{
    {"an edited config", func(t *testing.T, c *counted) { writeFile(t, c.config, "edited") }},
    {"an edited module", func(t *testing.T, c *counted) { writeFile(t, c.module, "edited") }},
    {"a module that disappeared", func(t *testing.T, c *counted) { must(t, os.Remove(c.module)) }},
    {"a module that became a folder", func(t *testing.T, c *counted) {
      must(t, os.Remove(c.module), os.Mkdir(c.module, 0o755))
    }},
    {"an edited module of a linked package", func(t *testing.T, c *counted) {
      writeFile(t, filepath.Join(c.root, "first", "index.js"), "edited")
    }},
    {"a file that appeared", func(t *testing.T, c *counted) { writeFile(t, c.absent, "") }},
    {"a link without a target that appeared", func(t *testing.T, c *counted) {
      gone := filepath.Join(c.root, "gone")
      must(t, os.Mkdir(gone, 0o755))
      linkFolder(t, gone, c.absent)
      must(t, os.Remove(gone))
    }},
    {"a moved link", func(t *testing.T, c *counted) {
      must(t, os.Remove(c.link))
      // Equal content leaves only the physical path to tell them apart.
      writeFile(t, filepath.Join(c.root, "second", "index.js"), "linked")
      linkFolder(t, filepath.Join(c.root, "second"), c.link)
    }},
    {"another root", func(_ *testing.T, c *counted) { c.root = elsewhere }},
    {"another working directory", func(t *testing.T, c *counted) { t.Chdir(c.root) }},
    {"another environment", func(t *testing.T, _ *counted) { t.Setenv("SAMPLE_MODE", "changed") }},
    {"another runtime", func(t *testing.T, _ *counted) { t.Setenv("TTSC_NODE_BINARY", "another-node") }},
    // A new process, of this version or of another, begins with nothing.
    {"another process", func(_ *testing.T, c *counted) { c.loader = &Loader{Plugin: "sample"} }},
  } {
    t.Run(row.name, func(t *testing.T) {
      c := newCounted(t, ".cjs")
      c.expect(t, "before", c.root, 1, 1)
      row.change(t, c)
      c.expect(t, "after", c.root, 2, 2)
    })
  }

  for _, row := range []struct {
    name  string
    alter func(*counted, *configevaluations.Evaluation)
  }{
    {"an incomplete observation", func(_ *counted, seen *configevaluations.Evaluation) { seen.Complete = false }},
    {"an input without a digest", func(c *counted, seen *configevaluations.Evaluation) { delete(seen.Hashes, c.module) }},
    {"an input without a physical path", func(c *counted, seen *configevaluations.Evaluation) { delete(seen.Realpaths, c.module) }},
    {"an absent file without a proof", func(c *counted, seen *configevaluations.Evaluation) { delete(seen.Realpaths, c.absent) }},
    {"a file that could not be read", func(c *counted, seen *configevaluations.Evaluation) { seen.Hashes[c.module] = nil }},
    {"no input at all", func(_ *counted, seen *configevaluations.Evaluation) { seen.Inputs = []string{} }},
  } {
    c := newCounted(t, ".cjs")
    c.alter = func(seen *configevaluations.Evaluation) { row.alter(c, seen) }
    c.expect(t, row.name, c.root, 1, 1)
    c.expect(t, row.name+" again", c.root, 2, 2)
  }

  // A transform host names a new temporary folder for each request.
  request := newCounted(t, ".cjs")
  request.expect(t, "one request", request.root, 1, 1)
  for _, name := range []string{"TEMP", "TMP", "TMPDIR"} {
    t.Setenv(name, elsewhere)
  }
  request.expect(t, "the next request", request.root, 1, 1)

  // Two entries of a project can name two configs.
  c := newCounted(t, ".cjs")
  one, other := c.config, filepath.Join(c.root, "other.cjs")
  writeFile(t, other, "other")
  c.expect(t, "one config", c.root, 1, 1)
  c.config = other
  c.expect(t, "another config", c.root, 2, 2)
  c.expect(t, "another config again", c.root, 2, 2)
  c.config = one
  c.expect(t, "one config again", c.root, 1, 2)

  // A failure is not kept, and neither is the value before it.
  c = newCounted(t, ".cjs")
  c.expect(t, "before a failure", c.root, 1, 1)
  writeFile(t, c.config, "broken")
  c.failure = errors.New("exit status 1")
  for runs := 2; runs <= 3; runs++ {
    if _, err := c.loader.load(c.outside, c.config, c.root); err == nil || c.runs != runs {
      t.Errorf("a failing config: %d processes and %v, want %d and an error", c.runs, err, runs)
    }
  }
  c.failure = nil
  writeFile(t, c.config, "config")
  c.expect(t, "after a failure", c.root, 4, 4)
}
