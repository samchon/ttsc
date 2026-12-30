package linthost

import (
  "slices"
  "strings"
  "testing"
)

// TestNoRedundantTypeConstituentsAgreesWithUpstream verifies that
// `typescript/no-redundant-type-constituents` compares what the members of a
// union or an intersection stand for.
//
// The rule once compared their texts, so `string | "a"` and an alias of `any`
// passed. It also blamed the members that `any` overrides, where the one that
// overrides them is the mistake, and it reported repeated members, which another
// rule of typescript-eslint does.
//
//  1. Report the types at the top and at the bottom, written out and by alias.
//  2. Report literals beside their primitive type, and tuples beside their array.
//  3. Accept `never` in a returned union and tuples in a constraint.
//
// @evidence contracts/testing.md#behavioral-verification The production cycle runs the rule over a checked Program, and its reported texts and whole messages are compared.
// @evidence contracts/testing.md#independent-expectations The test file of typescript-eslint 8.77.0 decides the rows and the wording. The row about an alias of boolean follows its source, which compares the flags of a whole type.
// @evidence contracts/testing.md#distinguishing-cases Each redundant member stands beside a neighbor that differs in one type, in its container or in its place.
// @evidence contracts/testing.md#execution-ownership Every row checks one file of a project that exists in memory, in the lint Go process.
func TestNoRedundantTypeConstituentsAgreesWithUpstream(t *testing.T) {
  const (
    anyWins, unknownWins, neverWins = "'any' overrides all other types in this ", "'unknown' overrides all other types in this ", "'never' overrides all other types in this "
    union, intersection             = "union type.", "intersection type."
    overridden                      = " is overridden by other types in this "
  )
  // want gives the reported text and its message.
  for _, row := range []struct {
    source string
    want   [][2]string
  }{
    {"type A = 1 | 2; type B = A | 3; type C = B; type D = false | true; type E = 'a' | 1 | null; type F = `${string}` & null; type G = string & null; type H = any; type I = never;", nil},
    {"enum E { a = 1, b = 2 } type A = E | number; type B = E.a | number; type C = Uppercase<string> | string; type D = string | string; type F = { a: 1 } & { a: 1 };", nil},

    {"type A = number | any; type B = A | 1;", [][2]string{{"any", anyWins + union}, {"A", anyWins + union}}},
    {"type A = any; type B = A & number;", [][2]string{{"A", anyWins + intersection}}},
    {"type A = unknown; type B = 1 | A; type C = unknown & 1;", [][2]string{{"A", unknownWins + union}, {"unknown", "'unknown'" + overridden + intersection}}},
    {"type A = never; type B = A | 1; type C = 1 & never; type D = (never) | 1;", [][2]string{{"A", "'never'" + overridden + union}, {"never", neverWins + intersection}, {"never", "'never'" + overridden + union}}},
    {"type A = Unknown | 0; type B = Unknown & 0;", [][2]string{
      {"Unknown", "'Unknown' is an 'error' type that acts as 'any' and overrides all other types in this " + union},
      {"Unknown", "'Unknown' is an 'error' type that acts as 'any' and overrides all other types in this " + intersection},
    }},

    {"type N = never; function a(): string | never { return ''; } const b = (): string | N => ''; type C = () => (never | 1); interface D { (): 1 | never; new (): 1 | never; e(): 1 | never } type F = new () => 1 | never;", nil},
    {"type A = { [a: string]: 1 | never }; function b(c: 1 | never): Promise<1 | never>; function b(): any {}", [][2]string{
      {"never", "'never'" + overridden + union}, {"never", "'never'" + overridden + union}, {"never", "'never'" + overridden + union},
    }},

    {"type A = number | 0; type B = (0 | 0) | number; type C = 0 | 1; type D = (2 | C) | number;", [][2]string{
      {"0", "0 is overridden by number in this union type."},
      {"0 | 0", "0 | 0 is overridden by number in this union type."},
      {"2 | C", "2 | 0 | 1 is overridden by number in this union type."},
    }},
    {"type A = (2 | 'a' | 3) | number; type B = '' | string; type C = `a${number}` | string; type D = -1n | bigint;", [][2]string{
      {"2 | 'a' | 3", "2 | 3 is overridden by number in this union type."},
      {"''", "\"\" is overridden by string in this union type."},
      {"`a${number}`", "`a${number}` is overridden by string in this union type."},
      {"-1n", "-1n is overridden by bigint in this union type."},
    }},
    {"type A = boolean; type B = A | false; type C = true | boolean; type D = A | null;", [][2]string{
      {"false", "false is overridden by boolean in this union type."},
      {"true", "true is overridden by boolean in this union type."},
    }},

    {"type A = number & 0; type B = '' & string; type C = 0n; type D = C & bigint;", [][2]string{
      {"number", "number is overridden by the 0 in this intersection type."},
      {"string", "string is overridden by the \"\" in this intersection type."},
      {"bigint", "bigint is overridden by the 0n in this intersection type."},
    }},
    {"type A = boolean & true; type B = boolean; type C = false & B; type D = true & (boolean);", [][2]string{
      {"boolean", "boolean is overridden by the true in this intersection type."},
      {"boolean", "boolean is overridden by the true in this intersection type."},
    }},
    {"type A = 'a' | 'b'; type B = A & string; type C = 1 | 2; type D = C & A & string & number; type E = 'a' | 1; type F = E & string;", [][2]string{
      {"A", "string is overridden by the \"a\" | \"b\" in this intersection type."},
      {"C", "number is overridden by the 1 | 2 in this intersection type."},
      {"A", "string is overridden by the \"a\" | \"b\" in this intersection type."},
    }},

    {"type A = string[] | number[]; type B = number[] | [string]; type C = string[] | readonly [string]; type D = string[] | [string?]; type E = string[] | [any]; type F = unknown[] | [string]; type G = string[] | [never]; type H = string[] & [number];", nil},
    {"declare function a<T extends readonly unknown[] | []>(b: T): T; declare function c<T extends { d: 1[] | [] }>(e: T): T; type F<T extends string[] | [string]> = T;", nil},
    {"declare function a<T>(b: string[] | []): T; type C<T = string[] | []> = T;", [][2]string{{"[]", "'[]'" + overridden + union}, {"[]", "'[]'" + overridden + union}}},
    {"type A = string[] | [string]; type B = readonly string[] | readonly [string]; type C<T> = T[] | [T, T]; type D = any[][] | [any[]]; type E = string[] | [string, ...string[]];", [][2]string{
      {"[string]", "'[string]'" + overridden + union}, {"readonly [string]", "'readonly [string]'" + overridden + union}, {"[T, T]", "'[T, T]'" + overridden + union},
      {"[any[]]", "'[any[]]'" + overridden + union}, {"[string, ...string[]]", "'[string, ...string[]]'" + overridden + union},
    }},
    {"type A = [] | [string]; type B = string[] | A; type C = string[] | ([] | 1); type D = (string[] | []) | 1;", [][2]string{
      {"A", "'[] | [string]'" + overridden + union}, {"[] | 1", "'[]'" + overridden + union}, {"[]", "'[]'" + overridden + union},
    }},
    {"type A = string[] & []; type B = string[] & ([] & { a: 1 }); type C = string[] & number[]; type D = C & [];", [][2]string{
      {"string[]", "'string[]'" + overridden + intersection}, {"string[]", "'string[]'" + overridden + intersection}, {"C", "'string[] & number[]'" + overridden + intersection},
    }},
  } {
    _, _, findings := runRuleFindingsSnapshot(t, "typescript/no-redundant-type-constituents", row.source, nil)
    slices.SortStableFunc(findings, func(left, right *Finding) int { return left.Pos - right.Pos })
    var got [][2]string
    for _, finding := range findings {
      got = append(got, [2]string{row.source[finding.Pos:finding.End], finding.Message})
    }
    if !slices.Equal(got, row.want) {
      t.Errorf("%s\nreports %s\nwant %s", row.source, listOfPairs(got), listOfPairs(row.want))
    }
  }
}

func listOfPairs(pairs [][2]string) string {
  if len(pairs) == 0 {
    return "nothing"
  }
  text := strings.Builder{}
  for _, pair := range pairs {
    text.WriteString("\n  " + pair[0] + ": " + pair[1])
  }
  return text.String()
}
