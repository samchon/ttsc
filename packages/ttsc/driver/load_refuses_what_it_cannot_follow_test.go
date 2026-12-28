package driver

import (
  "path/filepath"
  "strings"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestLoadRefusesWhatItCannotFollow verifies each input a load depends on and
// cannot read.
//
// The launcher hands a load its config, the config a wrapper stands for and two
// private documents. A load that went on without one of them would build
// another project than the one the user named, and report success.
//
//  1. Load without a config, with a semantic config that is missing or wrong,
//     and with unreadable private documents: each names its cause and returns no
//     Program.
//  2. Load with the config itself as the semantic one: the project is the same.
//  3. Parse a config against a directory without a root, which is refused, and
//     against one without a drive, which every system accepts.
//  4. Read a missing source through the preamble: it stays missing.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram and ParseTSConfig run over a project in memory and answer for each input.
// @evidence contracts/testing.md#independent-expectations Each row names a file that does not exist or a text that breaks its format, and the message that states it.
// @evidence contracts/testing.md#distinguishing-cases Every refused load differs from the accepted one in a single input. A wrong config yields findings, and a missing one an error.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit. It sets two variables for its own duration.
func TestLoadRefusesWhatItCannotFollow(t *testing.T) {
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  config := write("tsconfig.json", memoryConfig)
  wrong := write("wrong.json", `{"compilerOptions":{"target":"never"},"files":["src/index.ts"]}`)
  write("src/index.ts", "export const value = 1;\n")
  missing := filepath.Join(root, "missing.json")
  for _, row := range []struct {
    name, config, semantic, overlay, snapshot string
    reason                                    string
    code                                      int32
  }{
    {name: "the config itself", config: "tsconfig.json", semantic: config},
    {name: "no config", reason: "tsconfig not found: " + root},
    {name: "a missing semantic config", config: "tsconfig.json", semantic: missing, reason: "tsconfig not found: "},
    {name: "a relative semantic config", config: "tsconfig.json", semantic: "wrong.json", reason: "driver: semantic config path must be absolute: "},
    // Windows calls it absolute, and the compiler finds no root in it (#3823).
    {name: "a semantic config on a drive that is no letter", config: "tsconfig.json", semantic: `1:\wrong.json`, reason: "driver: semantic config path must be absolute: "},
    {name: "a wrong semantic config", config: "tsconfig.json", semantic: wrong, code: 6046},
    {name: "a broken overlay", config: "tsconfig.json", overlay: "{", reason: "private config overlay: "},
    {name: "a missing snapshot", config: "tsconfig.json", snapshot: missing, reason: "compilation snapshot: "},
  } {
    t.Setenv("TTSC_PRIVATE_CONFIG_OVERLAY", row.overlay)
    t.Setenv("TTSC_COMPILATION_SNAPSHOT", row.snapshot)
    program, diagnostics, err := LoadProgram(root, row.config, LoadProgramOptions{FS: residentDisk(root), LinkedPlugins: &[]PluginEntry{}, SemanticConfigPath: row.semantic})
    if refused := row.reason != "" || row.code != 0; (program == nil) != refused {
      t.Errorf("%s: loaded %v", row.name, program != nil)
    }
    if program != nil {
      if len(program.SourceFiles()) != 1 {
        t.Errorf("%s: the project has %d sources", row.name, len(program.SourceFiles()))
      }
      if err := program.Close(); err != nil {
        t.Error(err)
      }
    }
    if (err != nil) != (row.reason != "") || err != nil && !strings.HasPrefix(err.Error(), row.reason) {
      t.Errorf("%s: the error is %v, want %q", row.name, err, row.reason)
    }
    if (len(diagnostics) != 0) != (row.code != 0) || row.code != 0 && diagnostics[0].Code != row.code {
      t.Errorf("%s: the findings are %v, want code %d", row.name, diagnostics, row.code)
    }
  }

  disk := residentDisk(root)
  for _, directory := range []string{"relative", `1:\relative`} {
    if parsed, _, err := ParseTSConfig(disk, directory, "tsconfig.json", DefaultHost(root, disk), nil); err == nil || parsed != nil {
      t.Errorf("the directory %s gave %v, %v", directory, parsed, err)
    }
  }
  memoryDisk(root).write("/project/tsconfig.json", memoryConfig)
  memoryDisk(root).write("/project/src/index.ts", "export const value = 1;\n")
  parsed, findings, err := ParseTSConfig(disk, "/project", "tsconfig.json", DefaultHost("/project", disk), nil)
  if err != nil || len(findings) != 0 || parsed == nil {
    t.Fatalf("a directory without a drive: %v, %v, %v", parsed, findings, err)
  }
  if files := parsed.FileNames(); len(files) != 1 || string(files[0]) != "/project/src/index.ts" {
    t.Errorf("the project without a drive has the files %v", files)
  }
  injected := sourcePreambleFS{FS: disk, preamble: "// banner\n"}
  if text, ok := injected.ReadFile(shimtspath.RootedFilePathFromAbsolute(filepath.Join(root, "src", "missing.ts"))); ok || text != "" {
    t.Errorf("a missing source has the text %q", text)
  }
}
