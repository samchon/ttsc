package evidence

import (
  "encoding/json"
  "errors"
  "io/fs"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "strconv"
  "strings"
  "sync/atomic"
  "testing"
  "time"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// memoryInputs is a file tree without a disk. The rule makes every read through
// the reader its host supplies, so a case about the graph needs no real file:
// creating and removing one cost most of this package's time on Windows
// (samchon/ttsc#2288). It holds no links; a case about those owns a real folder.
type memoryInputs map[string]*memoryEntry

// memoryEntry is a file, or a directory when it has children.
type memoryEntry struct {
  name     string
  content  string
  children map[string]*memoryEntry
}

func (entry *memoryEntry) Name() string       { return entry.name }
func (entry *memoryEntry) Size() int64        { return int64(len(entry.content)) }
func (entry *memoryEntry) IsDir() bool        { return entry.children != nil }
func (entry *memoryEntry) ModTime() time.Time { return time.Time{} }
func (entry *memoryEntry) Sys() any           { return nil }
func (entry *memoryEntry) Mode() fs.FileMode {
  if entry.IsDir() {
    return fs.ModeDir | 0o755
  }
  return 0o644
}

// directory returns the directory name, made with its ancestors when missing.
func (inputs memoryInputs) directory(name string) *memoryEntry {
  if known := inputs[name]; known != nil {
    return known
  }
  made := &memoryEntry{name: filepath.Base(name), children: map[string]*memoryEntry{}}
  inputs[name] = made
  if parent := filepath.Dir(name); parent != name {
    inputs.directory(parent).children[made.name] = made
  }
  return made
}

func (inputs memoryInputs) write(name string, content string) {
  made := &memoryEntry{name: filepath.Base(name), content: content}
  inputs[name] = made
  inputs.directory(filepath.Dir(name)).children[made.name] = made
}

func (inputs memoryInputs) remove(name string) {
  delete(inputs, name)
  delete(inputs.directory(filepath.Dir(name)).children, filepath.Base(name))
}

func (inputs memoryInputs) find(operation string, name string) (*memoryEntry, error) {
  if entry := inputs[filepath.Clean(name)]; entry != nil {
    return entry, nil
  }
  return nil, &fs.PathError{Op: operation, Path: name, Err: fs.ErrNotExist}
}

func (inputs memoryInputs) ReadFile(name string) ([]byte, error) {
  entry, err := inputs.find("open", name)
  if err != nil {
    return nil, err
  }
  if entry.IsDir() {
    return nil, &fs.PathError{Op: "read", Path: name, Err: errors.New("is a directory")}
  }
  return []byte(entry.content), nil
}

func (inputs memoryInputs) Stat(name string) (os.FileInfo, error) {
  entry, err := inputs.find("stat", name)
  if err != nil {
    return nil, err
  }
  return entry, nil
}

func (inputs memoryInputs) Lstat(name string) (os.FileInfo, error) { return inputs.Stat(name) }

func (inputs memoryInputs) ReadDir(name string) ([]os.DirEntry, error) {
  entry, err := inputs.find("open", name)
  if err != nil {
    return nil, err
  }
  if !entry.IsDir() {
    return nil, &fs.PathError{Op: "readdir", Path: name, Err: errors.New("not a directory")}
  }
  listed := make([]os.DirEntry, 0, len(entry.children))
  for _, child := range slices.Sorted(maps.Keys(entry.children)) {
    listed = append(listed, fs.FileInfoToDirEntry(entry.children[child]))
  }
  return listed, nil
}

func (inputs memoryInputs) Readlink(name string) (string, error) {
  if _, err := inputs.find("readlink", name); err != nil {
    return "", err
  }
  return "", &fs.PathError{Op: "readlink", Path: name, Err: fs.ErrInvalid}
}

func (inputs memoryInputs) EvalSymlinks(name string) (string, error) {
  if _, err := inputs.find("lstat", name); err != nil {
    return "", err
  }
  return filepath.Clean(name), nil
}

func (inputs memoryInputs) WalkDir(name string, visit fs.WalkDirFunc) error {
  return rule.WalkProjectInputs(inputs, name, visit)
}

func (inputs memoryInputs) Unavailable() {}

// memoryProject is one ttsc project over a memoryInputs tree, with what a host
// gives its rules: the parsed Program, its physical paths and the input reader.
type memoryProject struct {
  root    string
  inputs  memoryInputs
  sources []*shimast.SourceFile
  // reader answers instead of inputs when a case observes the questions.
  reader rule.ProjectInputReader
  // memory is what the rule remembers between the Checks of this project.
  memory evidenceMemory
}

var memoryProjects atomic.Int64

// newMemoryProject places files in a workspace of their own and parses the
// TypeScript files of its folder project, which is the workspace itself when
// project is empty. Two workspaces never share a name, so no cache confuses
// them.
func newMemoryProject(project string, files map[string]string) memoryProject {
  workspace := filepath.Join(
    filepath.VolumeName(os.TempDir())+string(filepath.Separator),
    "evidence-memory",
    strconv.FormatInt(memoryProjects.Add(1), 10),
  )
  made := memoryProject{root: filepath.Join(workspace, project), inputs: memoryInputs{}, memory: newEvidenceMemory()}
  made.inputs.directory(made.root)
  for _, relative := range slices.Sorted(maps.Keys(files)) {
    absolute := filepath.Join(workspace, filepath.FromSlash(relative))
    made.inputs.write(absolute, files[relative])
    if !isTypeScriptTestPath(relative) || project != "" && !strings.HasPrefix(relative, project+"/") {
      continue
    }
    kind := shimcore.ScriptKindTS
    if strings.HasSuffix(strings.ToLower(relative), ".tsx") {
      kind = shimcore.ScriptKindTSX
    }
    made.sources = append(made.sources, shimparser.ParseSourceFile(
      shimast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute(absolute)},
      files[relative],
      kind,
    ))
  }
  return made
}

func (project memoryProject) identity() rule.ProjectIdentity {
  return rule.ProjectIdentity{PhysicalProjectRoot: project.root}
}

func (project memoryProject) inputReader() evidenceInputReader {
  return evidenceInputReader{host: project.inputs}
}

// config decodes a graph configuration whose populations read the project and
// answer from its memory.
func (project memoryProject) config(t *testing.T, raw string) graphConfig {
  t.Helper()
  config := decodeInventoryConfig(t, project.root, raw)
  config.inputs, config.memory = project.inputReader(), project.memory
  resolveGraphBases(project.root, &config)
  return config
}

// check runs the graph rule over the project and returns what it reported.
func (project memoryProject) check(config string, severity rule.Severity) *capturedProjectReporter {
  return project.checkWith(graphRule{memory: project.memory}, config, severity)
}

// checkWith is check for a rule whose bridge the case supplies.
func (project memoryProject) checkWith(graph graphRule, config string, severity rule.Severity) *capturedProjectReporter {
  reporter := &capturedProjectReporter{}
  context := rule.NewProjectContext(
    project.identity(),
    project.sources,
    nil,
    severity,
    json.RawMessage(config),
    reporter,
  )
  context.Inputs = project.inputs
  if project.reader != nil {
    context.Inputs = project.reader
  }
  context.PhysicalSource = func(name string) (string, bool) {
    return name, slices.ContainsFunc(project.sources, func(source *shimast.SourceFile) bool {
      return string(source.FileName()) == name
    })
  }
  graph.Check(context)
  return reporter
}
