package linthost

import (
  "encoding/json"
  "slices"
  "strings"
  "testing"
)

// TestNoFloatingPromisesMatchesSpecifiersByNameAndType verifies a listed call
// or Promise is found by its name, its type and the place of its declaration,
// and every option of an unsupported form is refused.
//
// A callee without a name has no symbol. Asking the checker for one ended the
// rule for the rest of the file.
//
//  1. Run the rule on each authored text with one set of options.
//  2. Compare the reported statements, in order.
//  3. Read the advice of the message when `void` is no escape.
//  4. Validate malformed and well-formed specifiers.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on a checked Program with authored options and returns its findings.
// @evidence contracts/testing.md#independent-expectations The option documentation of typescript-eslint decides which declaration each specifier names.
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
      []string{"table['run']();", "table[key]();", "load()();", "(async () => {})();"},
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
      // A name before the call is that of the text, and the file that of the value.
      `{"allowForKnownSafeCalls":[{"from":"file","name":["mine","other"],"path":"src/main.ts"},{"from":"lib","name":"near"}]}`,
      "declare const mine: () => Promise<void>, near: () => Promise<void>; const api = { mine, other: mine }; mine(); near(); api.other();",
      []string{"near();", "api.other();"},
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

  for options, valid := range map[string]bool{
    `{"allowForKnownSafeCalls":[5]}`:                               false,
    `{"allowForKnownSafeCalls":[{"from":"file","name":5}]}`:        false,
    `{"allowForKnownSafeCalls":[{"from":"npm","name":"a"}]}`:       false,
    `{"allowForKnownSafeCalls":["a",{"from":"lib","name":["b"]}]}`: true,
  } {
    if _, err := newRuleSnapshotEngine("typescript/no-floating-promises", json.RawMessage(options)); (err == nil) != valid {
      t.Errorf("%s validates with %v", options, err)
    }
  }
}
