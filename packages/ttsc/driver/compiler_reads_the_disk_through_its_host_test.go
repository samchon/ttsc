package driver

import (
  "os"
  "path/filepath"
  "sync"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestCompilerReadsTheDiskThroughItsHost verifies LoadProgramOptions.ReadFile
// supplies the text of every file on the disk (samchon/ttsc#3795).
//
// A host that hashes what the compiler parses needs the bytes of the same read.
//
//  1. Load a Program and a Session with a reader that answers another text for
//     the source than the disk holds. Require the reader's text in both.
//  2. Refuse the source, and require a load without it.
//  3. Edit the source in the session. Require the text of the edit, without a
//     call of the reader.
//  4. Give a file system beside the reader, and require that it alone is asked.
//  5. Ask for a network path and for a name no disk holds. Require no text and
//     no call of the reader.
//
// @evidence contracts/testing.md#behavioral-verification The real loader and session run over a project on disk, and the parsed sources are read.
// @evidence contracts/testing.md#independent-expectations Each text is authored and differs from the disk's, so only the reader can have supplied it. The refused names are those the native backend never opens.
// @evidence contracts/testing.md#distinguishing-cases A one-shot load, a session, a refusal, an edit, a supplied file system and two refused names are separate.
// @evidence contracts/testing.md#execution-ownership Go unit test inside the driver package over a temporary folder. The network path is refused before any access.
func TestCompilerReadsTheDiskThroughItsHost(t *testing.T) {
  root := t.TempDir()
  source := filepath.Join(root, "index.ts")
  for path, text := range map[string]string{
    filepath.Join(root, "tsconfig.json"): `{"compilerOptions":{"lib":["es5"]},"files":["index.ts"]}`,
    source:                               "export const held = 1;\n",
  } {
    if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  const supplied = "export const supplied = 2;\n"
  var mutex sync.Mutex
  asked, refused := 0, false
  options := LoadProgramOptions{ReadFile: func(path string) (string, error) {
    if filepath.Base(path) != "index.ts" {
      content, err := os.ReadFile(path)
      return string(content), err
    }
    mutex.Lock()
    defer mutex.Unlock()
    asked++
    if refused {
      return "", os.ErrPermission
    }
    return supplied, nil
  }}
  textOf := func(program *Program) string {
    t.Helper()
    file := program.SourceFile(source)
    if file == nil {
      return ""
    }
    return shimast.SourceFileInputText(file)
  }
  load := func(options LoadProgramOptions) *Program {
    t.Helper()
    program, diagnostics, err := LoadProgram(root, "tsconfig.json", options)
    if err != nil || program == nil {
      t.Fatalf("load: %v %v", err, diagnostics)
    }
    t.Cleanup(func() { _ = program.Close() })
    return program
  }

  if text := textOf(load(options)); text != supplied || asked != 1 {
    t.Errorf("a load gave %q after %d calls", text, asked)
  }
  session, diagnostics, err := NewSession(root, "tsconfig.json", options)
  if err != nil || session == nil {
    t.Fatalf("session: %v %v", err, diagnostics)
  }
  defer session.Close()
  if text := textOf(session.Program()); text != supplied {
    t.Errorf("a session gave %q", text)
  }

  const edited = "export const edited = 3;\n"
  asked = 0
  session.ApplyAll([]SessionEdit{{Path: source, Content: edited}})
  if text := textOf(session.Program()); text != edited || asked != 0 {
    t.Errorf("an edit gave %q after %d calls", text, asked)
  }

  own := options
  own.FS = DefaultFS()
  if text := textOf(load(own)); text != "export const held = 1;\n" || asked != 0 {
    t.Errorf("a supplied file system gave %q after %d calls", text, asked)
  }

  refused = true
  if text := textOf(load(options)); text != "" || asked == 0 {
    t.Errorf("a refused source gave %q after %d calls", text, asked)
  }

  fs := readingFS(func(path string) (string, error) {
    t.Errorf("%q reached the reader", path)
    return supplied, nil
  })
  for _, name := range []string{"//server/share/index.ts", shimtspath.NormalizePath(root) + "/in\x00dex.ts"} {
    if text, ok := fs.ReadFile(shimtspath.RootedFilePath(name)); ok || text != "" {
      t.Errorf("%q gave %q", name, text)
    }
  }
}
