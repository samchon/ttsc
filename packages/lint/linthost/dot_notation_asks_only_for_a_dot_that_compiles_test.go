package linthost

import (
  "slices"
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
interface Known { free: string; line2: string }
declare const vault: Vault, written: Vault;
declare const loose: Loose, mixed: Mixed, pattern: Pattern, plain: Known;
declare const both: Loose | Known, maybe: Loose | undefined, anything: any;
vault["code"]; vault["door"]; vault["#code"]; vault["open"]; vault["level"];
written["level"] = 2;
loose["free"]; mixed["known"]; mixed["other"]; pattern["data_id"]; pattern["id"];
both["free"]; maybe?.["free"]; anything["free"]; plain["free"]; plain["line2"]; plain["late"];
export {};
`
  always := []string{
    `this["code"]`, `other["door"]`, `this["door"]`, `vault["open"]`, `vault["level"]`,
    `mixed["known"]`, `both["free"]`, `anything["free"]`, `plain["free"]`, `plain["line2"]`, `script["late"]`,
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
