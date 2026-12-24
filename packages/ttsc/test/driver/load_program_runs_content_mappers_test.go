package driver_test

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/test/contentmapper"
)

// TestLoadProgramRunsContentMappersUnderRunExternalCode verifies that on the
// TypeScript 7.1 target a driver Program reads a content-mapped file through
// the project's content mapper when `--runExternalCode` is forwarded, keeps
// that mapper across a resident session's edit of the mapped file, and stops
// it on Close.
//
// The mapper speaks the compiler's mapper protocol inside the test process; the
// end-to-end suite runs a mapper as the process a project declares.
//
//  1. Load the project with `--runExternalCode` and require the mapped module's
//     `query.name` to type-check.
//  2. Edit query.sql in a session and require the remapped column to replace
//     `name`, which index.ts then fails to read.
//     Close the session and require one closeProject for each opened project.
//  3. Load twice with a donor and a shared cache while the mapper answers first
//     with the file's own bytes and then with another column. Require the second.
//  4. Load for source output under a projecting plugin and a snapshot document,
//     and require the mapped text again.
//
// @evidence contracts/testing.md#behavioral-verification Calls LoadProgram and NewSession with forwarded `--runExternalCode`, requiring zero diagnostics and `name: string` in the mapped text, then TS2339 and `label: string` after Session.Apply of query.sql, then one closeProject request per opened project after Close.
// @evidence contracts/testing.md#independent-expectations The mapper's output is a fixed function of the fixture's column name, so `name: string`, `label: string` and the TS2339 read of `name` follow from the fixture rather than from compiler output.
// @evidence contracts/testing.md#distinguishing-cases A host without the mapper project loads query.sql empty and fails step 1; a session host that drops the project fails the remap in step 2; a Close that keeps the mapper fails the closing count of step 2; a mapped file taken from another Program fails step 3; a projection admitted beside a mapper reads query.sql unmapped and fails step 4.
// @evidence contracts/testing.md#execution-ownership The owning driver unit loads in-process Programs over a private temporary project and answers for its own mapper; it closes every Program and Session it opens.
func TestLoadProgramRunsContentMappersUnderRunExternalCode(t *testing.T) {
  runAlone(t)
  root := writeContentMapperProject(t)
  log := serveContentMapper()
  options := driver.LoadProgramOptions{ForceEmit: true, TsgoArgs: []string{"--runExternalCode"}, StartContentMapper: log.Start}

  program, diags, err := driver.LoadProgram(root, "tsconfig.json", options)
  if err != nil {
    t.Fatal(err)
  }
  if len(diags) != 0 {
    t.Fatalf("unexpected config diagnostics: %#v", diags)
  }
  t.Cleanup(func() {
    if err := program.Close(); err != nil {
      t.Error(err)
    }
  })
  dependencies := program.TransformDependenciesFor(root)
  for _, file := range []string{"index.ts", "query.sql"} {
    inputs := dependencies.Dependencies[file]
    if len(inputs) != 1 {
      t.Fatalf("static mapper manifest missing from %s: %#v", file, inputs)
    }
    input := filepath.FromSlash(inputs[0])
    if !filepath.IsAbs(input) {
      input = filepath.Join(root, input)
    }
    actual, err := os.Stat(input)
    if err != nil {
      t.Fatal(err)
    }
    expected, err := os.Stat(filepath.Join(root, "node_modules", "sql-mapper", "package.json"))
    if err != nil {
      t.Fatal(err)
    }
    if !os.SameFile(actual, expected) {
      t.Fatalf("wrong mapper manifest: %s", input)
    }
  }
  if diagnostics := program.Diagnostics(); driver.CountErrors(diagnostics) != 0 {
    t.Fatalf("the mapped module did not type-check: %#v", diagnostics)
  }
  if file := program.SourceFile(filepath.Join(root, "query.sql")); file == nil || !strings.Contains(file.Text(), "name: string") {
    t.Fatalf("query.sql was not mapped: %#v", file)
  }
  if failure := driver.NewTransformGraph(program, root).InputProofFailures["index.ts"]; failure != "" {
    t.Errorf("the unchanged import of query.sql was resolved differently: %s", failure)
  }
  if err := program.Close(); err != nil {
    t.Fatal(err)
  }

  session, diags, err := driver.NewSession(root, "tsconfig.json", options)
  if err != nil {
    t.Fatal(err)
  }
  t.Cleanup(func() {
    if err := session.Close(); err != nil {
      t.Error(err)
    }
  })
  if len(diags) != 0 {
    t.Fatalf("unexpected session diagnostics: %#v", diags)
  }
  session.Apply(filepath.Join(root, "query.sql"), "label\n")
  text, ok := session.SourceText(filepath.Join(root, "query.sql"))
  if !ok || !strings.Contains(text, "label: string") {
    t.Fatalf("the edited query.sql was not remapped: %q", text)
  }
  missing := false
  for _, diagnostic := range session.Program().Diagnostics() {
    if diagnostic.Code == 2339 {
      missing = true
    }
  }
  if !missing {
    t.Fatalf("index.ts still reads query.name after the column became label: %#v", session.Program().Diagnostics())
  }
  if err := session.Close(); err != nil {
    t.Fatal(err)
  }

  // One mapper process each for the Program and the session, started as the
  // package declares it and in the package's own directory.
  starts := log.Starts()
  if len(starts) != 2 || starts[0] != starts[1] || !strings.HasSuffix(filepath.ToSlash(starts[0]), "/node_modules/sql-mapper: mapper") {
    t.Fatalf("mapper processes started: %q", starts)
  }
  if opened, closed := log.Count("openProject"), log.Count("closeProject"); opened != 2 || closed != opened {
    t.Fatalf("the Program and the session opened %d mapper projects and closed %d, want 2 of each: %s", opened, closed, log.Methods())
  }

  // Both ways to take a parsed file compare its text with the file on disk. A
  // mapper that answers with that very text has still answered for one load only.
  writeProjectFile(t, root, "query.sql", contentmapper.Query("name", "string"))
  column := "name"
  changing := contentmapper.Serve(contentmapper.Mapper{Transform: func(string, string) string {
    return contentmapper.Query(column, "string")
  }})
  borrowing := options
  borrowing.StartContentMapper = changing.Start
  borrowing.ParsedFiles = shimcompiler.NewParsedFileCache()
  for _, next := range []string{"name", "label"} {
    column = next
    mapped, diags, err := driver.LoadProgram(root, "tsconfig.json", borrowing)
    if err != nil || len(diags) != 0 {
      t.Fatalf("load of column %s: %v %#v", next, err, diags)
    }
    defer mapped.Close()
    if file := mapped.SourceFile(filepath.Join(root, "query.sql")); file == nil || !strings.Contains(file.Text(), next+": string") {
      t.Fatalf("a later load took an earlier mapper's answer for %s: %#v", next, file)
    }
    borrowing.LendFrom = mapped
  }
  writeProjectFile(t, root, "query.sql", "name\n")

  // A source projection reads through a host of its own, which maps nothing.
  snapshot := filepath.Join(t.TempDir(), "inputs.json")
  if err := os.WriteFile(snapshot, []byte(`{"version":1,"id":"mapper","reads":{},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`), 0o644); err != nil {
    t.Fatal(err)
  }
  t.Setenv("TTSC_COMPILATION_SNAPSHOT", snapshot)
  options.SourceOutput = true
  options.LinkedPlugins = linkedPlugins(exportProjectionPlugin{func(*shimast.SourceFile) {}})
  projected, diags, err := driver.LoadProgram(root, "tsconfig.json", options)
  if err != nil || len(diags) != 0 {
    t.Fatalf("load under a projecting plugin: %v %#v", err, diags)
  }
  defer projected.Close()
  if file := projected.SourceFile(filepath.Join(root, "query.sql")); file == nil || !strings.Contains(file.Text(), "name: string") {
    t.Fatalf("a projecting plugin turned the mapper off: %#v", file)
  }
}
