package linthost

import (
  "encoding/json"
  "fmt"
  "maps"
  "testing"
)

// TestTypeSpecifiersAgreeWithUpstream verifies that every rule with specifiers
// finds a type by the name, the pattern and the place that typescript-eslint
// finds it by, and refuses a specifier that names nothing.
//
// A string between slashes used to be a name that no type has, and a package was
// the folder it is installed in, so the option did nothing without a word.
//
//  1. Give one value a type of the project, of an alias or a nested folder of a
//     package, of DefinitelyTyped, of a `declare module` block or of the library.
//  2. Discard the value and spread it, and run the rule of each with one specifier.
//  3. Require silence exactly where the specifier names the type.
//  4. Require an error for each malformed specifier.
//
// @evidence contracts/testing.md#behavioral-verification The production cycle runs both rules over a loaded Program with each specifier, and their findings are counted.
// @evidence contracts/testing.md#independent-expectations The rows follow the specifier tests of typescript-eslint 8.77.0 and the rules of Node.js for package names.
// @evidence contracts/testing.md#distinguishing-cases Each name, flag, package and place that matches stands beside one that differs in that part alone.
// @evidence contracts/testing.md#execution-ownership Every row checks a project that exists in memory, in the lint Go process.
func TestTypeSpecifiersAgreeWithUpstream(t *testing.T) {
  rules := map[string]string{
    "typescript/no-floating-promises": "allowForKnownSafePromises",
    "typescript/no-misused-spread":    "allow",
  }
  files := map[string]string{
    "tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","strict":true,"types":[]},"files":["src/main.ts","src/ambient.d.ts"]}`,
    "package.json":  `{"name":"project"}`,
    "src/ambient.d.ts": `declare module "ambient" {
  export { Local as Renamed };
  export interface Own extends Promise<void> {}
  global {
    interface Global extends Promise<void> {}
  }
}
interface Local extends Promise<void> {}
`,
    "node_modules/alias/package.json":               `{"name":"@scope/real","types":"index.d.ts"}`,
    "node_modules/alias/index.d.ts":                 "export interface Packaged extends Promise<void> {}\n",
    "node_modules/alias/nested/package.json":        `{"type":"commonjs"}`,
    "node_modules/alias/nested/index.d.ts":          "export interface Nested extends Promise<void> {}\n",
    "node_modules/@types/scope__typed/package.json": `{"name":"@types/scope__typed","types":"index.d.ts"}`,
    "node_modules/@types/scope__typed/index.d.ts":   "export interface Typed extends Promise<void> {}\n",
  }
  // The name and the package of a specifier are written as in JSON.
  inPackage := func(name, owner string) string {
    return fmt.Sprintf(`{"from":"package","name":%s,"package":%s}`, name, owner)
  }
  for _, row := range []struct {
    subject, specifier string
    matches            bool
  }{
    {"Mine", `"Mine"`, true},
    {"Mine", `"/^mine$/i"`, true},
    {"Mine", `"/^mine$/"`, false},
    {"Mine", `"/ine/"`, true},
    {"Mine", `"/ine/y"`, false},
    {"Mine", `"/Mi/gy"`, true},
    {"Mine", `"/Mine"`, false},
    {"Mine", `{"from":"file","name":["Other","/^M/"]}`, true},
    {"Mine", `{"from":"file","name":"Mine","path":"src/main.ts"}`, true},
    {"Mine", `{"from":"file","name":"Mine","path":"src/ambient.d.ts"}`, false},
    {"Mine", `{"from":"lib","name":"Mine"}`, false},
    {"Mine", inPackage(`"Mine"`, `"project"`), false},
    {"Mine | Own", `{"from":"file","name":"/^(Mine|Own)$/g"}`, true},
    {"Mine | Own", `{"from":"file","name":"/^Mine$/g"}`, false},

    {"Packaged", inPackage(`"Packaged"`, `"@scope/real"`), true},
    {"Packaged", inPackage(`"/^Pack/"`, `"/^@scope\\/real$/"`), true},
    {"Packaged", inPackage(`"Packaged"`, `"@scope/real/index.d.ts"`), true},
    {"Packaged", inPackage(`"Packaged"`, `"@scope/rea"`), false},
    {"Packaged", inPackage(`"Packaged"`, `"/index/"`), false},
    {"Packaged", inPackage(`"Packaged"`, `"alias"`), false},
    {"Packaged", inPackage(`"Other"`, `"@scope/real"`), false},
    {"Packaged", `{"from":"file","name":"Packaged"}`, false},
    {"Nested", inPackage(`"Nested"`, `"@scope/real"`), true},
    {"Nested", inPackage(`"Nested"`, `"@scope/real/nested"`), true},
    {"Nested", inPackage(`"Nested"`, `"project"`), false},
    {"Typed", inPackage(`"Typed"`, `"@scope/typed"`), true},
    {"Typed", inPackage(`"Typed"`, `"@types/scope__typed"`), true},
    {"Typed", inPackage(`"Typed"`, `"/^@scope\\/typed$/"`), true},
    {"Typed", inPackage(`"Typed"`, `"typed"`), false},

    {"Own", inPackage(`"Own"`, `"ambient"`), true},
    {"Own", inPackage(`"Own"`, `"/^amb/"`), true},
    {"Own", inPackage(`"Own"`, `"other"`), false},
    {"Global", inPackage(`"Global"`, `"ambient"`), true},
    {"Global", inPackage(`"Global"`, `"global"`), false},
    // The block exports the type. Upstream looks for that by a name alone.
    {"Local", inPackage(`"Local"`, `"ambient"`), true},
    {"Local", inPackage(`"Local"`, `"/^ambient$/"`), false},
    {"Mine", inPackage(`"Mine"`, `"ambient"`), false},

    {"Promise<void>", `{"from":"lib","name":"/^Prom/"}`, true},
    {"Promise<void>", `{"from":"file","name":"Promise"}`, false},
    {"Promise<void>", inPackage(`"Promise"`, `"typescript"`), false},
  } {
    project := maps.Clone(files)
    project["src/main.ts"] = `import type { Own } from "ambient";
import type { Packaged } from "alias";
import type { Nested } from "alias/nested";
import type { Typed } from "@scope/typed";
interface Mine extends Promise<void> {}
declare const value: ` + row.subject + `;
value;
({ ...value });
`
    want := 1
    if row.matches {
      want = 0
    }
    for rule, option := range rules {
      engine, err := newRuleSnapshotEngine(rule, json.RawMessage(`{"`+option+`":[`+row.specifier+`]}`))
      if err != nil {
        t.Errorf("%s with %s: %v", rule, row.specifier, err)
        continue
      }
      program, diagnostics, err := loadMemoryProgram(t, memoryProjectRoot(t), maps.Clone(project), loadProgramOptions{forceNoEmit: true})
      if err != nil || len(diagnostics) != 0 || program == nil {
        t.Fatalf("load: diagnostics %v, error %v", diagnostics, err)
      }
      if findings := program.runLintCycle(engine); len(findings) != want {
        t.Errorf("%s with %s reports %d times on %s, want %d", rule, row.specifier, len(findings), row.subject, want)
      }
      program.close()
    }
  }

  for rule, option := range rules {
    for _, specifier := range []string{
      `"/(/"`, `"/a/uv"`, `"/a/gg"`, `5`, `null`,
      `{"from":"package","name":"A"}`,
      inPackage(`"A"`, `"/[/"`),
      `{"from":"lib","name":"A","package":"b"}`,
      `{"from":"lib","name":"A","path":"a.ts"}`,
      `{"from":"file","name":[]}`,
      `{"from":"file","name":["A","A"]}`,
      `{"from":"file","name":["A",null]}`,
      `{"from":"file","name":"A","kind":"type"}`,
    } {
      if _, err := newRuleSnapshotEngine(rule, json.RawMessage(`{"`+option+`":[`+specifier+`]}`)); err == nil {
        t.Errorf("%s must refuse the specifier %s", rule, specifier)
      }
    }
  }
}
