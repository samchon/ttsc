package driver

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "runtime"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestHostInputReplayAcceptsOnlyTheRecordedState verifies a resident Program is
// kept only while every plugin input still has the content, the physical path
// and the presence it was recorded with.
//
// A replay that accepts an unproven or changed input serves output a new load
// would not produce, so everything but the exact recorded state must load.
//
//  1. Accept a file with its recorded digest and physical path, a directory
//     recorded as one, and a missing file recorded as missing.
//  2. Refuse each state that differs from its record in one fact.
//  3. Record one answer of each kind for a Program, and keep it until one of
//     them, a plugin's input, a variable or its own proof changes.
//
// @evidence contracts/testing.md#behavioral-verification Asks the replay about real files and asserts keep or load for each recorded state.
// @evidence contracts/testing.md#independent-expectations The digest is hashed from the authored text and the physical path comes from the native resolver.
// @evidence contracts/testing.md#distinguishing-cases Unrecorded, changed, appeared, disappeared, unreadable and physically moved inputs each differ from an accepted record in one fact. A directory link, a junction on Windows, stands before a file and at the end of a path.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one temporary directory; it starts no process.
func TestHostInputReplayAcceptsOnlyTheRecordedState(t *testing.T) {
  root := t.TempDir()
  file, missing := filepath.Join(root, "input.txt"), filepath.Join(root, "missing.txt")
  if err := os.WriteFile(file, []byte("input"), 0o600); err != nil {
    t.Fatal(err)
  }
  physical, err := filepath.EvalSymlinks(file)
  if err != nil {
    t.Fatal(err)
  }
  digest := func(text string) *string {
    sum := sha256.Sum256([]byte(text))
    value := hex.EncodeToString(sum[:])
    return &value
  }
  physicalRoot, directory := filepath.Dir(physical), configevaluations.DirectoryDigest
  elsewhere := filepath.Join(physicalRoot, "other.txt")
  link := filepath.Join(t.TempDir(), "link")
  linkFolder := os.Symlink
  if runtime.GOOS == "windows" {
    linkFolder = func(target, link string) error { return windowsjunction.Create(link, target) }
  }
  if err := linkFolder(root, link); err != nil {
    t.Fatal(err)
  }
  linked := filepath.Join(link, "input.txt")
  type record = map[string]*string
  for _, input := range []struct {
    name      string
    file      string
    hashes    record
    realpaths record
    want      bool
  }{
    {"unchanged", file, record{file: digest("input")}, record{file: &physical}, true},
    {"still missing", missing, record{missing: nil}, record{missing: nil}, true},
    {"no recorded content", file, record{}, record{file: &physical}, false},
    {"no recorded content of a missing file", missing, record{}, record{}, false},
    {"changed", file, record{file: digest("before")}, record{file: &physical}, false},
    {"appeared", file, record{file: nil}, record{file: nil}, false},
    {"disappeared", missing, record{missing: digest("input")}, record{missing: &elsewhere}, false},
    {"unreadable, recorded as missing", root, record{root: nil}, record{root: nil}, false},
    {"still a directory", root, record{root: &directory}, record{root: &physicalRoot}, true},
    {"unchanged below a link", linked, record{linked: digest("input")}, record{linked: &physical}, true},
    {"below a link that led elsewhere", linked, record{linked: digest("input")}, record{linked: &elsewhere}, false},
    {"still a link to a directory", link, record{link: &directory}, record{link: &physicalRoot}, true},
    {"a directory moved", root, record{root: &directory}, record{root: &elsewhere}, false},
    {"a directory became a file", file, record{file: &directory}, record{file: &physical}, false},
    {"a file became a directory", root, record{root: digest("input")}, record{root: &physicalRoot}, false},
    {"a directory disappeared", missing, record{missing: &directory}, record{missing: &elsewhere}, false},
    {"no recorded physical path", file, record{file: digest("input")}, record{}, false},
    {"recorded without a physical path", file, record{file: digest("input")}, record{file: nil}, false},
    {"physically moved", file, record{file: digest("input")}, record{file: &elsewhere}, false},
  } {
    if got := hostInputIsCurrent(input.file, input.hashes, input.realpaths); got != input.want {
      t.Errorf("%s: current=%v, want %v", input.name, got, input.want)
    }
  }
  if (*Program)(nil).InputsAreCurrent(DefaultFS()) || (&Program{}).InputsAreCurrent(DefaultFS()) {
    t.Error("a Program without observations was kept")
  }

  const variable, unset = "TTSC_HOST_INPUT_REPLAY", "TTSC_HOST_INPUT_REPLAY_UNSET"
  base := shimtspath.NormalizePath(root)
  asked := func(name string) shimtspath.RootedFilePath { return shimtspath.RootedFilePath(base + "/" + name) }
  folder := shimtspath.RootedDirectoryPath(base + "/lib")
  for _, step := range []struct {
    name   string
    change func(*Program, linkedDisk)
    want   bool
  }{
    {"nothing changed", func(*Program, linkedDisk) {}, true},
    {"another file changed", func(_ *Program, disk linkedDisk) { disk.files[base+"/b.ts"] = "new" }, true},
    {"a content mapper parsed it", func(program *Program, _ linkedDisk) { program.mapped = true }, false},
    {"a mapper declared an input", func(program *Program, _ linkedDisk) { program.mapperDependencies = []string{"schema"} }, false},
    {"a hook could not observe its inputs", func(program *Program, _ linkedDisk) {
      program.plugins.contextAt(1, PluginEntry{}).ReportObservationIncomplete()
    }, false},
    {"a text changed", func(_ *Program, disk linkedDisk) { disk.files[base+"/a.ts"] = "new" }, false},
    {"a file appeared", func(_ *Program, disk linkedDisk) { disk.files[base+"/none.ts"] = "" }, false},
    {"a folder disappeared", func(_ *Program, disk linkedDisk) { disk.remove(base + "/lib/x.ts") }, false},
    {"a listed folder grew", func(_ *Program, disk linkedDisk) { disk.files[base+"/lib/y.ts"] = "" }, false},
    {"a link leads elsewhere", func(_ *Program, disk linkedDisk) { disk.links[base+"/link.ts"] = base + "/b.ts" }, false},
    {"a stat changed", func(_ *Program, disk linkedDisk) { delete(disk.times, base+"/a.ts") }, false},
    {"a plugin's input was read with another text", func(program *Program, _ linkedDisk) {
      context := program.plugins.contextAt(1, PluginEntry{})
      context.ReportHostInputHash(missing, digest("input"))
      context.ReportHostInputRealpath(missing, &elsewhere)
    }, false},
    {"a variable changed", func(*Program, linkedDisk) { t.Setenv(variable, "new") }, false},
    {"a variable is gone", func(*Program, linkedDisk) { _ = os.Unsetenv(variable) }, false},
    {"a variable appeared", func(*Program, linkedDisk) { t.Setenv(unset, "") }, false},
  } {
    t.Setenv(variable, "recorded")
    disk := newLinkedDisk(base)
    program := &Program{
      inputObserver: inputledger.New(disk),
      plugins:       linkedPluginState{cwd: root, inputs: newPluginHostInputScopes(), declarations: newPluginFileDeclarations()},
    }
    program.inputObserver.ReadFile(asked("a.ts"))
    program.inputObserver.FileExists(asked("none.ts"))
    program.inputObserver.DirectoryExists(folder)
    program.inputObserver.GetAccessibleEntries(folder)
    program.inputObserver.Realpath(asked("link.ts").AsPath())
    program.inputObserver.Stat(asked("a.ts").AsPath())
    program.Env(variable)
    program.Env(unset)
    context := program.plugins.contextAt(0, PluginEntry{})
    context.ReportHostInputHash(file, digest("input"))
    context.ReportHostInputRealpath(file, &physical)
    step.change(program, disk)
    if got := program.InputsAreCurrent(disk); got != step.want {
      t.Errorf("%s: the Program is kept=%v, want %v", step.name, got, step.want)
    }
  }
}
