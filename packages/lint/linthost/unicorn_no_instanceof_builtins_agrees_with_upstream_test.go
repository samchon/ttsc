package linthost

import (
  "encoding/json"
  "slices"
  "strings"
  "testing"
)

// TestUnicornNoInstanceofBuiltinsAgreesWithUpstream verifies the constructors
// that each strategy of `unicorn/no-instanceof-builtins` selects.
//
// The rule once reported `x instanceof Map` and `x instanceof Error` without an
// option, and missed the typed arrays.
//
//  1. Run every built-in constructor under each strategy.
//  2. Pass a name of the browser, a member and a name that the file declares.
//  3. Report a constructor in parentheses, and one without an operand before it.
//  4. Refuse options of another shape.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed TypeScript with each strategy, and its findings are compared.
// @evidence contracts/testing.md#independent-expectations The document and the test file of eslint-plugin-unicorn 64.0.0 decide the names.
// @evidence contracts/testing.md#distinguishing-cases Every name of the strict list passes under the default strategy, and one declaration takes its meaning away.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornNoInstanceofBuiltinsAgreesWithUpstream(t *testing.T) {
  const rule, isStrict = "unicorn/no-instanceof-builtins", `{"strategy":"strict"}`
  loose := strings.Fields("Array Function String Number Boolean BigInt Symbol")
  strict := strings.Fields("Error EvalError RangeError ReferenceError SyntaxError TypeError URIError AggregateError SuppressedError " +
    "Map Set WeakMap WeakRef WeakSet ArrayBuffer Int8Array Uint8Array Uint8ClampedArray Int16Array Uint16Array Int32Array Uint32Array " +
    "Float16Array Float32Array Float64Array BigInt64Array BigUint64Array Object RegExp Promise Proxy DataView Date SharedArrayBuffer FinalizationRegistry")
  for _, options := range []string{"", `{"strategy":"loose"}`, isStrict} {
    for _, name := range slices.Concat(loose, strict) {
      want := options == isStrict || slices.Contains(loose, name)
      _, _, findings := runRuleFindingsSnapshot(t, rule, "a instanceof "+name+";", json.RawMessage(options))
      if got := len(findings) == 1; got != want {
        t.Errorf("a instanceof %s; with options %q: reported = %t, want %t", name, options, got, want)
      }
    }
  }
  for _, source := range []string{"a instanceof HTMLElement;", "a instanceof b.Map;", "class Map {} a instanceof Map;"} {
    assertRuleSkipsSourceWithOptions(t, rule, source, isStrict)
  }
  // The parser puts an empty name before the operator of the second one.
  for _, source := range []string{"b = (0, a) instanceof (Array);", "if ( instanceof Array) {}"} {
    assertReportOnlySnapshot(t, rule, source)
  }

  for _, options := range []string{`[]`, `null`, `{"strategy":"other"}`, `{"strategy":null}`, `{"Strategy":"strict"}`, `{"include":["A"]}`} {
    if _, err := newRuleSnapshotEngine(rule, json.RawMessage(options)); err == nil {
      t.Errorf("the options %s must be refused", options)
    }
  }
}
