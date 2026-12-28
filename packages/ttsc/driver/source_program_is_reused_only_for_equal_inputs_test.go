package driver

import (
  "encoding/json"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/core"
  "github.com/microsoft/typescript-go/shim/tsoptions"
  "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// TestSourceProgramIsReusedOnlyForEqualInputs verifies when a source-output host
// keeps its checked Program for the next request.
//
// The kept Program answers with the text it was built from. A changed input that
// the comparison misses returns old output for new sources, and one that is
// refused needlessly costs a whole compile for each request.
//
//  1. Ask one question of a memory disk, change the disk, and compare the recorded
//     answers with a new view of it.
//  2. Compare the Program's own configuration, one difference at a time.
//
// @evidence contracts/testing.md#behavioral-verification Calls the production reuse decision over recorded observations and authored options.
// @evidence contracts/testing.md#independent-expectations The authored change, or its absence, states each decision.
// @evidence contracts/testing.md#distinguishing-cases Every predicate has a row whose answer changed beside the equal disk and a change nobody asked about; every configuration row differs from the kept Program in one member.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a memory disk; it touches no file and starts no process.
func TestSourceProgramIsReusedOnlyForEqualInputs(t *testing.T) {
  t.Parallel()
  root := tspath.NormalizePath(t.TempDir())
  file := func(name string) tspath.RootedFilePath { return tspath.RootedFilePath(root + "/" + name) }
  folder := func(name string) tspath.RootedDirectoryPath {
    return tspath.RootedDirectoryPath(root + "/" + name)
  }
  everything := func(inputs *inputledger.Ledger) {
    inputs.ReadFile(file("a.ts"))
    inputs.ReadFile(file("none.ts"))
    inputs.FileExists(file("link.ts"))
    inputs.FileExists(file("none.ts"))
    inputs.DirectoryExists(folder("lib"))
    inputs.DirectoryExists(folder("later"))
    inputs.GetAccessibleEntries(folder("lib"))
    inputs.Realpath(tspath.RootedPath(root + "/link.ts"))
    inputs.Stat(tspath.RootedPath(root + "/a.ts"))
    inputs.Stat(tspath.RootedPath(root + "/none.ts"))
  }
  readA := func(inputs *inputledger.Ledger) { inputs.ReadFile(file("a.ts")) }
  readNone := func(inputs *inputledger.Ledger) { inputs.ReadFile(file("none.ts")) }
  existsB := func(inputs *inputledger.Ledger) { inputs.FileExists(file("b.ts")) }
  existsNone := func(inputs *inputledger.Ledger) { inputs.FileExists(file("none.ts")) }
  listLib := func(inputs *inputledger.Ledger) { inputs.GetAccessibleEntries(folder("lib")) }
  statA := func(inputs *inputledger.Ledger) { inputs.Stat(tspath.RootedPath(root + "/a.ts")) }
  for _, row := range []struct {
    name   string
    ask    func(*inputledger.Ledger)
    change func(linkedDisk)
    same   bool
  }{
    {"an equal disk", everything, func(linkedDisk) {}, true},
    {"a change nobody asked about", everything, func(disk linkedDisk) { disk.files[root+"/b.ts"] = "new" }, true},
    {"a changed text", readA, func(disk linkedDisk) { disk.files[root+"/a.ts"] = "new" }, false},
    {"an emptied text", readA, func(disk linkedDisk) { disk.files[root+"/a.ts"] = "" }, false},
    {"a removed text", readA, func(disk linkedDisk) { disk.remove(root + "/a.ts") }, false},
    {"an empty text where none was", readNone, func(disk linkedDisk) { disk.files[root+"/none.ts"] = "" }, false},
    {"a removed file", existsB, func(disk linkedDisk) { disk.remove(root + "/b.ts") }, false},
    {"a created file", existsNone, func(disk linkedDisk) { disk.files[root+"/none.ts"] = "made" }, false},
    {"a file that became a link", existsB, func(disk linkedDisk) { disk.links[root+"/b.ts"] = root + "/c.ts" }, false},
    {"a removed folder", func(inputs *inputledger.Ledger) { inputs.DirectoryExists(folder("lib")) }, func(disk linkedDisk) { disk.remove(root + "/lib/x.ts") }, false},
    {"a created folder", func(inputs *inputledger.Ledger) { inputs.DirectoryExists(folder("later")) }, func(disk linkedDisk) { disk.files[root+"/later/y.ts"] = "y" }, false},
    {"a new member", listLib, func(disk linkedDisk) { disk.files[root+"/lib/y.ts"] = "y" }, false},
    {"a link that leads elsewhere", func(inputs *inputledger.Ledger) { inputs.Realpath(tspath.RootedPath(root + "/link.ts")) }, func(disk linkedDisk) { disk.links[root+"/link.ts"] = root + "/b.ts" }, false},
    {"another size", statA, func(disk linkedDisk) {
      disk.times[root+"/a.ts"] = &compilationSnapshotInfo{Filename: "a.ts", Length: 2}
    }, false},
    {"another case policy", everything, func(disk linkedDisk) { disk.folds = true }, false},
  } {
    disk := newLinkedDisk(root)
    inputs := inputledger.New(emptySnapshot(disk, "held"))
    row.ask(inputs)
    row.change(disk)
    if same := inputsMatchSnapshot(inputs, emptySnapshot(disk, "next")); same != row.same {
      t.Errorf("%s: matches %v, want %v", row.name, same, row.same)
    }
  }

  disk := newLinkedDisk(root)
  contradicted := inputledger.New(emptySnapshot(disk, "held"))
  readA(contradicted)
  edited := newLinkedDisk(root)
  edited.files[root+"/a.ts"] = "new"
  other := inputledger.New(edited)
  readA(other)
  contradicted.Merge(other)
  if inputsMatchSnapshot(contradicted, emptySnapshot(disk, "next")) {
    t.Error("a contradicted observation matches")
  }
  forgotten := inputledger.New(emptySnapshot(disk, "held"))
  readNone(forgotten)
  clear(forgotten.FS.(*compilationSnapshotFS).data.Reads)
  if inputsMatchSnapshot(forgotten, emptySnapshot(disk, "next")) {
    t.Error("a text the held view no longer has matches")
  }

  parse := func(options *core.CompilerOptions, files ...tspath.RootedFilePath) *tsoptions.ParsedCommandLine {
    return tsoptions.NewParsedCommandLine(options, files, nil, "/project", tspath.CaseSensitive)
  }
  // refer sets the project references of config, whose type the facade does not
  // name.
  refer := func(config *tsoptions.ParsedCommandLine, references string) {
    t.Helper()
    if err := json.Unmarshal([]byte(references), &config.ParsedConfig.ProjectReferences); err != nil {
      t.Fatal(err)
    }
  }
  strict := &core.CompilerOptions{Strict: core.TSTrue, ConfigFilePath: "/project/tsconfig.json"}
  const cwd, preamble = "/project", "// preamble\n"
  type question struct {
    parsed        *tsoptions.ParsedCommandLine
    cwd, preamble string
  }
  equal := func() question { return question{parse(strict, "/project/a.ts", "/project/b.ts"), cwd, preamble} }
  for _, row := range []struct {
    name   string
    change func(*Program, *question)
    kept   bool
  }{
    {"an equal request", func(*Program, *question) {}, true},
    {"another config of the folder", func(_ *Program, next *question) {
      next.parsed = parse(&core.CompilerOptions{Strict: core.TSTrue, ConfigFilePath: "/project/tsconfig.next.json"}, "/project/a.ts", "/project/b.ts")
    }, true},
    {"a config of another folder", func(_ *Program, next *question) {
      next.parsed = parse(&core.CompilerOptions{Strict: core.TSTrue, ConfigFilePath: "/project/sub/tsconfig.json"}, "/project/a.ts", "/project/b.ts")
    }, false},
    {"another option", func(_ *Program, next *question) {
      next.parsed = parse(&core.CompilerOptions{Strict: core.TSFalse, ConfigFilePath: "/project/tsconfig.json"}, "/project/a.ts", "/project/b.ts")
    }, false},
    {"another root", func(_ *Program, next *question) { next.parsed = parse(strict, "/project/a.ts") }, false},
    {"another root order", func(_ *Program, next *question) {
      next.parsed = parse(strict, "/project/b.ts", "/project/a.ts")
    }, false},
    {"equal project references", func(kept *Program, next *question) {
      refer(kept.ParsedConfig, `[{"path":"/library"}]`)
      refer(next.parsed, `[{"path":"/library"}]`)
    }, true},
    {"a new project reference", func(_ *Program, next *question) { refer(next.parsed, `[{"path":"/library"}]`) }, false},
    {"a removed project reference", func(kept *Program, _ *question) { refer(kept.ParsedConfig, `[{"path":"/library"}]`) }, false},
    {"another project reference", func(kept *Program, next *question) {
      refer(kept.ParsedConfig, `[{"path":"/library"}]`)
      refer(next.parsed, `[{"path":"/other"}]`)
    }, false},
    {"another folder", func(_ *Program, next *question) { next.cwd = "/other" }, false},
    {"another preamble", func(_ *Program, next *question) { next.preamble = "" }, false},
    {"a Program without recorded inputs", func(kept *Program, _ *question) { kept.sourceInputs = nil }, false},
    {"a Program that was not checked", func(kept *Program, _ *question) { kept.wholeDiagnosticsOf = &shimcompiler.Program{} }, false},
    {"a Program with a diagnostic", func(kept *Program, _ *question) { kept.wholeDiagnostics = []*ast.Diagnostic{nil} }, false},
    {"a changed input", func(kept *Program, _ *question) {
      stale := newLinkedDisk(root)
      stale.files[root+"/a.ts"] = "old"
      kept.sourceInputs = inputledger.New(emptySnapshot(stale, "held"))
      readA(kept.sourceInputs)
    }, false},
  } {
    inputs := inputledger.New(emptySnapshot(disk, "held"))
    readA(inputs)
    kept := &Program{ParsedConfig: equal().parsed, SourcePreamble: preamble, sourceInputs: inputs, plugins: linkedPluginState{cwd: cwd}}
    next := equal()
    row.change(kept, &next)
    if reused := kept.reuseSourceProgram(next.cwd, next.parsed, emptySnapshot(disk, "next"), next.preamble); reused != row.kept {
      t.Errorf("%s: reused %v, want %v", row.name, reused, row.kept)
    }
  }
  if (*Program)(nil).reuseSourceProgram(cwd, equal().parsed, emptySnapshot(disk, "next"), preamble) {
    t.Error("no Program was reused")
  }
}
