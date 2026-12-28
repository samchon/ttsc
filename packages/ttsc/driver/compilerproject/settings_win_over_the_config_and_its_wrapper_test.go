package compilerproject

import (
  "testing"

  "github.com/microsoft/typescript-go/shim/tsoptions"
  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestSettingsWinOverTheConfigAndItsWrapper verifies which of three sources
// decides an option, and which config a project belongs to.
//
// The driver and the lint host each held these steps, and a forwarded
// `--declarationDir null` was lost in both of them (samchon/ttsc#1430). The
// field of such an option is empty after the command line is parsed, so only the
// spelled options tell a reset from an absent flag.
//
//  1. Parse a command line without flags, with a wrong flag, and with a relative
//     folder in a response file.
//  2. Parse the project under each setting, and compare the options that it can
//     change with those of the config.
//  3. Parse a wrapper with and without the config that it stands for.
//  4. Parse a missing config and a wrong one, also behind a wrapper: a finding and
//     no project.
//
// @evidence contracts/testing.md#behavioral-verification ParseArguments, SemanticConfig and Parse run over configs in memory, and the options, the owner and the findings are compared.
// @evidence contracts/testing.md#independent-expectations Each row states the options that its flags and settings name, and TypeScript publishes the codes of the findings.
// @evidence contracts/testing.md#distinguishing-cases A reset beside the same command line without it, a forced emit alone and over a forced silence, and a wrapper with and without its owner differ in one input each.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit whose files are held in memory. Nothing is written.
func TestSettingsWinOverTheConfigAndItsWrapper(t *testing.T) {
  const project, wrapper = "/project/tsconfig.json", "/private/tsconfig.json"
  disk := configDisk{FS: osvfs.FS(), files: map[string]string{
    project:                `{"compilerOptions":{"types":[],"noEmit":true,"emitDeclarationOnly":true,"declaration":true,"declarationDir":"types","outDir":"bin"},"files":["index.ts"]}`,
    wrapper:                `{"extends":"/project/tsconfig.json","compilerOptions":{"strict":true}}`,
    "/project/wrong.json":  `{"compilerOptions":{"target":"never"},"files":["index.ts"]}`,
    "/project/index.ts":    "export {};\n",
    "/arguments/flags.txt": "--outDir there",
  }}

  if commandLine, findings := ParseArguments(nil, disk, "/arguments"); commandLine != nil || findings != nil {
    t.Errorf("no flags gave %v, %v", commandLine, findings)
  }
  if commandLine, findings := ParseArguments([]string{"--strict", "--zzzz"}, disk, "/arguments"); commandLine != nil || len(findings) != 1 || findings[0].Code() != 5023 {
    t.Errorf("an unknown flag gave %v, %v", commandLine, findings)
  }
  flags := func(args ...string) *tsoptions.ParsedCommandLine {
    t.Helper()
    commandLine, findings := ParseArguments(args, disk, "/arguments")
    if commandLine == nil || len(findings) != 0 {
      t.Fatalf("%v gave the findings %v", args, findings)
    }
    return commandLine
  }

  type decided struct {
    owner                   tspath.RootedFilePath
    noEmit, declarationOnly bool
    outDir, declarationDir  tspath.RootedDirectoryPath
    strict, singleThreaded  bool
    checkers                int
  }
  own := decided{owner: project, noEmit: true, declarationOnly: true, outDir: "/project/bin", declarationDir: "/project/types"}
  with := func(change func(want *decided)) decided {
    want := own
    change(&want)
    return want
  }
  for _, row := range []struct {
    name     string
    config   tspath.RootedFilePath
    settings Settings
    want     decided
  }{
    {"the config alone", project, Settings{}, own},
    {"a flag", project, Settings{CommandLine: flags("--strict")}, with(func(want *decided) { want.strict = true })},
    {"a reset", project, Settings{CommandLine: flags("--strict", "--declarationDir", "null")}, with(func(want *decided) { want.strict, want.declarationDir = true, "" })},
    {"a folder of the arguments", project, Settings{CommandLine: flags("@flags.txt")}, with(func(want *decided) { want.outDir = "/arguments/there" })},
    {"a forced emit", project, Settings{ForceEmit: true}, with(func(want *decided) { want.noEmit, want.declarationOnly = false, false })},
    {"a forced emit over a forced silence", project, Settings{ForceEmit: true, ForceNoEmit: true}, with(func(want *decided) { want.noEmit, want.declarationOnly = false, false })},
    {"a forced silence over a flag", project, Settings{CommandLine: flags("--noEmit", "false"), ForceNoEmit: true}, own},
    {"an output folder over a flag", project, Settings{CommandLine: flags("@flags.txt"), OutDir: "/elsewhere"}, with(func(want *decided) { want.outDir = "/elsewhere" })},
    {"threads", project, Settings{SingleThreaded: true, Checkers: 3}, with(func(want *decided) { want.singleThreaded, want.checkers = true, 3 })},
    {"the config as its own owner", project, Settings{SemanticConfig: project}, own},
    {"a wrapper alone", wrapper, Settings{}, with(func(want *decided) { want.owner, want.strict = wrapper, true })},
    {"a wrapper of the project", wrapper, Settings{SemanticConfig: project}, with(func(want *decided) { want.strict = true })},
    {"a reset behind a wrapper", wrapper, Settings{SemanticConfig: project, CommandLine: flags("--declarationDir", "null"), ForceEmit: true}, with(func(want *decided) {
      want.strict, want.declarationDir, want.noEmit, want.declarationOnly = true, "", false, false
    })},
  } {
    parsed, findings := Parse(disk, row.config, row.settings)
    if parsed == nil || len(findings) != 0 {
      t.Errorf("%s: no project, with the findings %v", row.name, findings)
      continue
    }
    options := parsed.CompilerOptions()
    got := decided{
      owner:           options.ConfigFilePath,
      noEmit:          options.NoEmit.IsTrue(),
      declarationOnly: options.EmitDeclarationOnly.IsTrue(),
      outDir:          options.OutDir,
      declarationDir:  options.DeclarationDir,
      strict:          options.Strict.IsTrue(),
      singleThreaded:  options.SingleThreaded.IsTrue(),
    }
    if options.Checkers != nil {
      got.checkers = *options.Checkers
    }
    if got != row.want {
      t.Errorf("%s: %+v, want %+v", row.name, got, row.want)
    }
    if names := parsed.FileNames(); len(names) != 1 || names[0] != "/project/index.ts" {
      t.Errorf("%s: the project has the files %v", row.name, names)
    }
  }

  for _, row := range []struct {
    config, owner tspath.RootedFilePath
    code          int32
  }{
    {config: "/project/missing.json", code: 5083},
    {config: "/project/wrong.json", code: 6046},
    {config: wrapper, owner: "/project/missing.json", code: 5083},
    {config: wrapper, owner: "/project/wrong.json", code: 6046},
  } {
    if parsed, findings := Parse(disk, row.config, Settings{SemanticConfig: row.owner}); parsed != nil || len(findings) != 1 || findings[0].Code() != row.code {
      t.Errorf("%s of %q: a project %t with the findings %v, want code %d", row.config, row.owner, parsed != nil, findings, row.code)
    }
  }

  for text, refused := range map[string]bool{"": false, " \t": false, "relative.json": true, `1:\owner.json`: true} {
    if config, err := SemanticConfig(text); config != "" || (err != nil) != refused {
      t.Errorf("the owner %q is %q, %v", text, config, err)
    }
  }
}

// configDisk holds configs in memory. The folders of the system are never asked.
type configDisk struct {
  vfs.FS
  files map[string]string
}

func (d configDisk) CaseSensitivity() tspath.CaseSensitivity { return tspath.CaseSensitive }

func (d configDisk) ReadFile(file tspath.RootedFilePath) (string, bool) {
  text, ok := d.files[string(file)]
  return text, ok
}

func (d configDisk) FileExists(file tspath.RootedFilePath) bool {
  _, ok := d.files[string(file)]
  return ok
}
