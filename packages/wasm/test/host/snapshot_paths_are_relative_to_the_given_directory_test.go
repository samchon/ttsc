package host_test

import (
  "os"
  "path/filepath"
  "slices"
  "testing"

  "github.com/samchon/ttsc/packages/wasm/host"
)

// TestSnapshotPathsAreRelativeToTheGivenDirectory verifies that a file has one
// key in every answer and request, wherever its config is.
//
// The compiler resolves a relative path against the directory of the config.
// A request for `index.ts` was answered with `sub/index.ts`, and with it its
// text, types and symbols (samchon/ttsc#3753).
//
//  1. Put a config into a folder below cwd. Let it name a file beside it and one
//     of the same name in cwd.
//  2. Read each listed file by its key and by its absolute path, and require its
//     own text.
//  3. Transform the project from the folder, and require an absolute key for the
//     file outside.
//
// @evidence contracts/testing.md#behavioral-verification Calls getSourceFiles, getSourceFileText and transform of host.API on a real Program and compares keys and authored texts.
// @evidence contracts/testing.md#independent-expectations ITtscFileQuery documents a path relative to the project directory of the request or an absolute one, and the result types document absolute keys outside it.
// @evidence contracts/testing.md#distinguishing-cases Two files share a name, so an answer for the wrong directory has the wrong text; the absolute path never depended on the directory.
// @evidence contracts/testing.md#execution-ownership Runs the compiler as a library in the native test process on a temporary project.
func TestSnapshotPathsAreRelativeToTheGivenDirectory(t *testing.T) {
  api, err := host.NewAPI(host.Config{})
  if err != nil {
    t.Fatal(err)
  }
  root := t.TempDir()
  if err := os.Mkdir(filepath.Join(root, "sub"), 0o755); err != nil {
    t.Fatal(err)
  }
  texts := map[string]string{
    "index.ts":     "export const outer = 1;\n",
    "sub/index.ts": "export const inner = 1;\n",
  }
  config := map[string]string{"sub/tsconfig.json": `{"compilerOptions":{"rootDir":"..","types":[]},"files":["index.ts","../index.ts"]}`}
  for _, files := range []map[string]string{texts, config} {
    for name, text := range files {
      if err := os.WriteFile(filepath.Join(root, filepath.FromSlash(name)), []byte(text), 0o644); err != nil {
        t.Fatal(err)
      }
    }
  }

  handle := payload[host.SnapshotResult](t, api, "snapshot", map[string]any{"cwd": root, "tsconfig": "sub/tsconfig.json"}).Handle
  files := payload[host.GetSourceFilesResult](t, api, "getSourceFiles", map[string]any{"handle": handle}).Files
  slices.Sort(files)
  if !slices.Equal(files, []string{"index.ts", "sub/index.ts"}) {
    t.Fatalf("source files = %q", files)
  }
  for name, want := range texts {
    for _, path := range []string{name, filepath.Join(root, filepath.FromSlash(name))} {
      if text := payload[host.GetSourceFileTextResult](t, api, "getSourceFileText", map[string]any{"handle": handle, "path": path}).Text; text != want {
        t.Errorf("the text of %s is %q, want %q", path, text, want)
      }
    }
  }

  outside := filepath.ToSlash(filepath.Join(root, "index.ts"))
  sources := payload[host.TransformResult](t, api, "transform", map[string]any{"cwd": filepath.Join(root, "sub")}).TypeScript
  if len(sources) != 2 || sources["index.ts"] != texts["sub/index.ts"] || sources[outside] != texts["index.ts"] {
    t.Errorf("transformed sources = %q, want index.ts and %s", sources, outside)
  }
}
