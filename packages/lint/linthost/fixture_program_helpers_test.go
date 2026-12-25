package linthost

import (
  "io"
  "path"
  "path/filepath"
  "strings"
  "sync"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/bundled"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// fixtureLibraries holds the default libraries every Program of the package's
// tests reads, commands included, by the options they are parsed under. The
// compiler carries their text, so a parsed one never becomes stale.
var fixtureLibraries sync.Map

func shareFixtureLibraries(host shimcompiler.CompilerHost) shimcompiler.CompilerHost {
  return fixtureLibraryHost{host}
}

// fixtureProcess runs the commands and loads the Programs of every test that
// asked for no process of its own. It holds no state of a test.
var fixtureProcess = &lintProcess{wrapHost: shareFixtureLibraries}

// testProcesses holds the processes that running tests asked for, by the name
// of their test.
var testProcesses sync.Map

// useProcess makes the shared helpers run the commands and loads of this test
// and its subtests in process.
func useProcess(t *testing.T, process *lintProcess) {
  t.Helper()
  testProcesses.Store(t.Name(), process)
  t.Cleanup(func() { testProcesses.Delete(t.Name()) })
}

// processOf returns the process of the test, which is its own, its parent's or
// fixtureProcess.
func processOf(t *testing.T) *lintProcess {
  for name := t.Name(); ; {
    if process, own := testProcesses.Load(name); own {
      return process.(*lintProcess)
    }
    parent := strings.LastIndexByte(name, '/')
    if parent < 0 {
      return fixtureProcess
    }
    name = name[:parent]
  }
}

// watchLSPCommands counts the copies and parses of the LSP commands of this
// test.
func watchLSPCommands(t *testing.T) *lspCommandWork {
  t.Helper()
  work := &lspCommandWork{}
  useProcess(t, &lintProcess{wrapHost: shareFixtureLibraries, commandWork: work})
  return work
}

// checkFixture is RunCheckWithIO in fixtureProcess.
func checkFixture(args []string, stdout, stderr io.Writer) int {
  return fixtureProcess.checkProject(args, stdout, stderr, nil, nil)
}

// parseFixtureFlags is parseSubcommandFlagsWithIO for fixtureProcess.
func parseFixtureFlags(name string, args []string, stdout, stderr io.Writer) (*subcommandOpts, error) {
  opts, err := parseSubcommandFlagsWithIO(name, args, stdout, stderr)
  if err != nil {
    return nil, err
  }
  opts.process = fixtureProcess
  return opts, nil
}

type fixtureLibraryHost struct{ shimcompiler.CompilerHost }

func (h fixtureLibraryHost) GetSourceFile(options shimast.SourceFileParseOptions) *shimast.SourceFile {
  if !bundled.IsBundled(string(options.FileName)) {
    return h.CompilerHost.GetSourceFile(options)
  }
  parse, _ := fixtureLibraries.LoadOrStore(options, sync.OnceValue(func() *shimast.SourceFile {
    return h.CompilerHost.GetSourceFile(options)
  }))
  return parse.(func() *shimast.SourceFile)()
}

// loadFixtureProgram loads the tsconfig.json of root as loadProgram does, with
// one checker in the Program's pool. The Program belongs to its test, which
// therefore runs beside others.
//
// The compiler makes four otherwise, and each merges every global of the default
// libraries before it reads the few lines of a fixture. A case about the pool
// calls loadProgram with fixtureProcess instead.
func loadFixtureProgram(t *testing.T, root string, options loadProgramOptions) (*program, []*shimast.Diagnostic, error) {
  t.Helper()
  runBesideOthers(t)
  if options.checkers == 0 {
    options.checkers = 1
  }
  if options.process == nil {
    options.process = processOf(t)
  }
  return loadProgram(root, "tsconfig.json", options)
}

// memoryProjectRoot is the directory of a project that exists in memory only.
// It is absolute on each system, and nothing is ever created there.
func memoryProjectRoot(t *testing.T) string {
  t.Helper()
  root, err := filepath.Abs("/ttsc-memory-project")
  if err != nil {
    t.Fatal(err)
  }
  return root
}

// loadMemoryProgram is loadFixtureProgram for a project given as texts by their
// slash-separated path from root. The config lists its files, because the
// overlay answers no directory listing.
func loadMemoryProgram(t *testing.T, root string, files map[string]string, options loadProgramOptions) (*program, []*shimast.Diagnostic, error) {
  t.Helper()
  overlay := memoryProjectFS{driver.NewOverlayFS(osvfs.FS()), map[string]struct{}{}}
  for name, text := range files {
    file := path.Join(filepath.ToSlash(root), name)
    overlay.Set(file, text)
    for directory := path.Dir(file); len(directory) >= len(root); directory = path.Dir(directory) {
      overlay.directories[strings.ToLower(directory)] = struct{}{}
    }
  }
  options.fs = overlay
  return loadFixtureProgram(t, root, options)
}

// memoryProjectFS adds the directories of the overlaid files, which module
// resolution asks for before it looks for a file.
type memoryProjectFS struct {
  *driver.OverlayFS
  directories map[string]struct{}
}

func (f memoryProjectFS) DirectoryExists(directory shimtspath.RootedDirectoryPath) bool {
  name := strings.ToLower(strings.TrimSuffix(string(directory), "/"))
  if _, ok := f.directories[name]; ok {
    return true
  }
  return f.OverlayFS.DirectoryExists(directory)
}
