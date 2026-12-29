package linthost

import "testing"

// TestGlobalNamesFollowTheScopesOfTheFile verifies which spellings stand for a
// global value, because every rule about a built-in asks this one answer before
// it reports or rewrites a name.
//
//  1. Parse sources whose last statement reads `Boolean` in one spelling.
//  2. Require the answer for the bare name and for a member of the global object.
//
// @evidence contracts/testing.md#behavioral-verification The two readers that the rules call decide each parsed expression.
// @evidence contracts/testing.md#independent-expectations The scopes of ECMAScript decide the values: a value declaration hides the global in its scope, while a type, a namespace of types alone or an ambient declaration creates none.
// @evidence contracts/testing.md#distinguishing-cases A declaration of a value, a type, an ambient name and an inner block stand beside each other, and so do the bare name, the members of a global and of a local object, and an assertion.
// @evidence contracts/testing.md#execution-ownership Every source is parsed in memory, without a Program or a checker.
func TestGlobalNamesFollowTheScopesOfTheFile(t *testing.T) {
  runBesideOthers(t)
  for _, tc := range []struct {
    source       string
    bare, member bool
  }{
    {source: "Boolean", bare: true, member: true},
    {source: "(Boolean)", bare: true, member: true},
    {source: "globalThis.Boolean", member: true},
    {source: "window['Boolean']", member: true},
    {source: "interface Boolean {}\nBoolean", bare: true, member: true},
    {source: "import type { Boolean } from './b'\nBoolean", bare: true, member: true},
    {source: "declare var Boolean: any\nBoolean", bare: true, member: true},
    {source: "{ let Boolean = 1 }\nBoolean", bare: true, member: true},
    {source: "namespace Boolean { type A = 1 }\nBoolean", bare: true, member: true},
    {source: "declare namespace Boolean { const a: 1 }\nBoolean", bare: true, member: true},
    {source: "namespace Boolean { export const a = 1 }\nBoolean"},
    {source: "namespace Boolean { type A = 1 }\nnamespace Boolean { export const a = 1 }\nBoolean"},
    {source: "import { Boolean } from './b'\nBoolean"},
    {source: "var Boolean = 1\nBoolean"},
    {source: "const globalThis = {}\nglobalThis.Boolean"},
    {source: "a.Boolean"},
    {source: "(Boolean as any)"},
  } {
    file := parseSourceText(t, "/project/main.ts", tc.source+"\n")
    ctx := &Context{File: file, fileMemo: &fileMemo{}}
    statements := file.Statements.Nodes
    read := statements[len(statements)-1].Expression()
    if bare, member := readsBareGlobal(ctx, read, "Boolean"), readsGlobal(ctx, read, "Boolean") != ""; bare != tc.bare || member != tc.member {
      t.Errorf("%q: bare=%t member=%t, want %t and %t", tc.source, bare, member, tc.bare, tc.member)
    }
  }
}
