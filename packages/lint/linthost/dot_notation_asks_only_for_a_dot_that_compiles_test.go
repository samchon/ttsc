package linthost

import (
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestDotNotationAsksOnlyForADotThatCompiles verifies the rule leaves brackets
// alone where the compiler rejects the dot (samchon/ttsc#2966).
//
// Brackets are the way to a private member from outside, and to a key of an
// index signature under `noPropertyAccessFromIndexSignature`. The rule judged
// the text of the key alone, so its fix broke the build there.
//
//  1. Write one access of each kind, and one of a late key in JavaScript.
//  2. Load the files with the option and without it.
//  3. Compare the texts that the rule reports.
//
// @evidence contracts/testing.md#behavioral-verification A lint cycle over a loaded Program runs the registered rule with the types and the options of that Program.
// @evidence contracts/testing.md#independent-expectations Each access stands in a list by what TypeScript documents for its dot: TS2341 and TS2445 for a member out of reach, TS4111 for an index signature, TS2339 for a missing key.
// @evidence contracts/testing.md#distinguishing-cases A private and a protected member stand inside and outside their classes, a getter beside its private setter, a declared key beside an index signature, and a union, a pattern key, an optional chain and any beside the plain index signature.
// @evidence contracts/testing.md#execution-ownership The Programs hold texts in memory; no command or project folder takes part.
func TestDotNotationAsksOnlyForADotThatCompiles(t *testing.T) {
  runBesideOthers(t)

  const source = `
class Vault {
  private code = 1;
  protected door = 2;
  open = 3;
  get level(): number { return 1; }
  private set level(next: number) { next; }
  inside(other: Vault) { this["code"]; other["door"]; }
}
class Safe extends Vault {
  below(base: Vault) { this["door"]; base["door"]; }
}
interface Loose { [key: string]: string }
interface Mixed { known: string; [key: string]: string }
interface Pattern { [key: ` + "`data_${string}`" + `]: string }
interface Known { free: string }
declare const vault: Vault, written: Vault;
declare const loose: Loose, mixed: Mixed, pattern: Pattern, plain: Known;
declare const both: Loose | Known, maybe: Loose | undefined, anything: any;
vault["code"]; vault["door"]; vault["#code"]; vault["open"]; vault["level"];
written["level"] = 2;
loose["free"]; mixed["known"]; mixed["other"]; pattern["data_id"]; pattern["id"];
both["free"]; maybe?.["free"]; anything["free"]; plain["free"]; plain["late"];
export {};
`
  always := []string{
    `this["code"]`, `other["door"]`, `this["door"]`, `vault["open"]`, `vault["level"]`,
    `mixed["known"]`, `both["free"]`, `anything["free"]`, `plain["free"]`, `script["late"]`,
  }
  fromIndexSignature := []string{`loose["free"]`, `mixed["other"]`, `pattern["data_id"]`, `maybe?.["free"]`}
  for _, row := range []struct {
    option string
    want   []string
  }{
    {"false", slices.Concat(always, fromIndexSignature)},
    {"true", slices.Clone(always)},
  } {
    engine, err := newRuleSnapshotEngine("dot-notation", nil)
    if err != nil {
      t.Fatal(err)
    }
    program, diagnostics, err := loadMemoryProgram(t, memoryProjectRoot(t), map[string]string{
      "tsconfig.json": `{"compilerOptions":{"noPropertyAccessFromIndexSignature":` + row.option + `,"strict":true,"allowJs":true,"noEmit":true,"target":"ES2022","types":[]},"files":["a.ts","b.js"]}`,
      "a.ts":          source,
      "b.js":          "const script = {};\nscript[\"late\"];\nexport {};\n",
    }, loadProgramOptions{forceNoEmit: true, needsRuleChecker: engine.needsStandalone})
    if err != nil || len(diagnostics) != 0 || program == nil {
      t.Fatalf("option %s: load: diagnostics %v, error %v", row.option, diagnostics, err)
    }
    var got []string
    for _, finding := range program.runLintCycle(engine) {
      got = append(got, finding.File.Text()[finding.Pos:finding.End])
    }
    program.close()
    slices.Sort(got)
    slices.Sort(row.want)
    if !slices.Equal(got, row.want) {
      t.Errorf("option %s reports %q, want %q", row.option, got, row.want)
    }
  }
}

// TestDotNotationFollowsTheOptionAndTheTypesOfAnotherFile verifies a resident
// check judges an unchanged file again when its answer moves elsewhere
// (samchon/ttsc#2966).
//
// The finding depends on a compiler option and on declarations of other files.
// Neither shows in the text of the reported file, so a result kept by that text
// alone would outlive both.
//
//  1. Check a file that reads a member and an index signature in brackets.
//  2. Turn the option on, make the member private, and turn the option off.
//  3. Require the count of findings after each step, and a cold check's reply.
//
// @evidence contracts/testing.md#behavioral-verification Real check-serve cycles answer an edit of the configuration and of an imported file; each reply is what an editor or a watch shows.
// @evidence contracts/testing.md#independent-expectations Each count follows from what TypeScript accepts behind a dot, and every reply is compared with a cold check.
// @evidence contracts/testing.md#distinguishing-cases The option turns on and off, and the member turns private under the same option; each step moves one of the two findings.
// @evidence contracts/testing.md#execution-ownership In-process resident state over one temporary project; no native binary starts.
func TestDotNotationFollowsTheOptionAndTheTypesOfAnotherFile(t *testing.T) {
  runBesideOthers(t)

  root := t.TempDir()
  config := func(option string) string {
    return `{"compilerOptions":{"noPropertyAccessFromIndexSignature":` + option + `,"checkers":1,"skipDefaultLibCheck":true,"target":"ES2022","lib":["ES2022"],"module":"ESNext","moduleResolution":"Bundler","strict":true,"noEmit":true,"types":[]},"include":["src"]}`
  }
  box := func(modifier string) string {
    return "export class Box { " + modifier + " open = 1; }\nexport const loose: { [key: string]: string } = {};\n"
  }
  tsconfig, provider := filepath.Join(root, "tsconfig.json"), filepath.Join(root, "src", "box.ts")
  writeFile(t, tsconfig, config("false"))
  writeFile(t, provider, box("public"))
  writeFile(t, filepath.Join(root, "src", "user.ts"), "import { Box, loose } from \"./box\";\nexport const open = new Box()[\"open\"];\nexport const free = loose[\"free\"];\n")
  resident := newResidentLint(t, root)
  writeFile(t, filepath.Join(root, "lint.config.json"), `{"rules":{"dot-notation":"error"}}`)

  for _, step := range []struct {
    name, path, text string
    want             int
  }{
    {name: "load", want: 2},
    {"the option turns on", tsconfig, config("true"), 1},
    {"the member turns private", provider, box("private"), 0},
    {"the option turns off", tsconfig, config("false"), 1},
  } {
    request := serveCheckRequest{}
    if step.path != "" {
      writeFile(t, step.path, step.text)
      request = serveCheckRequest{Changed: []string{step.path}, Invalidate: step.path == tsconfig}
    }
    resident.cycle(step.name, request)
    reply := resident.state.run(resident.base, resident.state.apply(serveCheckRequest{}))
    if got := strings.Count(reply.Stdout+reply.Stderr, "[dot-notation]"); got != step.want {
      t.Fatalf("%s: %d findings, want %d\n%s%s", step.name, got, step.want, reply.Stdout, reply.Stderr)
    }
  }
}
