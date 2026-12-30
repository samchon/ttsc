package paths_test

import (
  "path/filepath"
  "reflect"
  "regexp"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  _ "github.com/samchon/ttsc/packages/paths/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver"

  shared "github.com/samchon/ttsc/packages/paths/test/internal/shared"
)

// TestLinkedProgramRewritesEveryAliasTheCompilerResolves verifies that an alias
// the compiler resolves never reaches the output, whatever its spelling and
// whatever its target is.
//
// A program type-checks through the compiler's resolution and runs through the
// rewritten specifier. A shape only the compiler understands is an import that
// checks and then fails at run time, so this case emits real JavaScript. An
// alias of a file without an output must stay as authored, because a rewritten
// one would name a file that nobody writes (#2381).
//
// 1. Load one project whose aliases name dotted stems, a `${configDir}` target, names that start with a slash or a dot, a hidden directory, a directory with a package.json, a directory beside a file of its name, a declaration file and a source of an installed package.
// 2. Apply the linked paths plugin and compare the ordered `require` specifiers of the emitted CommonJS with literal expectations.
// 3. Project the same sources for a resident printer and require the same TypeScript.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram, ApplyLinkedPlugins and EmitAllRaw run the real compiler and registered paths plugin, then the ordered require specifiers of main.js are compared whole. A lookup that strips a dotted suffix, appends a rooted target to the paths base, refuses "/@/" and ".x/" names, omits "./" before a hidden directory, skips a template literal or assumes index in a directory fails. The projected main.ts is a new tree that prints as the mutated one does.
// @evidence contracts/testing.md#independent-expectations The authored src layout and the rootDir src to outDir dist mapping fix every literal output. TypeScript's own rules supply the rest: extensions are appended to a whole dotted name, any name without a leading ./ or ../ may match a paths pattern, a package.json main names a directory's file, and a trailing separator names a directory. No paths helper computes an expectation, and the emitted text is not executed.
// @evidence contracts/testing.md#distinguishing-cases src/pkg holds an index.ts its package.json does not name, and src/both.ts sits beside src/both/index.ts, so an index or file guess gives another path. A dotted alias with no source behind it keeps its authored specifier, and so do a declaration file, named by a pattern and by an exact alias, and a TypeScript source below node_modules. All three lie inside rootDir, so only their missing output keeps them. Where the second of two targets has a source of the same name, an installed source or declaration before it keeps the alias, because it is another module, and a declaration of the project before it does not, because it only describes that source. A name only the second target has is rewritten to it. The two require calls have no recorded resolution, unlike the imports, and the second names an installed declaration that is no member of the Program. Case policy, pattern precedence and module syntax forms are owned by sibling cases.
// @evidence contracts/testing.md#execution-ownership This named test/unit entry joins the shared utility Go process with two noLib Programs on the default filesystem, a t-owned temporary project, t.Setenv-restored manifest and snapshot variables and checker leases released by Close. No native producer, installer or subprocess is involved.
func TestLinkedProgramRewritesEveryAliasTheCompilerResolves(t *testing.T) {
  root := shared.SeedProject(t, map[string]string{
    "tsconfig.json":                   `{"compilerOptions":{"target":"ES2022","module":"CommonJS","moduleResolution":"Bundler","noLib":true,"types":[],"paths":{"@/*":["${configDir}/src/*"],"@rel/*":["./src/*"],"/@/*":["./src/*"],".x/*":["./src/*"],"ambient":["./src/ambient.d.ts"],"installed":["./src/node_modules/foo/index.ts"],"@first/*":["./src/node_modules/foo/*","./src/later/*"],"@typed/*":["./src/types/*","./src/later/*"],"@declared/*":["./src/node_modules/bar/*","./src/later/*"],"@required/*":["./src/node_modules/baz/*","./src/later/*"]},"outDir":"dist","rootDir":"src"},"include":["src"]}`,
    "src/users/user.service.ts":       `export const service = 1;`,
    "src/plain.ts":                    `export const plain = 2;`,
    "src/.generated/client.ts":        `export const client = 3;`,
    "src/pkg/package.json":            `{"main":"./entry.js"}`,
    "src/pkg/entry.ts":                `export const entry = 4;`,
    "src/pkg/index.ts":                `export const index = 5;`,
    "src/both.ts":                     `export const both = "file";`,
    "src/both/index.ts":               `export const both = "directory";`,
    "src/ambient.d.ts":                `export declare const ambient: number;`,
    "src/node_modules/foo/index.ts":   `export const installed = 6;`,
    "src/node_modules/bar/index.d.ts": `export declare const declared: number;`,
    "src/node_modules/baz/index.d.ts": `export declare const required: number;`,
    "src/types/index.d.ts":            `export declare const typed: number;`,
    "src/later/index.ts":              `export const installed = 7, typed = 8, later = 9, declared = 11;`,
    "src/later/only.ts":               `export const only = 10;`,
    "src/main.ts": `import { service as dotted } from "@rel/users/user.service";
import { service as explicit } from "@rel/users/user.service.js";
import { service as rooted } from "@/users/user.service";
import { plain } from "@/plain";
import { missing } from "@rel/users/missing.service";
import { plain as slash } from "/@/plain";
import { plain as dot } from ".x/plain";
import { client } from "@/.generated/client";
import { entry } from "@/pkg";
import { both } from "@/both/";
import { ambient } from "@/ambient";
import { ambient as exact } from "ambient";
import { installed } from "installed";
import { installed as first } from "@first/index";
import { typed } from "@typed/index";
import { only } from "@typed/only";
import { declared } from "@declared/index";
export const value = [dotted, explicit, rooted, plain, missing, slash, dot, client, entry, both, ambient, exact, installed, first, typed, only, declared];
export const lazy = import(` + "`@/plain`" + `);
export const loaded = require("@rel/pkg");
export const required = require("@required/index");`,
  })
  t.Setenv(driver.LinkedPluginsEnv, `[{"name":"@ttsc/paths","stage":"transform","config":{"transform":"@ttsc/paths"}}]`)
  load := func(options driver.LoadProgramOptions) *driver.Program {
    t.Helper()
    prog, diagnostics, err := driver.LoadProgram(root, filepath.Join(root, "tsconfig.json"), options)
    if err != nil || len(diagnostics) != 0 || prog == nil {
      t.Fatalf("load: program=%v diagnostics=%v error=%v", prog != nil, diagnostics, err)
    }
    t.Cleanup(func() { _ = prog.Close() })
    if err := prog.ApplyLinkedPlugins(); err != nil {
      t.Fatal(err)
    }
    return prog
  }
  find := func(files []*shimast.SourceFile) *shimast.SourceFile {
    t.Helper()
    for _, file := range files {
      if filepath.Base(string(file.FileName())) == "main.ts" {
        return file
      }
    }
    t.Fatal("missing main.ts")
    return nil
  }
  render := func(file *shimast.SourceFile) string {
    return shimprinter.EmitSourceFile(shimprinter.NewPrinter(shimprinter.PrinterOptions{}, shimprinter.PrintHandlers{}, nil), file)
  }

  prog := load(driver.LoadProgramOptions{SingleThreaded: true, ForceEmit: true, TsgoArgs: []string{}})
  mutated := render(find(prog.SourceFiles()))
  written := map[string]string{}
  _, diagnostics, err := prog.EmitAllRaw(func(name shimtspath.RootedFilePath, contents string, _ *shimcompiler.WriteFileData) error {
    written[filepath.ToSlash(string(name))] = contents
    return nil
  })
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("emit: diagnostics=%v error=%v", diagnostics, err)
  }
  output, ok := written[filepath.ToSlash(filepath.Join(root, "dist/main.js"))]
  if !ok {
    t.Fatalf("missing emitted main.js: %v", written)
  }
  var got []string
  for _, match := range regexp.MustCompile("require\\([\"`]([^\"`]*)[\"`]\\)").FindAllStringSubmatch(output, -1) {
    got = append(got, match[1])
  }
  want := []string{
    "./users/user.service.js", "./users/user.service.js", "./users/user.service.js", "./plain.js", "@rel/users/missing.service",
    "./plain.js", "./plain.js", "./.generated/client.js", "./pkg/entry.js", "./both/index.js",
    "@/ambient", "ambient", "installed", "@first/index", "./later/index.js", "./later/only.js",
    "@declared/index", "./plain.js", "./pkg/entry.js", "@required/index",
  }
  if !reflect.DeepEqual(got, want) {
    t.Errorf("require specifiers: got %#v, want %#v in %s", got, want, output)
  }

  snapshot := filepath.Join(t.TempDir(), "snapshot.json")
  writeFile(t, snapshot, `{"version":1,"id":"unit","reads":{},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`)
  t.Setenv("TTSC_COMPILATION_SNAPSHOT", snapshot)
  resident := load(driver.LoadProgramOptions{SourceOutput: true, IncrementalDiagnostics: true})
  projected := find(resident.SourceFiles())
  if projected == find(resident.TSProgram.SourceFiles()) {
    t.Fatal("the resident load did not project main.ts")
  }
  if text := render(projected); text != mutated {
    t.Errorf("projected source:\n%s\nmutated source:\n%s", text, mutated)
  }
}
