package evidence

import (
  "fmt"
  "os"
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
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
//  1. Check a Program of many files in one directory, supplying each physical path.
//  2. Count EvalSymlinks.
//  3. Require fewer resolutions than files.
//  4. Move one physical path, and require another fingerprint of the Program.
//
// @evidence contracts/testing.md#behavioral-verification graphRule.Check runs over temporary sources and a reader that counts native symlink resolution.
// @evidence contracts/testing.md#independent-expectations The file count is the fixture's; the resolution count is the reader's.
// @evidence contracts/testing.md#distinguishing-cases One directory of many files makes a per-file walk larger than a per-directory walk. Equal sources with one other physical path differ from the same Program asked twice.
// @evidence contracts/testing.md#execution-ownership In-process rule over t.TempDir.
func TestGraphResolvesProgramFilesFromTheHost(t *testing.T) {
  root := linkedPopulationWorkspace(t)
  const count = 12
  sources := make([]*shimast.SourceFile, 0, count)
  names := map[string]string{}
  for i := range count {
    relative := fmt.Sprintf("src/file%d.ts", i)
    path := filepath.Join(root, filepath.FromSlash(relative))
    if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(path, []byte("export const value = 1;\n"), 0o644); err != nil {
      t.Fatal(err)
    }
    name := shimtspath.RootedFilePathFromAbsolute(path)
    file := shimparser.ParseSourceFile(shimast.SourceFileParseOptions{FileName: name}, "export const value = 1;\n", shimcore.ScriptKindTS)
    sources = append(sources, file)
    names[string(file.FileName())] = path
  }
  counter := &countingSymlinks{ProjectInputReader: rule.NewProjectInputTrace(nil)}
  reporter := &capturedProjectReporter{}
  context := rule.NewProjectContext(rule.ProjectIdentity{PhysicalProjectRoot: root}, sources, nil, rule.SeverityError, []byte(`{"claims":[{"type":"typescript","files":["src/**/*.ts"],"symbol":"const"}]}`), reporter)
  context.Inputs = counter
  context.PhysicalSource = func(name string) (string, bool) {
    path, ok := names[name]
    return path, ok
  }
  graphRule{}.Check(context)
  if counter.evals >= count {
    t.Fatalf("resolved %d paths for %d files", counter.evals, count)
  }

  fingerprint := programModulesFingerprint(sources, context.PhysicalSource)
  if programModulesFingerprint(sources, context.PhysicalSource) != fingerprint {
    t.Fatal("one Program has two fingerprints")
  }
  moved := func(name string) (string, bool) {
    if name == string(sources[0].FileName()) {
      return filepath.Join(root, "elsewhere.ts"), true
    }
    return context.PhysicalSource(name)
  }
  if programModulesFingerprint(sources, moved) == fingerprint {
    t.Fatal("a source that became a link to another file left the fingerprint alone")
  }
}
