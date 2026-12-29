package linthost

import (
  "encoding/json"
  "slices"
  "strings"
  "testing"
)

// TestNoFloatingPromisesMatchesSpecifiersByNameAndType verifies a listed call
// or Promise is found by its name, its type and the place of its declaration.
//
// A callee without a name has no symbol. Asking the checker for one ended the
// rule for the rest of the file.
//
//  1. Run the rule on each authored text with one set of options.
//  2. Compare the reported statements, in order.
//  3. Read the advice of the message when `void` is no escape.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on a checked Program with authored options and returns its findings.
// @evidence contracts/testing.md#independent-expectations The option documentation of typescript-eslint decides which declaration each specifier names. A called member is found by its key, a built-in type by no name and an unresolved type by the name in the text, as in version 0.41.2.
// @evidence contracts/testing.md#distinguishing-cases Each listed declaration stands beside one of another name, place or type.
// @evidence contracts/testing.md#execution-ownership Every row checks one text held in memory by the lint Go process.
func TestNoFloatingPromisesMatchesSpecifiersByNameAndType(t *testing.T) {
  for _, row := range []struct {
    options, source string
    want            []string
  }{
    {
      `{"allowForKnownSafeCalls":["run"]}`,
      "declare const api: { run(): Promise<void> }; declare const table: Record<string, () => Promise<void>>; declare const key: string; declare function load(): () => Promise<void>; api['run'](); api[`run`](); table['run'](); table[key](); load()(); (async () => {})();",
      []string{"table[key]();", "load()();", "(async () => {})();"},
    },
    {
      `{"allowForKnownSafeCalls":["load"]}`,
      "declare namespace Outer { function load(): Promise<void>; function save(): Promise<void>; } import quick = Outer.load; import slow = Outer.save; quick(); slow();",
      []string{"slow();"},
    },
    {
      // One specifier has to name each part of a union.
      `{"allowForKnownSafeCalls":["First","Third",{"from":"file","name":["First","Second"]}]}`,
      "interface First { (): Promise<void>; first: 1 } interface Second { (): Promise<void>; second: 1 } interface Third { (): Promise<void>; third: 1 } declare const a: First | Second; declare const b: First | Third; a(); b();",
      []string{"b();"},
    },
    {
      `{"allowForKnownSafePromises":["Marked"]}`,
      "interface Marked { marked: 1 } interface Other { other: 1 } declare const a: Promise<void> & Marked; declare const b: Promise<void> & Other; a; b;",
      []string{"b;"},
    },
    {
      // An intersection goes by its alias, in the place of the alias.
      `{"allowForKnownSafeCalls":[{"from":"file","name":"First"},{"from":"lib","name":"Second"}]}`,
      "type First = (() => Promise<void>) & { first: 1 }; type Second = (() => Promise<void>) & { second: 1 }; declare const a: First, b: Second; a(); b();",
      []string{"b();"},
    },
    {
      // A type built into the compiler has no name here, and a member without a
      // declaration is none of the library.
      `{"allowForKnownSafeCalls":["string",{"from":"lib","name":["string","run"]}]}`,
      "declare const load: (() => Promise<void>) & string; declare const table: { [key in 'run']: () => Promise<void> }; load(); table.run();",
      []string{"load();", "table.run();"},
    },
    {
      // A type that cannot be resolved keeps the name it is written by, and has
      // no place.
      `{"allowForKnownSafeCalls":["Missing",{"from":"file","name":"Absent"}]}`,
      "interface Kept extends Promise<void> { catch: Missing; then: Absent } declare const p: Kept; p.catch(); p.then();",
      []string{"p.then();"},
    },
    {
      `{"allowForKnownSafeCalls":[{"from":"file","name":["local","resolve"]}]}`,
      "declare function local(): Promise<void>; declare function other(): Promise<void>; local(); other(); Promise.resolve();",
      []string{"other();", "Promise.resolve();"},
    },
    {
      `{"allowForKnownSafeCalls":[{"from":"package","name":["load","save"],"package":"pkg"}]}`,
      `declare module "pkg" { function load(): Promise<void>; } declare module "other" { function save(): Promise<void>; } declare const a: typeof import("pkg").load; declare const b: typeof import("other").save; a(); b();`,
      []string{"b();"},
    },
    {
      // A specifier of a file also names the member that is called.
      `{"allowForKnownSafeCalls":[{"from":"file","name":["mine","other"],"path":"src/main.ts"},{"from":"lib","name":"near"}]}`,
      "declare const mine: () => Promise<void>, near: () => Promise<void>; const api = { mine, other: mine, last: mine }; mine(); near(); api.other(); api['mine'](); api.last();",
      []string{"near();", "api.last();"},
    },
    {
      // It names a function behind an import too, by its own name and by the other.
      `{"allowForKnownSafeCalls":[{"from":"file","name":["load","slow"]}]}`,
      "declare namespace Outer { function load(): Promise<void>; function save(): Promise<void>; function send(): Promise<void>; } import quick = Outer.load; import slow = Outer.save; import last = Outer.send; quick(); slow(); last();",
      []string{"last();"},
    },
    {
      `{}`,
      "declare const p: Promise<void>; declare const both: [() => void, () => void]; p.catch(...both); p.then(...both); p.then(both[0], ...both); p.then(...both).catch(both[0]);",
      []string{"p.catch(...both);", "p.then(...both);", "p.then(both[0], ...both);"},
    },
  } {
    _, _, findings := runRuleFindingsSnapshot(t, "typescript/no-floating-promises", row.source, json.RawMessage(row.options))
    var got []string
    for _, finding := range findings {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !slices.Equal(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.options, row.source, got, row.want)
    }
  }

  for options, escape := range map[string]bool{`{"ignoreVoid":false}`: false, `{}`: true} {
    _, _, findings := runRuleFindingsSnapshot(
      t,
      "typescript/no-floating-promises",
      "declare const p: Promise<void>; [p]; p;",
      json.RawMessage(options),
    )
    if len(findings) != 2 {
      t.Errorf("%s: want two findings, got %+v", options, findings)
    }
    for _, finding := range findings {
      if strings.Contains(finding.Message, "`void`") != escape {
        t.Errorf("%s advises %q", options, finding.Message)
      }
    }
  }
}
