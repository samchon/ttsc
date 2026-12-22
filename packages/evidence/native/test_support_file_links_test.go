package evidence

import (
  "encoding/json"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/samchon/ttsc/packages/lint/rule"
)

// fileLinkFixture keeps Program membership explicit. Automatically including
// every .ts file would let the Program hide failures in the file resolver.
type fileLinkFixture struct {
  t       *testing.T
  root    string
  options json.RawMessage
  sources []*shimast.SourceFile
  // inputs holds the files. nil places them in a folder on the disk.
  inputs memoryInputs
}

// newFileLinkFixture holds its files in memory, which has no links.
func newFileLinkFixture(t *testing.T, files map[string]string, options string) *fileLinkFixture {
  t.Helper()
  project := newMemoryProject("", nil)
  return (&fileLinkFixture{t: t, root: project.root, options: json.RawMessage(options), inputs: project.inputs}).filled(files)
}

// newLinkableFileFixture writes its files to a temporary folder, for a case
// that links or removes them.
func newLinkableFileFixture(t *testing.T, files map[string]string, options string) *fileLinkFixture {
  t.Helper()
  return (&fileLinkFixture{t: t, root: t.TempDir(), options: json.RawMessage(options)}).filled(files)
}

func (fixture *fileLinkFixture) filled(files map[string]string) *fileLinkFixture {
  fixture.t.Helper()
  for relative, content := range files {
    fixture.write(relative, content)
  }
  return fixture
}

func (fixture *fileLinkFixture) write(relative string, content string) {
  fixture.t.Helper()
  file := filepath.Join(fixture.root, relative)
  if fixture.inputs != nil {
    fixture.inputs.write(file, content)
    return
  }
  if err := os.MkdirAll(filepath.Dir(file), 0755); err != nil {
    fixture.t.Fatal(err)
  }
  if err := os.WriteFile(file, []byte(content), 0644); err != nil {
    fixture.t.Fatal(err)
  }
}

// update writes files and makes the TypeScript ones among them the Program.
func (fixture *fileLinkFixture) update(files map[string]string) {
  fixture.t.Helper()
  fixture.sources = nil
  for _, relative := range slices.Sorted(maps.Keys(files)) {
    fixture.write(relative, files[relative])
    if isTypeScriptTestPath(relative) {
      fixture.sources = append(fixture.sources, fixture.source(relative, files[relative]))
    }
  }
}

func (fixture *fileLinkFixture) source(relative string, content string) *shimast.SourceFile {
  kind := shimcore.ScriptKindTS
  if strings.HasSuffix(relative, ".tsx") {
    kind = shimcore.ScriptKindTSX
  }
  return shimparser.ParseSourceFile(shimast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute(filepath.Join(fixture.root, relative))}, content, kind)
}

func (fixture *fileLinkFixture) check() []string {
  fixture.t.Helper()
  if fixture.inputs != nil {
    project := memoryProject{root: fixture.root, inputs: fixture.inputs, sources: fixture.sources}
    return project.check(string(fixture.options), rule.SeverityError).messages
  }
  reporter := &capturedProjectReporter{}
  graphRule{}.Check(rule.NewProjectContext(rule.ProjectIdentity{PhysicalProjectRoot: fixture.root}, fixture.sources, nil, rule.SeverityError, fixture.options, reporter))
  return reporter.messages
}
