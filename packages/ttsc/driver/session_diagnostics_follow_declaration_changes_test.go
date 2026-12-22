package driver

import "testing"

// TestSessionDiagnosticsFollowDeclarationChanges verifies a resident Session
// answers as a cold load after each kind of declaration change that upstream's
// invalidation decides wrongly or leaves to its caller, and still reuses results
// when the declarations stay the same (#2011, #2222).
//
//   - A consumer of a global has no edge to the file that declares it. TypeScript
//     7.0 lists every file for such a change and then discards the list.
//   - An unaffected file's diagnostics are copied with the locations they were
//     computed at. Lines added above a declaration, or a syntax error that comes
//     and goes, leave such a location on a replaced file.
//   - A barrel whose target moved keeps its text, so its importers were judged
//     unaffected.
//   - An `@internal` declaration under stripInternal is not in the declaration
//     text, although its importers see it.
//   - The report on an import without its extension suggests one from the files
//     on disk, while the import stays unresolved either way.
//   - A message names the file of a module type. A rename that changes only
//     letter case keeps the file's path key and text.
//
// The random-edit oracle meets these in combination. Here each one stands
// alone, so a failure names it.
//
//  1. Load each case's files and answer once.
//  2. Apply its edits one at a time. One that creates or deletes a file loads a
//     Program that borrows from the last, as a resident host does.
//  3. After each edit require a cold load's report on current files.
//  4. Require how many files the last answer checked.
//
// @evidence contracts/testing.md#behavioral-verification Real Session generations and LendFrom loads answer and are compared with cold loads, raw related locations and SourceFile identities included.
// @evidence contracts/testing.md#independent-expectations The cold load is the oracle. Each count is the edited files plus those that depend on the change, read from the fixture, or every file of the Program for a global change.
// @evidence contracts/testing.md#distinguishing-cases Global scripts and augmentations change, stay, and start or stop being global, also behind a syntax error; a declaration moves without a new signature, returns to one, or is internal; a barrel's target disappears, appears and resolves elsewhere; an import moves; a suggested extension disappears; a file changes only the case of its name.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over an in-memory disk with Sessions that each case closes; no native binary starts.
func TestSessionDiagnosticsFollowDeclarationChanges(t *testing.T) {
  t.Parallel()
  const (
    whole  = -1
    broken = "export const other: number = ;\n"
    text   = "export interface Foo {\n  a: string;\n}\n"
    number = "export interface Foo {\n  a: number;\n}\n"
    barrel = "export * from \"./provider\";\n"
  )
  globals := map[string]string{
    "src/globals.ts": "var shared: number = 1;\n",
    "src/augment.ts": "export {};\ndeclare global { interface Window2 { size: number } }\n",
    "src/reads.ts":   "export const text: string = shared;\nexport const size = (value: Window2): string => value.size;\n",
    "src/writes.ts":  "export const count: number = shared;\nexport const size = (value: Window2): number => value.size;\n",
    "src/missing.ts": "export const missing = added;\n",
    "src/other.ts":   "export const other: number = 1;\n",
  }
  direct := map[string]string{
    "src/provider.ts": text,
    "src/consumer.ts": "import type { Foo } from \"./provider\";\nexport const f: Foo = { a: \"a\" };\n",
    "src/other.ts":    "export const other: number = \"other\";\n",
  }
  behindBarrel := func(files map[string]string) map[string]string {
    files["src/mid.ts"] = barrel
    files["src/consumer.ts"] = "import type { Foo } from \"./mid\";\nexport const f: Foo = { a: \"a\" };\n"
    files["src/other.ts"] = "export const other: number = \"other\";\n"
    return files
  }
  // An edit with an empty text deletes its file.
  type edit struct{ name, text string }
  for _, c := range []struct {
    name    string
    config  string
    files   map[string]string
    edits   []edit
    checked int
    // renamed is the file the edit renames, on a disk that folds letter case.
    renamed string
  }{
    {name: "script comment", files: globals, edits: []edit{{"src/globals.ts", "// A comment.\nvar shared: number = 1;\n"}}, checked: 1},
    {name: "script type", files: globals, edits: []edit{{"src/globals.ts", "var shared: string = \"1\";\n"}}, checked: whole},
    {name: "augmentation comment", files: globals, edits: []edit{{"src/augment.ts", "// A comment.\nexport {};\ndeclare global { interface Window2 { size: number } }\n"}}, checked: 1},
    {name: "augmentation type", files: globals, edits: []edit{{"src/augment.ts", "export {};\ndeclare global { interface Window2 { size: string } }\n"}}, checked: whole},
    {name: "script becomes a module", files: globals, edits: []edit{{"src/globals.ts", "export var shared: number = 1;\n"}}, checked: whole},
    {name: "module becomes a script", files: globals, edits: []edit{{"src/other.ts", "var added: number = 1;\n"}}, checked: whole},
    {name: "script type behind a syntax error", files: globals, edits: []edit{
      {"src/other.ts", broken}, {"src/globals.ts", "var shared: string = \"1\";\n"}, {"src/other.ts", "export const other: number = 2;\n"},
    }, checked: whole},
    {name: "script leaves the global scope behind a syntax error", files: globals, edits: []edit{
      {"src/other.ts", broken}, {"src/globals.ts", "export var shared: number = 1;\n"}, {"src/globals.ts", "export var shared: number = 2;\n"}, {"src/other.ts", "export const other: number = 2;\n"},
    }, checked: whole},

    // The first edit is checked, which records the signature the later ones keep.
    {name: "declaration moves down its file", files: direct, edits: []edit{{"src/provider.ts", number}, {"src/provider.ts", "\n\n\n" + number}}, checked: 2},
    {name: "declaration returns after a syntax error", files: direct, edits: []edit{
      {"src/provider.ts", number}, {"src/provider.ts", "export interface Foo {\n  a: string\n"}, {"src/provider.ts", number},
    }, checked: 2},
    {name: "import moves", files: direct, edits: []edit{{"src/consumer.ts", "export const f: number = \"f\";\n"}}, checked: 1},
    {name: "internal declaration", config: `{"compilerOptions":{"strict":true,"noEmit":true,"stripInternal":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`, files: map[string]string{
      "src/value.ts":  "export const value = 1;\n/** @internal */\nexport const hidden: number = 1;\n",
      "src/reader.ts": "import { hidden } from \"./value\";\nexport const read: number = hidden;\n",
      "src/other.ts":  "export const other: number = \"other\";\n",
    }, edits: []edit{{"src/value.ts", "export const value = 1;\n/** @internal */\nexport const hidden: string = \"1\";\n"}}, checked: 2},

    {name: "barrel's target disappears", files: behindBarrel(map[string]string{"src/provider.ts": text}), edits: []edit{{"src/provider.ts", ""}}, checked: 2},
    {name: "barrel's target appears", files: behindBarrel(map[string]string{}), edits: []edit{{"src/provider.ts", number}}, checked: 3},
    {name: "barrel resolves elsewhere", files: behindBarrel(map[string]string{"src/provider.ts": text, "src/provider/index.ts": number}), edits: []edit{{"src/provider.ts", ""}}, checked: 2},
    {name: "suggested extension disappears", config: `{"compilerOptions":{"strict":true,"noEmit":true,"module":"nodenext","types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`, files: map[string]string{
      "package.json":    "{\"type\":\"module\"}\n",
      "src/provider.ts": text,
      "src/consumer.ts": "import type { Foo } from \"./provider\";\nexport type Bar = Foo;\n",
      "src/other.ts":    "export const other: number = \"other\";\n",
    }, edits: []edit{{"src/provider.ts", ""}}, checked: 1},
    {name: "file changes only the case of its name", renamed: "src/Value.ts", config: `{"compilerOptions":{"strict":true,"noEmit":true,"forceConsistentCasingInFileNames":false,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`, files: map[string]string{
      "src/Value.ts":  "export const value = 1;\n",
      "src/reader.ts": "import * as value from \"./value\";\nexport const read: number = value;\n",
      "src/other.ts":  "export const other: number = \"other\";\n",
    }, edits: []edit{{"src/value.ts", "export const value = 1;\n"}}, checked: whole},
  } {
    t.Run(c.name, func(t *testing.T) {
      t.Parallel()
      root := newMemoryProject(t)
      memoryDisk(root).folds = c.renamed != ""
      write := residentFixtureWriter(t, root)
      if c.config == "" {
        c.config = memoryConfig
      }
      write("tsconfig.json", c.config)
      for name, text := range c.files {
        write(name, text)
      }
      session := newIncrementalSession(t, root)
      defer func() { _ = session.Close() }()
      assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())
      for _, edit := range c.edits {
        path := root + "/" + edit.name
        if c.renamed != "" {
          memoryDisk(root).remove(root + "/" + c.renamed)
        }
        if edit.text == "" {
          memoryDisk(root).remove(path)
        } else {
          write(edit.name, edit.text)
        }
        if edit.text != "" && c.renamed == "" && session.Contains(path) {
          session.Apply(path, edit.text)
        } else {
          previous := session
          session = openResidentSession(t, root, LoadProgramOptions{
            ForceNoEmit: true, IncrementalDiagnostics: true, LendFrom: previous.Program(),
          })
          _ = previous.Close()
        }
        if !session.Program().IncrementalDiagnostics() {
          t.Fatalf("%s: the generation left the incremental path", edit.name)
        }
        assertMatchesCold(t, root, edit.name+": "+edit.text, session.Program(), session.Program().Diagnostics())
      }
      want := c.checked
      if want == whole {
        want = len(session.Program().TSProgram.SourceFiles())
      }
      if checked := session.Program().CheckedFiles(); checked != want {
        t.Fatalf("checked %d files, want %d", checked, want)
      }
    })
  }
}
