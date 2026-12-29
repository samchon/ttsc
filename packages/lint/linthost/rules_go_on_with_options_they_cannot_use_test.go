package linthost

import (
  "encoding/json"
  "testing"
)

// TestRulesGoOnWithOptionsTheyCannotUse verifies that a rule goes on when an
// option has the wrong type or names no documented choice.
//
// A configuration that has always linted must not stop at such an option. The
// rule keeps its defaults, or leaves out the one entry of a list.
//
//  1. Check a source that a usable option judges differently from the defaults.
//  2. Require the answer of the defaults for each payload the rule cannot use.
//  3. Require the answer of the usable option for a list with one unusable entry.
//
// @evidence contracts/testing.md#behavioral-verification Each rule runs over a source, and the case counts its findings with the usable, the unusable and the partly usable payload.
// @evidence contracts/testing.md#independent-expectations The counts follow from the documented meaning and default of each option. The answers to unusable payloads are those of release 0.41.2.
// @evidence contracts/testing.md#distinguishing-cases The usable option changes the count of every source, so a rule that took an unusable payload for the option, reported nothing or refused the configuration fails.
// @evidence contracts/testing.md#execution-ownership Each source is held in memory and checked by an engine in the Go test process. No process starts.
func TestRulesGoOnWithOptionsTheyCannotUse(t *testing.T) {
  for _, c := range []struct {
    rule     string
    source   string
    usable   string
    used     int
    defaults int
    unusable []string
    partly   []string
  }{
    {
      rule: "boundaries/external", source: `import "a";`,
      usable: `{"disallow":["a"]}`, used: 1, defaults: 0,
      unusable: []string{`{"disallow":[1]}`, `{"default":"deny"}`},
      partly:   []string{`{"disallow":["a",null]}`, `{"disallow":["a"],"message":1}`},
    },
    {
      rule: "cypress/unsafe-to-chain-command", source: `cy.foo().bar();`,
      usable: `{"methods":["foo"]}`, used: 1, defaults: 0,
      unusable: []string{`{"methods":"foo"}`},
    },
    {
      rule: "default-case", source: "switch (a) {\n  case 1:\n    f();\n    // skip\n}\n",
      usable: `{"commentPattern":"^skip$"}`, used: 0, defaults: 1,
      unusable: []string{`[]`},
    },
    {
      rule: "format/sort-exports", source: "export * from \"./a\";\nexport * from \"b\";\n",
      usable: `{"order":["^[.]","<THIRD_PARTY_MODULES>"]}`, used: 0, defaults: 1,
      unusable: []string{`{"order":"^[.]"}`},
      partly:   []string{`{"order":["[","^[.]","<THIRD_PARTY_MODULES>"]}`},
    },
    {
      rule: "grouped-accessor-pairs", source: `class A { set a(v) {} get a() { return 1; } }`,
      usable: `"getBeforeSet"`, used: 1, defaults: 0,
      unusable: []string{`"getFirst"`, `true`},
    },
    {
      rule: "no-duplicate-imports", source: `import { a } from "m"; export { b } from "m";`,
      usable: `{"includeExports":true}`, used: 1, defaults: 0,
      unusable: []string{`{"includeExports":"yes"}`},
    },
    {
      rule: "no-else-return", source: `function f(a, b) { if (a) { return 1; } else if (b) { return 2; } }`,
      usable: `{"allowElseIf":false}`, used: 1, defaults: 0,
      unusable: []string{`{"allowElseIf":"no"}`},
    },
    {
      rule: "no-empty", source: `try { f(); } catch {}`,
      usable: `{"allowEmptyCatch":true}`, used: 0, defaults: 1,
      unusable: []string{`{"allowEmptyCatch":"yes"}`},
    },
    {
      rule: "no-empty-function", source: `class A { m() {} }`,
      usable: `{"allow":["methods"]}`, used: 0, defaults: 1,
      unusable: []string{`{"allow":["method"]}`, `{"allow":"methods"}`},
    },
    {
      rule: "no-extend-native", source: `Array.prototype.a = 1;`,
      usable: `{"exceptions":["Array"]}`, used: 0, defaults: 1,
      unusable: []string{`{"exceptions":"Array"}`, `{"exceptions":[null]}`},
    },
    {
      rule: "no-fallthrough", source: "switch (a) {\n  case 1:\n\n  case 2:\n    f();\n}\n",
      usable: `{"allowEmptyCase":true}`, used: 0, defaults: 1,
      unusable: []string{`{"allowEmptyCase":1}`},
    },
    {
      rule: "no-inner-declarations", source: `if (a) { var b = 1; }`,
      usable: `"both"`, used: 1, defaults: 0,
      unusable: []string{`"variables"`},
    },
    {
      rule: "no-inner-declarations", source: `export {}; if (a) { function b() {} }`,
      usable: `["functions",{"blockScopedFunctions":"disallow"}]`, used: 1, defaults: 0,
      unusable: []string{
        `["functions",{"blockScopedFunctions":"forbid"}]`,
        `["functions",{"blockScopedFunctions":true}]`,
      },
    },
    {
      rule: "no-mixed-operators", source: `a && b || c;`,
      usable: `{"groups":[["+","-"]]}`, used: 0, defaults: 2,
      unusable: []string{`{"groups":["&&"]}`, `{"allowSamePrecedence":"yes"}`},
    },
    {
      rule: "no-promise-executor-return", source: `new Promise((r) => void r(1));`,
      usable: `{"allowVoid":true}`, used: 0, defaults: 1,
      unusable: []string{`{"allowVoid":"yes"}`},
    },
    {
      rule: "no-return-assign", source: `function f() { return (a = 1); }`,
      usable: `"always"`, used: 1, defaults: 0,
      unusable: []string{`"sometimes"`, `true`, `["sometimes"]`},
    },
    {
      rule: "no-unused-expressions", source: `a ? f() : g();`,
      usable: `{"allowTernary":true}`, used: 0, defaults: 1,
      unusable: []string{`{"allowTernary":"yes"}`, `{"allowTernary":null}`},
    },
    {
      rule: "prefer-const", source: `let [a, b] = [1, 2]; b = 3;`,
      usable: `{"destructuring":"all"}`, used: 0, defaults: 1,
      unusable: []string{`{"destructuring":"foo"}`, `{"destructuring":true}`, `{"destructuring":null}`, `{"ignoreReadBeforeAssign":"a"}`},
    },
    {
      rule: "react-perf/jsx-no-new-object-as-prop", source: `const a = <div style={{}} />;`,
      usable: `{"nativeAllowList":["style"]}`, used: 0, defaults: 1,
      unusable: []string{`{"nativeAllowList":"style"}`, `{"nativeAllowList":[1]}`},
      partly:   []string{`{"nativeAllowList":["style",null]}`},
    },
    {
      rule: "react/only-export-components", source: `export const meta = 1; export const A = () => <div />;`,
      usable: `{"allowExportNames":["meta"]}`, used: 0, defaults: 1,
      unusable: []string{`{"allowExportNames":"meta"}`},
    },
    {
      rule: "testing-library/consistent-data-testid", source: `const e = <i data-testid="x" />;`,
      usable: `{"testIdPattern":"^a","testIdAttribute":"b"}`, used: 0, defaults: 1,
      unusable: []string{
        `{"testIdPattern":"^a","testIdAttribute":1}`,
        `{"testIdPattern":"^a","testIdAttribute":[1]}`,
      },
    },
    {
      rule: "typescript/ban-ts-comment", source: "// @ts-ignore\nconst a = 1;",
      usable: `{"ts-ignore":false}`, used: 0, defaults: 1,
      unusable: []string{`{"ts-ignore":false,"minimumDescriptionLength":"3"}`},
    },
    {
      rule: "typescript/no-floating-promises", source: `declare const p: Promise<void>; void p;`,
      usable: `{"ignoreVoid":false}`, used: 1, defaults: 0,
      unusable: []string{`{"ignoreVoid":"yes"}`, `{"ignoreVoid":false,"allowForKnownSafeCalls":[5]}`},
    },
    {
      rule: "typescript/no-misused-promises", source: `declare const load: () => Promise<void>; function f(): () => void { return load; }`,
      usable: `{"checksVoidReturn":false}`, used: 0, defaults: 1,
      unusable: []string{
        `{"checksVoidReturn":"no"}`,
        `{"checksVoidReturn":{"returns":"no"}}`,
        `{"checksVoidReturn":null}`,
      },
    },
    {
      rule:   "typescript/switch-exhaustiveness-check",
      source: `declare const u: "a" | "b"; declare const n: number; switch (u) { case "a": break; } switch (n) { case 1: break; }`,
      usable: `{"requireDefaultForNonUnion":true}`, used: 2, defaults: 1,
      unusable: []string{`{"requireDefaultForNonUnion":"yes"}`},
    },
    {
      rule: "unicorn/text-encoding-identifier-case", source: `const a = "utf8";`,
      usable: `{"withDash":true}`, used: 1, defaults: 0,
      unusable: []string{`{"withDash":"yes"}`},
    },

    {
      rule: "functional/functional-parameters", source: `function f(...a: number[]) {}`,
      usable: `{"allowRestParameter":true}`, used: 0, defaults: 1,
      unusable: []string{`{"allowRestParameter":1}`},
    },
    {
      rule: "functional/immutable-data", source: `m.set(1, 2);`,
      usable: `{"ignoreMapsAndSets":true}`, used: 0, defaults: 1,
      unusable: []string{`{"ignoreMapsAndSets":1}`},
    },
    {
      rule: "functional/no-let", source: `function f() { let a = 1; }`,
      usable: `{"allowInFunctions":true}`, used: 0, defaults: 1,
      unusable: []string{`{"allowInFunctions":"yes"}`},
    },
    {
      rule: "functional/no-mixed-types", source: `interface A { a: string; b(): void }`,
      usable: `{"checkInterfaces":false}`, used: 0, defaults: 1,
      unusable: []string{`{"checkInterfaces":"no"}`},
    },
    {
      rule: "functional/no-return-void", source: `function f(): null { return null; }`,
      usable: `{"allowNull":false}`, used: 1, defaults: 0,
      unusable: []string{`{"allowNull":"no"}`},
    },
    {
      rule: "functional/no-try-statements", source: `try { f(); } catch {}`,
      usable: `{"allowCatch":true}`, used: 0, defaults: 1,
      unusable: []string{`{"allowCatch":"yes"}`},
    },
    {
      rule: "functional/prefer-immutable-types", source: `let a: string[];`,
      usable: `{"ignoreCodePattern":["a"]}`, used: 0, defaults: 1,
      unusable: []string{`{"ignoreCodePattern":1}`},
      partly:   []string{`{"ignoreCodePattern":["a",null]}`},
    },
    {
      rule: "functional/prefer-readonly-type", source: `interface A { a: string }`,
      usable: `{"ignoreInterface":true}`, used: 0, defaults: 1,
      unusable: []string{`{"ignoreInterface":1}`},
    },
    {
      rule: "functional/prefer-tacit", source: `const f = (a: number) => o.g(a);`,
      usable: `{"checkMemberExpressions":false}`, used: 0, defaults: 1,
      unusable: []string{`{"checkMemberExpressions":"no"}`},
    },
    {
      rule: "functional/readonly-type", source: `let a: ReadonlyArray<string>;`,
      usable: `{"prefer":"generic"}`, used: 0, defaults: 1,
      unusable: []string{`{"prefer":1}`, `{"prefer":""}`},
    },
    {
      rule: "functional/type-declaration-immutability", source: `interface A { a: string }`,
      usable: `{"ignoreInterfaces":true}`, used: 0, defaults: 1,
      unusable: []string{`{"ignoreInterfaces":"yes"}`},
    },
  } {
    expect := func(want int, payloads ...string) {
      for _, options := range payloads {
        _, _, findings := runRuleFindingsSnapshotFile(t, c.rule, "main.tsx", c.source, json.RawMessage(options))
        if len(findings) != want {
          t.Errorf("%s with %s reports %d times in %q, want %d", c.rule, options, len(findings), c.source, want)
        }
      }
    }
    expect(c.used, c.usable)
    expect(c.used, c.partly...)
    expect(c.defaults, c.unusable...)
  }
  assertOptionsAccepted(t, "storybook/no-uninstalled-addons", `{"packageJsonLocation":1}`, `{"ignore":"b"}`)
}
