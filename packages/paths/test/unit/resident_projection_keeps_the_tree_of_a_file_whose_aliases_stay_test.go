package paths_test

import (
  "fmt"
  "path/filepath"
  "reflect"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"

  _ "github.com/samchon/ttsc/packages/paths/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver"

  shared "github.com/samchon/ttsc/packages/paths/test/internal/shared"
)

// TestResidentProjectionKeepsTheTreeOfAFileWhoseAliasesStay verifies which files
// a resident host gets a new tree for after an edit.
//
// The host prints, maps and hashes a file again when its tree is another one, so
// a new tree for each file with an alias made every edit cost the whole project
// (samchon/ttsc#2805). A tree kept too long prints an alias that leads elsewhere
// by now.
//
//  1. Project one Program whose files import through an alias, require through it, or do neither.
//  2. Edit the body of one file, and require a new tree for that file alone.
//  3. Declare a global require of the project's own and withdraw it, and require a new tree for the file that calls it each time.
//  4. Bring the target of a required alias into the Program and take it out again, and require the same.
//
// @evidence contracts/testing.md#behavioral-verification Session.AdvanceContent moves a loaded Program over edited files, and the linked paths plugin projects each generation. Trees are compared by identity and by their printed text.
// @evidence contracts/testing.md#independent-expectations The replaced files and the printed specifiers of each step are literals that follow from the edit, the members of the Program and TypeScript's scope rules.
// @evidence contracts/testing.md#distinguishing-cases A body edit leaves every alias alone. A global declaration and a new member each change a require call without touching its file, while the import beside them stays. The withdrawn edit returns the authored text, which a rewrite that only adds would miss.
// @evidence contracts/testing.md#execution-ownership This named test/unit entry joins the shared utility Go process with one noLib Program over a t-owned project on disk, because AdvanceContent reads the real disk. It starts no process.
func TestResidentProjectionKeepsTheTreeOfAFileWhoseAliasesStay(t *testing.T) {
  const (
    alias = `import { value } from "@/value"; `
    other = `declare const other: number;`
  )
  root := shared.SeedProject(t, map[string]string{
    "tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"CommonJS","moduleResolution":"Bundler","noLib":true,"types":[],"paths":{"@/*":["./src/lib/*"]},"outDir":"dist","rootDir":"src"},"files":["src/edited.ts","src/scope.ts","src/user.ts","src/loader.ts","src/plain.ts"]}`,
    // The compiler follows no require call of a TypeScript file, so lazy.ts is
    // no member of the Program until something imports it.
    "src/lib/lazy.ts":  `export const lazy = 1;`,
    "src/lib/value.ts": `export const value = 1;`,
    "src/edited.ts":    alias + `export const edited = value;`,
    "src/scope.ts":     other,
    "src/user.ts":      alias + `export const user = value;`,
    "src/loader.ts":    `export const loaded = [require("@/value"), require("@/lazy")];`,
    "src/plain.ts":     `export const plain = 1;`,
  })
  documents := t.TempDir()
  document := func(id string) string {
    file := filepath.Join(documents, id+".json")
    writeFile(t, file, `{"version":1,"id":"`+id+`","reads":{},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`)
    return file
  }
  t.Setenv(driver.LinkedPluginsEnv, pathsManifest(t))
  t.Setenv("TTSC_COMPILATION_SNAPSHOT_PUBLISH", "0")
  t.Setenv("TTSC_COMPILATION_SNAPSHOT", document("load"))
  overlay := driver.NewOverlayFS(driver.DefaultFS())
  program, diagnostics, err := driver.LoadProgram(root, filepath.Join(root, "tsconfig.json"), driver.LoadProgramOptions{FS: overlay, SourceOutput: true, IncrementalDiagnostics: true})
  if err != nil || len(diagnostics) != 0 || program == nil {
    t.Fatalf("load: program=%v diagnostics=%v error=%v", program != nil, diagnostics, err)
  }
  session := driver.NewSessionFromProgram(root, overlay, program)
  t.Cleanup(func() { _ = session.Close() })

  trees := map[string]*shimast.SourceFile{}
  // project projects the current generation and names the files whose tree is
  // not the one of the generation before.
  project := func() []string {
    t.Helper()
    if err := program.ApplyLinkedPlugins(); err != nil {
      t.Fatal(err)
    }
    replaced := []string{}
    current := map[string]*shimast.SourceFile{}
    for _, file := range program.SourceFiles() {
      name := filepath.Base(string(file.FileName()))
      current[name] = file
      if trees[name] != file {
        replaced = append(replaced, name)
      }
    }
    trees = current
    slices.Sort(replaced)
    return replaced
  }

  const value, lazy = `"./lib/value.js"`, `"./lib/lazy.js"`
  for index, step := range []struct {
    label    string
    edited   string
    text     string
    replaced []string
    loader   []string
  }{
    {"the load", "", "", []string{"edited.ts", "loader.ts", "plain.ts", "scope.ts", "user.ts", "value.ts"}, []string{value, `"@/lazy"`}},
    {"a body edit", "edited.ts", alias + `export const edited = value + 1;`, []string{"edited.ts"}, []string{value, `"@/lazy"`}},
    {"a require of the project's own", "scope.ts", `function require(id: string) { return id; }`, []string{"loader.ts", "scope.ts"}, []string{`"@/value"`, `"@/lazy"`}},
    {"no such require again", "scope.ts", other, []string{"loader.ts", "scope.ts"}, []string{value, `"@/lazy"`}},
    {"a new member", "edited.ts", alias + `import { lazy } from "./lib/lazy"; export const edited = value + lazy;`, []string{"edited.ts", "lazy.ts", "loader.ts"}, []string{value, lazy}},
    {"no such member again", "edited.ts", alias + `export const edited = value;`, []string{"edited.ts", "loader.ts"}, []string{value, `"@/lazy"`}},
  } {
    if step.edited != "" {
      path := filepath.Join(root, "src", step.edited)
      writeFile(t, path, step.text)
      if _, _, _, reads, ok := session.AdvanceContent([]string{path}, document(fmt.Sprintf("edit%d", index))); !ok || reads != 1 {
        t.Fatalf("%s: accepted %t with %d reads", step.label, ok, reads)
      }
    }
    if replaced := project(); !reflect.DeepEqual(replaced, step.replaced) {
      t.Errorf("%s: new trees for %v, want %v", step.label, replaced, step.replaced)
    }
    for name, specifiers := range map[string][]string{"edited.ts": {value}, "user.ts": {value}, "loader.ts": step.loader} {
      text := shimprinter.EmitSourceFile(shimprinter.NewPrinter(shimprinter.PrinterOptions{}, shimprinter.PrintHandlers{}, nil), trees[name])
      for _, specifier := range specifiers {
        if !strings.Contains(text, specifier) {
          t.Errorf("%s: %s must name %s:\n%s", step.label, name, specifier, text)
        }
      }
    }
  }
}
