package compiler_test

import (
  "maps"
  "regexp"
  "slices"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationNamesWhereAnImportWouldAppear verifies a held Program
// says where the compiler looks for what it could not resolve, as a traced run
// of tsc over the same disk does.
//
// A watch asks this after a build that left an import unresolved. Without the
// answer it starts the whole compiler beside the host that holds the Program
// already (samchon/ttsc#2895).
//
//  1. Leave imports, a type reference, a path reference and a `files` entry
//     without a file, and one import at a JavaScript file: the sections of
//     those imports are the ones tsc traces, and the references are named with
//     its errors. A listing leaves the error of the path reference out.
//  2. Write one of the missing files without a build: it is named as found, and
//     so is nothing that the Program holds.
//  3. Update the Program in place and ask again, then resolve everything: the
//     answer follows the held Program, and in the end it is empty.
//  4. Remove without a build each file an import ended at that the Program does not
//     load: a JavaScript file, a `.tsx` without `jsx` and the declarations of an
//     arbitrary extension. Its place is named as missing and the file as one that
//     moved the import. After a build without it, the file is named no more. A
//     `.json` without `resolveJsonModule` is never looked for, so removing it
//     changes nothing.
//  5. Ask before the first compile and under a config that is gone: nothing is
//     known.
//
// @evidence contracts/testing.md#behavioral-verification The actual resident compile holds the Program, and upstream's command traces the same in-memory disk.
// @evidence contracts/testing.md#independent-expectations The expected lines are those upstream's own command prints for the unresolved imports.
// @evidence contracts/testing.md#distinguishing-cases A relative import, a package, a package without declarations, a type reference, a path reference, a `files` entry, a file found meanwhile, each kind of file lost meanwhile, one the compiler never looks for, an update and an unknown Program.
// @evidence contracts/testing.md#execution-ownership Go unit over an in-memory disk; no process starts.
func TestResidentCompilationNamesWhereAnImportWouldAppear(t *testing.T) {
  project := newResidentProject(t, nil)
  if _, known := project.host.UnresolvedLookups(); known {
    t.Error("a host that compiled nothing answers")
  }
  const config = "/project/tsconfig.json"
  project.disk.write(config, `{"compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler","rootDir":"src","outDir":"dist","strict":true,"resolveJsonModule":false},"files":["src/library.d.ts","src/main.ts","src/entry.ts"]}`)
  project.disk.write("/project/node_modules/untyped/package.json", `{"name":"untyped","version":"1.0.0","main":"index.js"}`)
  project.disk.write("/project/node_modules/untyped/index.js", "module.exports = 1;\n")
  const main = "/project/src/main.ts"
  source := strings.Join([]string{
    `/// <reference path="./referenced.ts" />`,
    `/// <reference types="ambient" />`,
    `import "./held";`,
    `import { later } from "./later";`,
    `import { absent } from "absent/part";`,
    `import untyped from "untyped";`,
    `import { view } from "./view";`,
    `import sheet from "./sheet.css";`,
    `import data from "./data.json";`,
    `export const all = [later, absent, untyped, view, sheet, data];`,
    ``,
  }, "\n")
  project.disk.write(main, source)
  project.disk.write("/project/src/view.tsx", "export const view = 1;\n")
  project.disk.write("/project/src/sheet.d.css.ts", "declare const sheet: 1;\nexport default sheet;\n")
  project.disk.write("/project/src/data.json", "{}\n")
  project.disk.write("/project/src/held.ts", "export {};\n")

  // expect compares the answer with a traced run over the present disk.
  expect := func(name string, found ...string) {
    t.Helper()
    lookups, known := project.host.UnresolvedLookups()
    if !known {
      t.Fatalf("%s: a held Program does not answer", name)
    }
    if !slices.Equal(lookups.Files, found) && len(lookups.Files)+len(found) != 0 {
      t.Errorf("%s: found %v, want %v", name, lookups.Files, found)
    }
    _, traced := project.tsc(project.disk, append(slices.Clone(project.options.Args), "--listFilesOnly", "--pretty", "false", "--traceResolution"))
    own, want := unresolvedSections(strings.Join(lookups.Lines, "\n")), unresolvedSections(traced)
    if len(found) == 0 && !maps.Equal(own, want) {
      t.Errorf("%s: places\n%v\nwant\n%v", name, slices.Sorted(maps.Keys(own)), slices.Sorted(maps.Keys(want)))
    }
  }
  project.host.Compile(ResidentChange{})
  expect("first")
  lookups, _ := project.host.UnresolvedLookups()
  text := strings.Join(lookups.Lines, "\n")
  for _, line := range []string{
    "File '/project/src/later.ts' does not exist.",
    "Module name 'untyped' was successfully resolved to '/project/node_modules/untyped/index.js'",
    "Module name './view' was successfully resolved to '/project/src/view.tsx'",
    "Module name './sheet.css' was successfully resolved to '/project/src/sheet.d.css.ts'",
    "Module name './data.json' was not resolved.",
    "Type reference directive 'ambient' was not resolved.",
    "/project/src/main.ts(1,22): error TS6053: File './referenced.ts' not found.",
    "error TS6053: File '/project/src/entry.ts' not found.",
  } {
    if !strings.Contains(text, line) {
      t.Errorf("the answer lacks %q:\n%s", line, text)
    }
  }
  if strings.Contains(text, "'./held'") {
    t.Errorf("a resolved import is traced:\n%s", text)
  }

  project.disk.write("/project/src/later.ts", "export const later = 1;\n")
  expect("found meanwhile", "/project/src/later.ts")
  project.host.Compile(ResidentChange{Invalidate: true})
  expect("loaded again")
  project.disk.write(main, source+"export const more = 1;\n")
  if result := project.host.Compile(ResidentChange{Complete: true, Paths: []string{main}}); result.Loaded {
    t.Fatal("the edit loaded the Program")
  }
  expect("updated in place")
  for _, file := range []string{
    "/project/node_modules/untyped/index.js",
    "/project/src/view.tsx",
    "/project/src/sheet.d.css.ts",
  } {
    delete(project.disk.files, file)
    expect("lost meanwhile: "+file, file)
    if lookups, _ := project.host.UnresolvedLookups(); !slices.Contains(lookups.Lines, "File '"+file+"' does not exist.") {
      t.Errorf("the lost file is not named:\n%s", strings.Join(lookups.Lines, "\n"))
    }
    project.host.Compile(ResidentChange{Invalidate: true})
    expect("built without " + file)
  }
  delete(project.disk.files, "/project/src/data.json")
  expect("without a file nothing looks for")

  project.disk.write(main, "import \"./held\";\n")
  project.disk.write("/project/src/entry.ts", "export {};\n")
  project.host.Compile(ResidentChange{Invalidate: true})
  expect("resolved")
  if lookups, _ := project.host.UnresolvedLookups(); len(lookups.Lines) != 0 {
    t.Errorf("nothing is missing, and the answer is %v", lookups.Lines)
  }
  delete(project.disk.files, config)
  project.host.Compile(ResidentChange{Complete: true, Paths: []string{config}})
  if _, known := project.host.UnresolvedLookups(); known {
    t.Error("the Program of a config that is gone still answers")
  }
}

// unresolvedSections are the steps tsc traces for each import that ends without
// a file the Program loads. An answer of a cache counts as the lookup it repeats.
func unresolvedSections(trace string) map[string]bool {
  sections := map[string]bool{}
  var section []string
  for line := range strings.Lines(trace) {
    line = strings.TrimSpace(line)
    if strings.HasPrefix(line, "======== Resolving ") {
      section = nil
    }
    section = append(section, strings.Replace(line, " according to earlier cached lookups", "", 1))
    if unloadedEnd.MatchString(line) {
      for _, step := range section {
        if place := missingPlace.FindString(step); place != "" {
          sections[section[0]+" "+place] = true
        }
      }
    }
  }
  return sections
}

var (
  missingPlace = regexp.MustCompile(`^(?:File|Directory) '.+' (?:does not exist|exists - use it).*`)
  unloadedEnd  = regexp.MustCompile(`^=+ .+ was (?:not resolved\.|successfully resolved to '[^']+(?:\.js|\.tsx|\.d\.css\.ts)')`)
)
