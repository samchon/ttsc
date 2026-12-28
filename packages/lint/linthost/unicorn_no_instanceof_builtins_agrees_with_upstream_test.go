package linthost

import (
  "encoding/json"
  "slices"
  "strings"
  "testing"
)

// TestUnicornNoInstanceofBuiltinsAgreesWithUpstream verifies the constructors
// that each option of `unicorn/no-instanceof-builtins` selects, and the
// rewrites that keep the meaning of the code around them.
//
// The rule once reported `x instanceof Map` and `x instanceof Error` without an
// option, missed the typed arrays, and offered no rewrite at all.
//
//  1. Run every built-in constructor under each strategy, and the options that
//     add, remove and fix a name.
//  2. Rewrite each form, beside operators that would regroup the result, beside
//     comments, and where a word touches the operand.
//  3. Refuse options of another shape.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed TypeScript with each option, and its findings and rewritten texts are compared.
// @evidence contracts/testing.md#independent-expectations The document and the test file of eslint-plugin-unicorn 64.0.0 decide the names, and the precedence of ECMAScript decides the parentheses.
// @evidence contracts/testing.md#distinguishing-cases Every name of the strict list passes under the default strategy, and each option changes the answer for one source.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornNoInstanceofBuiltinsAgreesWithUpstream(t *testing.T) {
  const rule = "unicorn/no-instanceof-builtins"
  loose := strings.Fields("Array Function String Number Boolean BigInt Symbol")
  strict := strings.Fields("Error EvalError RangeError ReferenceError SyntaxError TypeError URIError AggregateError SuppressedError " +
    "Map Set WeakMap WeakRef WeakSet ArrayBuffer Int8Array Uint8Array Uint8ClampedArray Int16Array Uint16Array Int32Array Uint32Array " +
    "Float16Array Float32Array Float64Array BigInt64Array BigUint64Array Object RegExp Promise Proxy DataView Date SharedArrayBuffer FinalizationRegistry")
  reports := func(source, options string) bool {
    _, _, findings := runRuleFindingsSnapshot(t, rule, source, json.RawMessage(options))
    return len(findings) == 1
  }
  for _, options := range []string{"", `{"strategy":"strict"}`} {
    for _, name := range slices.Concat(loose, strict) {
      want := options != "" || slices.Contains(loose, name)
      if got := reports("a instanceof "+name+";", options); got != want {
        t.Errorf("a instanceof %s; with options %q: reported = %t, want %t", name, options, got, want)
      }
    }
  }
  for _, row := range []struct {
    source, options string
    want            bool
  }{
    {"a instanceof HTMLElement;", `{"strategy":"strict"}`, false},
    {"a instanceof HTMLElement;", `{"include":["HTMLElement"]}`, true},
    {"class A {} a instanceof A;", `{"include":["A"]}`, true},
    {"a instanceof b.HTMLElement;", `{"include":["HTMLElement"]}`, false},
    {"a instanceof Array;", `{"exclude":["Array"]}`, false},
    {"a instanceof HTMLElement;", `{"include":["HTMLElement"],"exclude":["HTMLElement"]}`, false},
    {"class Map {} a instanceof Map;", `{"strategy":"strict"}`, false},
    {"a instanceof Error;", `{"useErrorIsError":true}`, true},
    {"a instanceof TypeError;", `{"useErrorIsError":true}`, false},
  } {
    if got := reports(row.source, row.options); got != row.want {
      t.Errorf("%s with %s: reported = %t, want %t", row.source, row.options, got, row.want)
    }
  }

  for _, row := range [][2]string{
    {"b = [1] instanceof Array === true;", "b = Array.isArray([1]) === true;"},
    {"b = (0, a) instanceof (Array);", "b = Array.isArray((0, a));"},
    {"function f() { return[]instanceof Array }", "function f() { return Array.isArray([]) }"},
    {"b = a /* c */ instanceof /* d */ Array;", "b = Array.isArray(a) /* c */  /* d */ ;"},
    {"b = a instanceof Function;", "b = typeof a === 'function';"},
    {"b = a /* c */ instanceof /* d */ Function;", "b = typeof a /* c */ === /* d */ 'function';"},
    {"b = a + c instanceof Function;", "b = typeof (a + c) === 'function';"},
    {"b = await a instanceof Function;", "b = typeof await a === 'function';"},
    {"b = a instanceof Function === c;", "b = typeof a === 'function' === c;"},
    {"b = c === a instanceof Function;", "b = c === (typeof a === 'function');"},
    {"b = a instanceof Function in c;", "b = (typeof a === 'function') in c;"},
    {"b = a instanceof Function as boolean;", "b = (typeof a === 'function') as boolean;"},
    {"b = !(a instanceof Function) && a instanceof Function;", "b = !(typeof a === 'function') && typeof a === 'function';"},
  } {
    assertFixSnapshot(t, rule, row[0], row[1])
  }
  assertFixSnapshotWithOptions(t, rule, "(a) instanceof (Error);", `{"useErrorIsError":true}`, "Error.isError((a));")
  assertSuggestionSnapshot(t, rule, "a instanceof String;", "Switch to `typeof … === 'string'`.", "typeof a === 'string';")
  assertNoFixSnapshot(t, rule, "a instanceof (/* c */ Array);")
  // The parser puts an empty name before the operator.
  assertReportOnlySnapshot(t, rule, "if ( instanceof Array) {}")

  for _, options := range []string{
    `[]`, `null`, `{"strategy":"other"}`, `{"strategy":null}`, `{"include":"A"}`, `{"include":[null]}`, `{"exclude":[1]}`,
    `{"useErrorIsError":null}`, `{"useErrorIsError":1}`, `{"Strategy":"strict"}`,
  } {
    if _, err := newRuleSnapshotEngine(rule, json.RawMessage(options)); err == nil {
      t.Errorf("the options %s must be refused", options)
    }
  }
}
