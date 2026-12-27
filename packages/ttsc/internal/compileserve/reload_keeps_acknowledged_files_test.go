package compileserve

import (
  "bytes"
  "encoding/json"
  "fmt"
  "io"
  "slices"
  "testing"

  "github.com/microsoft/TypeScript/tsc/shim/compiler/command"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  shimvfs "github.com/microsoft/typescript-go/shim/vfs"
)

// TestReloadKeepsAcknowledgedFiles checks the plain watch wire response
// when a reload can reuse the last ordered list (#3437).
//
//  1. Load 33 modules and their library, then replace all 33 bodies.
//  2. Compare the serialized replies with and without an acknowledgment.
//  3. Change only order, then only one filename, then the file count.
//  4. Lose the session and repeat the acknowledgment, then empty the project.
//
// @evidence contracts/testing.md#behavioral-verification The request handler parses the watch JSON and compiles in-memory sources. The unit inspects the encoded response and the compiler's parse and reload counters.
// @evidence contracts/testing.md#independent-expectations The ordered config names all inputs. An acknowledged identical sequence requires no path bytes. A different sequence or a lost list needs its full contents.
// @evidence contracts/testing.md#distinguishing-cases The batch exceeds the in-place limit. Reordering keeps the set, renaming keeps its size, and a malformed request breaks continuity.
// @evidence contracts/testing.md#execution-ownership A Go unit owns one state and a private memory filesystem. No process or watch loop starts.
func TestReloadKeepsAcknowledgedFiles(t *testing.T) {
  const config = "/project/tsconfig.json"
  const library = "/project/library.d.ts"
  disk := &listingDisk{files: map[string]string{
    library: `interface Array<T> {} interface Boolean {} interface Function {}
interface CallableFunction {} interface NewableFunction {} interface IArguments {}
interface Number {} interface Object {} interface RegExp {} interface String {}`,
  }}
  held := state{options: shimcompiler.ResidentCompilationOptions{
    Args:             []string{"-p", config, "--noEmit"},
    CurrentDirectory: "/project",
    LibraryDirectory: "/project",
    FS:               disk,
    Start:            command.Start,
  }}
  encode := func(value any) []byte {
    t.Helper()
    data, err := json.Marshal(value)
    if err != nil {
      t.Fatal(err)
    }
    return data
  }
  names := []string{library}
  for i := range 33 {
    path := fmt.Sprintf("/project/m%d.ts", i)
    disk.files[path] = "export const n = 1;\n"
    names = append(names, path)
  }
  configure := func() {
    disk.files[config] = `{"compilerOptions":{"types":[],"noLib":true,"skipLibCheck":true,"module":"esnext","moduleResolution":"bundler"},"files":` + string(encode(names)) + "}"
  }
  configure()
  const reload = `{"invalidate":true,"programFilesHeld":true}`
  check := func(stage, line string, same bool) response {
    t.Helper()
    var stderr bytes.Buffer
    result := held.handle(line, &stderr)
    if result.Declined || result.Status != 0 || result.Telemetry.Reused {
      t.Fatalf("%s: expected a clean reload: %+v %s", stage, result, stderr.String())
    }
    if same {
      if !result.ProgramFilesUnchanged || result.ProgramFiles != nil || bytes.Contains(encode(result), []byte("/project/")) {
        t.Errorf("%s sent the acknowledged list again: %d paths", stage, len(result.ProgramFiles))
      }
    } else if result.ProgramFilesUnchanged || !slices.Equal(result.ProgramFiles, names) {
      t.Errorf("%s: missing or stale list: %v, want %v", stage, result.ProgramFiles, names)
    }
    return result
  }
  check("first", reload, false)
  for _, path := range names[1:] {
    disk.files[path] = "export const n = 2;\n"
  }
  edit := `{"complete":true,"programFilesHeld":true,"changed":` + string(encode(names[1:])) + "}"
  changed := check("large edit", edit, true)
  if changed.Telemetry.ProgramLoads != 2 || changed.Telemetry.ParsedFiles != 33 {
    t.Errorf("unexpected reload work: %+v", changed.Telemetry)
  }
  check("no acknowledgment", "{}", false)
  check("same config", reload, true)
  names[2], names[3] = names[3], names[2]
  configure()
  check("order", reload, false)
  names[len(names)-1] = "/project/replacement.ts"
  disk.files[names[len(names)-1]] = "export const n = 3;\n"
  configure()
  check("last name", reload, false)
  names = names[:len(names)-1]
  configure()
  check("removed", reload, false)
  check("shorter list", reload, true)
  if !held.handle("invalid", io.Discard).Declined {
    t.Fatal("invalid request was accepted")
  }
  check("lost session", reload, false)
  previous := names
  names = names[:0]
  configure()
  for range 2 {
    // An empty files array itself causes a config diagnostic. Neither
    // that diagnostic nor an empty response proves a reusable list.
    empty := held.handle(reload, io.Discard)
    if empty.ProgramFilesUnchanged || len(empty.ProgramFiles) != 0 {
      t.Fatalf("empty project reused a file list: %+v", empty)
    }
  }
  names = previous
  configure()
  check("after empty project", reload, false)
}

// listingDisk supplies explicit roots only. The command has no output.
type listingDisk struct {
  shimvfs.FS
  files map[string]string
}

func (d *listingDisk) CaseSensitivity() shimtspath.CaseSensitivity { return shimtspath.CaseSensitive }

func (d *listingDisk) Realpath(name shimtspath.RootedPath) shimtspath.RootedPath { return name }

func (d *listingDisk) DirectoryExists(dir shimtspath.RootedDirectoryPath) bool {
  return dir.AsString() == "/project" || dir.AsString() == "/"
}

func (d *listingDisk) FileExists(file shimtspath.RootedFilePath) bool {
  _, exists := d.files[file.AsString()]
  return exists
}

func (d *listingDisk) ReadFile(file shimtspath.RootedFilePath) (string, bool) {
  text, exists := d.files[file.AsString()]
  return text, exists
}

func (d *listingDisk) Stat(shimtspath.RootedPath) shimvfs.FileInfo { return nil }
