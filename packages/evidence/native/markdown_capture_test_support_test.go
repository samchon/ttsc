package evidence

import (
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "io/fs"
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// markdownCaptureReader observes the reads of a project in memory. Explicit
// read failures and post-consumption hooks model the transitions a case owns.
// Witnesses record returned bytes, never a later read.
//
// A Check walks through ReadDir, so listings counts its discovery. A loader
// called without one walks the reader itself, which walks counts.
type markdownCaptureReader struct {
  memoryInputs
  root     string
  reads    map[string]int
  hashes   map[string]string
  failures map[string]error
  // listFailures refuse one listing each.
  listFailures  map[string]error
  entryFailures map[string]error
  stats         map[string]int
  listings      map[string]int
  afterRead     func(string)
  afterWalk     func()
  walks         []string
  unavailable   bool
}

// newMarkdownCapture places files in a project of their own and returns its root
// with the reader that observes it.
func newMarkdownCapture(files map[string]string) (string, *markdownCaptureReader) {
  project := newMemoryProject("", files)
  return project.root, &markdownCaptureReader{
    memoryInputs: project.inputs, root: project.root,
    reads: map[string]int{}, hashes: map[string]string{}, stats: map[string]int{}, listings: map[string]int{},
  }
}

// edit replaces one file of the project.
func (reader *markdownCaptureReader) edit(relative, content string) {
  reader.write(filepath.Join(reader.root, filepath.FromSlash(relative)), content)
}

func (reader *markdownCaptureReader) ReadFile(name string) ([]byte, error) {
  reader.reads[name]++
  if err := reader.failures[name]; err != nil {
    reader.Unavailable()
    if reader.afterRead != nil {
      reader.afterRead(name)
    }
    return nil, err
  }
  content, err := reader.memoryInputs.ReadFile(name)
  if err == nil {
    digest := sha256.Sum256(content)
    reader.hashes[name] = hex.EncodeToString(digest[:])
  }
  if reader.afterRead != nil {
    reader.afterRead(name)
  }
  return content, err
}

func (reader *markdownCaptureReader) Stat(name string) (os.FileInfo, error) {
  reader.stats[name]++
  return reader.memoryInputs.Stat(name)
}

func (reader *markdownCaptureReader) ReadDir(name string) ([]os.DirEntry, error) {
  reader.listings[name]++
  if err := reader.listFailures[name]; err != nil {
    delete(reader.listFailures, name)
    reader.Unavailable()
    return nil, err
  }
  return reader.memoryInputs.ReadDir(name)
}

func (reader *markdownCaptureReader) Unavailable() { reader.unavailable = true }

func (reader *markdownCaptureReader) WalkDir(name string, visit fs.WalkDirFunc) error {
  reader.walks = append(reader.walks, name)
  result := reader.memoryInputs.WalkDir(name, func(current string, entry fs.DirEntry, err error) error {
    if failure := reader.entryFailures[current]; failure != nil {
      err = failure
      reader.Unavailable()
    }
    return visit(current, entry, err)
  })
  if reader.afterWalk != nil {
    reader.afterWalk()
  }
  return result
}

func writeMarkdownCaptureFiles(t *testing.T, root string, files map[string]string) {
  t.Helper()
  for relative, content := range files {
    name := filepath.Join(root, filepath.FromSlash(relative))
    if err := os.MkdirAll(filepath.Dir(name), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(name, []byte(content), 0o644); err != nil {
      t.Fatal(err)
    }
  }
}

func runMarkdownCaptureGraph(t *testing.T, root, options string, reader *markdownCaptureReader) *capturedProjectReporter {
  t.Helper()
  reporter := &capturedProjectReporter{}
  context := rule.NewProjectContext(rule.ProjectIdentity{PhysicalProjectRoot: root}, nil, nil, rule.SeverityError, json.RawMessage(options), reporter)
  context.Inputs = reader
  graphRule{}.Check(context)
  return reporter
}

func markdownCaptureHints(root, options string, reporter *capturedProjectReporter) []rule.Hint {
  if reporter.failed {
    return nil
  }
  return graphRule{}.Hints(&rule.HintContext{Identity: rule.ProjectIdentity{PhysicalProjectRoot: root}, State: reporter.state, Severity: rule.SeverityError, Options: json.RawMessage(options)})
}
