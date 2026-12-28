package linthost

import (
  "encoding/json"
  "testing"
)

// TestNoParamReassignPropsTellAWrittenPropertyFromARead verifies that `props`
// reports a parameter in the target of a write and none that the write reads.
//
// The default of a shorthand property stands inside the pattern that a
// destructuring assignment writes, and it once counted as written, too.
//
//  1. Read a parameter in defaults, computed names, operands and arguments.
//  2. Write properties of another by updates, a constructed object and a pattern.
//  3. Require the four writes and nothing else.
//
// @evidence contracts/testing.md#behavioral-verification The registered rule runs with the checker over one Program, and each line, target and message is compared.
// @evidence contracts/testing.md#independent-expectations ECMAScript decides which operand an assignment, an update and a pattern write.
// @evidence contracts/testing.md#distinguishing-cases The shorthand default stands beside its long and array forms, a minus beside the updates, and an argument of `new` beside its callee.
// @evidence contracts/testing.md#execution-ownership runNoParamReassign loads one temporary project in the lint Go process.
func TestNoParamReassignPropsTellAWrittenPropertyFromARead(t *testing.T) {
  got := runNoParamReassign(t, `declare const Kind: any, other: any;
function read(a: any): void {
  let b: any;
  ({ b = a } = other);
  ({ b: b = a } = other);
  [b = a] = other;
  const { c = a, [a]: d } = other;
  other.e(-a.b);
  new Kind(a).f = 1;
  Kind({ a }).g = 1;
  a.h;
}
function write(a: any): void {
  ++a.b;
  a.c.d--;
  new a.Kind().e = 1;
  ({ f: a.g } = other);
}
`, json.RawMessage(`{"props":true}`))
  var want []noParamReassignFinding
  for line := 14; line <= 17; line++ {
    want = append(want, noParamReassignFinding{
      line: line, target: "a", message: "Assignment to property of function parameter 'a'.",
    })
  }
  assertNoParamReassignFindings(t, got, want...)
}
