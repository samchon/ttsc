package driver

import (
  "path/filepath"
  "testing"
)

// TestDeclarationShapeMovesOnlyWithWhatImportersSee verifies which edits change
// a file's declaration shape.
//
// The graph server compares the shape before and after an edit to decide whether
// the files that import it are stale. A shape that ignores a visible change
// leaves stale facts in the graph, and one that follows a private change rebuilds
// every importer for nothing.
//
//  1. Load the two versions of each file as two files of one Program, under
//     noEmit, declarationMap and stripInternal.
//  2. Require one shape for versions that differ only in what no importer sees.
//  3. Require two shapes for a visible type, an @internal member, a declaration
//     error and a file that has no declaration output of its own.
//
// @evidence contracts/testing.md#behavioral-verification Compares the digests a real Program returns for each pair of source versions.
// @evidence contracts/testing.md#independent-expectations Each row states from TypeScript's declaration rules whether an importer can see the difference; no expected digest is recorded.
// @evidence contracts/testing.md#distinguishing-cases Each row differs in one place: a function body, an unexported value, a comment inside a body, a written type, an inferred type, an @internal member, the place of a declaration error, and an ambient file's comment.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over an in-memory project; the Program is closed.
func TestDeclarationShapeMovesOnlyWithWhatImportersSee(t *testing.T) {
  t.Parallel()
  rows := []struct {
    name, extension, before, after string
    moves                          bool
  }{
    {"body", ".ts", "export function value(): number { return 1; }\n", "export function value(): number {\n  return 1 + 1;\n}\n", false},
    {"unexported", ".ts", "const hidden = 1;\nexport const shown: number = hidden;\n", "const hidden = 23;\nexport const shown: number = hidden;\n", false},
    {"comment", ".ts", "export function value(): number { return 1; }\n", "export function value(): number { /* one */ return 1; }\n", false},
    {"written", ".ts", "export function value(): number { return 1 as never; }\n", "export function value(): string { return 1 as never; }\n", true},
    {"inferred", ".ts", "export const value = { one: 1 };\n", "export const value = { one: \"1\" };\n", true},
    {"internal", ".ts", "/** @internal */\nexport const hidden: number = 1 as never;\nexport const shown = 1;\n", "/** @internal */\nexport const hidden: string = 1 as never;\nexport const shown = 1;\n", true},
    {"error", ".ts", "const a = 1;\nexport const value = class { private one = 1; };\n", "const aa = 1;\nexport const value = class { private one = 1; };\n", true},
    {"ambient", ".d.ts", "export declare const value: number;\n", "export declare const value: number; // one\n", true},
  }
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"declaration":true,"declarationMap":true,"stripInternal":true,"types":[],"lib":["es5"]},"include":["src"]}`)
  for _, row := range rows {
    write("src/"+row.name+"_before"+row.extension, row.before)
    write("src/"+row.name+"_after"+row.extension, row.after)
  }
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{ForceNoEmit: true, FS: residentDisk(root)})
  if err != nil || program == nil {
    t.Fatalf("load: %v %v", err, diagnostics)
  }
  defer program.Close()
  digest := func(name string) string {
    t.Helper()
    shape, err := program.DeclarationShapeDigest(program.SourceFile(filepath.Join(root, "src", name)))
    if err != nil || len(shape) != 64 {
      t.Fatalf("%s: shape %q, error %v", name, shape, err)
    }
    return shape
  }
  for _, row := range rows {
    before, after := digest(row.name+"_before"+row.extension), digest(row.name+"_after"+row.extension)
    if (before != after) != row.moves {
      t.Errorf("%s: shape moved = %v, want %v", row.name, before != after, row.moves)
    }
  }
  if shape, err := program.DeclarationShapeDigest(nil); err == nil || shape != "" {
    t.Errorf("no source file: shape %q, error %v", shape, err)
  }
  if shape, err := (*Program)(nil).DeclarationShapeDigest(nil); err == nil || shape != "" {
    t.Errorf("no Program: shape %q, error %v", shape, err)
  }
}
