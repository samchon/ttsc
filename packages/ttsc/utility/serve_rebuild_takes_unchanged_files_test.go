package utility

import (
  "bytes"
  "encoding/json"
  "maps"
  "path/filepath"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/libraryfixture"
)

// TestServeRebuildTakesUnchangedFiles verifies the resident serve host builds
// each edit's Program from the files the committed generation parsed, and still
// transforms what a cold host transforms.
//
// Every update loaded and parsed the whole project again, default libraries
// included, because the previous Program was closed before the rebuild. tsc's
// watch builds the next Program from the files it parsed, so only the edited
// file is parsed again. A failed edit keeps the committed generation, which
// then lends the next rebuild.
//
//  1. Serve a project of two sources.
//  2. Update one source: require the other source and a default library to
//     keep their parsed files, the edited one parsed anew, and the transformed
//     text a cold host produces from the same sources.
//  3. Send an update that does not compile: require updated:false and the
//     committed generation unchanged.
//  4. Update again: require the unchanged source still kept.
//
// @evidence contracts/testing.md#behavioral-verification The real serve state answers each update line; the committed Program's SourceFile pointers and its transformed text, compared with a fresh state built from the same sources on disk, are the observed behavior.
// @evidence contracts/testing.md#independent-expectations An unchanged source and a default library read the same text, so the rebuild keeps their parses; the edited source's text differs, so it is parsed again; a cold host's output is the reference for the transformed text.
// @evidence contracts/testing.md#distinguishing-cases A kept versus a re-parsed source separates lending from a cold rebuild, and the failed update separates committing only a successful generation from replacing the lender with a failed one.
// @evidence contracts/testing.md#execution-ownership The Go test owns its temporary project and closes every state it builds.
func TestServeRebuildTakesUnchangedFiles(t *testing.T) {
  root := writeCheckServeProject(t, "export const value: number = 1;\n")
  libraryfixture.ParseOwn(t, root)
  main := filepath.Join(root, "src", "main.ts")
  other := filepath.Join(root, "src", "other.ts")
  writeCheckServeFile(t, other, "export const other: number = 1;\n")
  state := newTestServeState(t, root)
  defer state.close()

  otherFile, mainFile := servedFile(t, state, other), servedFile(t, state, main)
  library := servedLibrary(t, state)

  edited := "export const value: number = 2;\n"
  if !serveUpdate(t, state, main, edited) {
    t.Fatal("a valid update did not rebuild")
  }
  if servedFile(t, state, other) != otherFile || servedLibrary(t, state) != library {
    t.Fatal("the rebuild parsed an unchanged file again")
  }
  if file := servedFile(t, state, main); file == mainFile || !strings.Contains(file.Text(), "= 2") {
    t.Fatal("the edited source kept its old parse")
  }
  writeCheckServeFile(t, main, edited)
  cold := newTestServeState(t, root)
  defer cold.close()
  for _, file := range []string{main, other} {
    if !serveFile(t, state, file) || !serveFile(t, cold, file) {
      t.Fatalf("missing %s", file)
    }
  }
  if !maps.Equal(state.cache, cold.cache) {
    t.Fatalf("resident/cold mismatch\nresident=%#v\ncold=%#v", state.cache, cold.cache)
  }

  committed, cache := state.lender, state.cache
  if serveUpdate(t, state, other, "export const other: number = 'text';\n") {
    t.Fatal("an update that does not compile was committed")
  }
  if state.lender != committed || !maps.Equal(state.cache, cache) {
    t.Fatal("a failed update replaced the committed generation")
  }

  if !serveUpdate(t, state, main, "export const value: number = 3;\n") {
    t.Fatal("a valid update after a failed one did not rebuild")
  }
  if servedFile(t, state, other) != otherFile {
    t.Fatal("the rebuild after a failed update parsed an unchanged source again")
  }
}

// newTestServeState builds a serve state over root as RunServe does, with at
// most one linked plugin.
func newTestServeState(t *testing.T, root string, linked ...any) *serveState {
  t.Helper()
  opts, ok := parseHostOptions("serve", []string{"--cwd", root}, &bytes.Buffer{}, &bytes.Buffer{})
  if !ok {
    t.Fatal("serve options rejected")
  }
  if len(linked) != 0 {
    opts.linked, opts.pluginsJSON = linked, `[{"name":"probe","stage":"transform"}]`
  }
  opts.incrementalDiagnostics = true
  overlay := driver.NewOverlayFS(driver.DefaultFS())
  opts.fs = overlay
  incomplete := false
  opts.observationsIncomplete = &incomplete
  state := &serveState{opts: opts, overlay: overlay}
  if !state.build() {
    t.Fatal("the initial build failed")
  }
  return state
}

// serveUpdate sends one update line and returns its updated field.
func serveUpdate(t *testing.T, state *serveState, file, content string) bool {
  t.Helper()
  line, err := json.Marshal(serveRequest{Update: file, Content: content})
  if err != nil {
    t.Fatal(err)
  }
  var out bytes.Buffer
  if err := state.handle(string(line), json.NewEncoder(&out)); err != nil {
    t.Fatal(err)
  }
  var reply serveUpdateResponse
  if err := json.Unmarshal(out.Bytes(), &reply); err != nil {
    t.Fatalf("decode %q: %v", out.String(), err)
  }
  return reply.Updated
}

func serveFile(t *testing.T, state *serveState, file string) bool {
  t.Helper()
  line, err := json.Marshal(serveRequest{File: file})
  if err != nil {
    t.Fatal(err)
  }
  var out bytes.Buffer
  if err := state.handle(string(line), json.NewEncoder(&out)); err != nil {
    t.Fatal(err)
  }
  var reply serveResponse
  if err := json.Unmarshal(out.Bytes(), &reply); err != nil {
    t.Fatal(err)
  }
  return reply.Found && reply.TypeScript != ""
}

// servedFile is the committed Program's parsed file for name.
func servedFile(t *testing.T, state *serveState, name string) *ast.SourceFile {
  t.Helper()
  want := filepath.ToSlash(name)
  for _, file := range state.lender.TSProgram.SourceFiles() {
    if strings.EqualFold(string(file.FileName()), want) {
      return file
    }
  }
  t.Fatalf("the committed Program lacks %s", name)
  return nil
}

// servedLibrary is one default library file of the committed Program.
func servedLibrary(t *testing.T, state *serveState) *ast.SourceFile {
  t.Helper()
  for _, file := range state.lender.TSProgram.SourceFiles() {
    if strings.HasSuffix(string(file.FileName()), ".d.ts") &&
      strings.Contains(filepath.Base(string(file.FileName())), "lib.") {
      return file
    }
  }
  t.Fatal("the committed Program has no default library")
  return nil
}
