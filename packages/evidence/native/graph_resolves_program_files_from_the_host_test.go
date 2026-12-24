package evidence

import (
  "fmt"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// countingSymlinks counts EvalSymlinks and forwards every other read.
type countingSymlinks struct {
  rule.ProjectInputReader
  evals int
}

func (c *countingSymlinks) EvalSymlinks(name string) (string, error) {
  c.evals++
  return c.ProjectInputReader.EvalSymlinks(name)
}

// TestGraphResolvesProgramFilesFromTheHost verifies a Check that is given
// physical paths does not resolve each Program file from disk (#2180).
//
// Module identity asked EvalSymlinks for every file on every evaluation, even
// after the host had already resolved those files.
//
//  1. Check a Program of one file, supplying its physical path, and one of
//     twelve files in the same directory.
//  2. Require the obligation of the claim, and no more resolutions for twelve
//     files than for one.
//  3. Move one physical path, and require another fingerprint of the Program.
//
// @evidence contracts/testing.md#behavioral-verification graphRule.Check runs over sources in memory and a reader that counts symlink resolution.
// @evidence contracts/testing.md#independent-expectations One directory holds the files of both Programs, so its cost is the same. The reported obligation shows that the rule ran.
// @evidence contracts/testing.md#distinguishing-cases A walk per file costs eleven more resolutions for the larger Program. Equal sources with one other physical path differ from the same Program asked twice.
// @evidence contracts/testing.md#execution-ownership In-process rule over memory.
func TestGraphResolvesProgramFilesFromTheHost(t *testing.T) {
  resolve := func(count int) (memoryProject, int) {
    files := map[string]string{"docs/spec.md": "## Alpha\n"}
    for i := range count {
      files[fmt.Sprintf("src/file%d.ts", i)] = "export const value = 1;\n"
    }
    project := newMemoryProject("", files)
    counter := &countingSymlinks{ProjectInputReader: project.inputs}
    project.reader = counter
    reporter := project.check(`{"claims":[{"type":"typescript","files":["src/**/*.ts"],"symbol":"property","reference":{"type":"markdown","files":["docs/*.md"],"symbol":"h2"}}]}`, rule.SeverityError)
    assertReported(t, reporter.messages, "Missing acknowledgement for 'docs/spec.md#alpha'")
    return project, counter.evals
  }
  _, one := resolve(1)
  project, many := resolve(12)
  if many > one {
    t.Fatalf("resolved %d paths for 12 files and %d for one", many, one)
  }

  sources := project.sources
  physical := func(name string) (string, bool) { return name, true }
  fingerprint := programModulesFingerprint(sources, physical)
  if programModulesFingerprint(sources, physical) != fingerprint {
    t.Fatal("one Program has two fingerprints")
  }
  moved := func(name string) (string, bool) {
    if name == string(sources[0].FileName()) {
      return filepath.Join(project.root, "elsewhere.ts"), true
    }
    return physical(name)
  }
  if programModulesFingerprint(sources, moved) == fingerprint {
    t.Fatal("a source that became a link to another file left the fingerprint alone")
  }
}
