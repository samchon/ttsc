package driver_test

import (
  "context"
  "fmt"
  "io/fs"
  "os"
  "path/filepath"
  "strings"
  "testing"
  "testing/fstest"

  "github.com/microsoft/typescript-go/shim/bundled"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/core"
  "github.com/microsoft/typescript-go/shim/tsoptions"
  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestResolutionTraceKeepsItsSentences pins the text a watch reads from the
// compiler's `--traceResolution`.
//
// The watch learns from these sentences where an unresolved import would
// appear (samchon/ttsc#2231). A compiler that words one of them differently
// would leave the watch deaf without any error, so the recorded trace that the
// TypeScript units read is compared with the pinned compiler's own.
//
//  1. Resolve a present module, a missing file, one in a missing directory, a
//     missing package, a package without an entry and one without declarations,
//     in a tree held in memory.
//  2. Compare every traced sentence with the recorded file.
//
// @evidence contracts/testing.md#behavioral-verification The pinned compiler resolves the imports of one Program and hands every trace message to the host.
// @evidence contracts/testing.md#independent-expectations The recorded file is what the TypeScript reader is tested with, so a difference names the sentence that moved.
// @evidence contracts/testing.md#distinguishing-cases Resolved and unresolved imports, missing files and directories, a manifest found and one found missing.
// @evidence contracts/testing.md#execution-ownership One in-process Program over an in-memory tree; no program starts and nothing is written.
func TestResolutionTraceKeepsItsSentences(t *testing.T) {
  const root = "/ttsc-trace/project"
  tree := traceTree{FS: osvfs.FS(), files: fstest.MapFS{}}
  for name, text := range map[string]string{
    "ttsc-trace/project/tsconfig.json": `{"compilerOptions":{"module":"esnext","moduleResolution":"bundler","noEmit":true,"noLib":true,"traceResolution":true,"types":[]},"files":["src/main.ts"]}`,
    "ttsc-trace/project/src/main.ts": strings.Join([]string{
      `import "./present";`,
      `import "../../shared/value";`,
      `import "../../generated/deep/value";`,
      `import "absent-package";`,
      `import "broken-package";`,
      `import "untyped-package";`,
      ``,
    }, "\n"),
    "ttsc-trace/project/src/present.ts":                    "export {};\n",
    "ttsc-trace/shared/other.ts":                           "export {};\n",
    "ttsc-trace/node_modules/broken-package/package.json":  "{}\n",
    "ttsc-trace/node_modules/untyped-package/index.js":     "module.exports = {};\n",
    "ttsc-trace/node_modules/untyped-package/package.json": "{\"name\":\"untyped-package\",\"version\":\"1.0.0\"}\n",
  } {
    tree.files[name] = &fstest.MapFile{Data: []byte(text)}
  }
  tracedLines = nil
  host := shimcompiler.NewCompilerHost(tree, tspath.RootedDirectoryPath(bundled.LibPath()), nil, traceLine, nil)
  parsed, _ := tsoptions.GetParsedCommandLineOfConfigFile(tspath.RootedFilePath(root+"/tsconfig.json"), &core.CompilerOptions{}, nil, tsoptions.NewParseConfigHost(tree, tspath.RootedDirectoryPath(root)), nil)
  if parsed == nil || len(parsed.Errors) != 0 {
    t.Fatalf("config parse failed: %#v", parsed)
  }
  if _, err := shimcompiler.NewProgram(context.Background(), shimcompiler.ProgramOptions{Config: parsed, SingleThreaded: core.TSTrue, Host: host}); err != nil {
    t.Fatal(err)
  }
  recorded, err := os.ReadFile(filepath.Join("..", "fixtures", "unit", "compiler-output", "resolution-trace.txt"))
  if err != nil {
    t.Fatal(err)
  }
  actual := strings.Join(tracedLines, "\n") + "\n"
  if actual != strings.ReplaceAll(string(recorded), "\r\n", "\n") {
    t.Fatalf("the compiler's trace differs from the recorded one; it now says:\n%s", actual)
  }
}

// tracedLines receives the trace; a generic function cannot close over it, and
// only a generic one can name the compiler's message type.
var tracedLines []string

func traceLine[Message fmt.Stringer](message Message, args ...any) {
  line := message.String()
  for index, arg := range args {
    line = strings.ReplaceAll(line, fmt.Sprintf("{%d}", index), fmt.Sprint(arg))
  }
  tracedLines = append(tracedLines, line)
}

// traceTree answers every read from memory, so the trace names the same
// directories on every system.
type traceTree struct {
  vfs.FS
  files fstest.MapFS
}

func (tree traceTree) stat(location string) fs.FileInfo {
  name := strings.Trim(location, "/")
  if name == "" {
    name = "."
  }
  info, err := fs.Stat(tree.files, name)
  if err != nil {
    return nil
  }
  return info
}

func (tree traceTree) FileExists(location tspath.RootedFilePath) bool {
  info := tree.stat(string(location))
  return info != nil && !info.IsDir()
}

func (tree traceTree) DirectoryExists(location tspath.RootedDirectoryPath) bool {
  info := tree.stat(string(location))
  return info != nil && info.IsDir()
}

func (tree traceTree) ReadFile(location tspath.RootedFilePath) (string, bool) {
  data, err := fs.ReadFile(tree.files, strings.Trim(string(location), "/"))
  return string(data), err == nil
}

func (tree traceTree) Realpath(location tspath.RootedPath) tspath.RootedPath {
  return location
}
