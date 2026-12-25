package linthost

import "testing"

// TestUnicornRulesReadJSXTagsAndAttributeTexts verifies the rules know what a
// name and a quoted text mean in JSX (#2938).
//
// `<div>` counted as a read of a variable `div`, so an isolated function was
// blamed for it and a `var div` kept its keyword. `title="\xa9"` counted as a
// string with an escape, although JSX has none there.
//
//  1. Use an intrinsic tag and a component in an isolated function.
//  2. Fix a `var` with the name of an intrinsic tag in front of it, and leave
//     one with the name of a component there.
//  3. Write the same escape in an attribute text and in a braced string.
//
// @evidence contracts/testing.md#behavioral-verification Engine findings and applied fixes of the registered rules are compared for TSX sources.
// @evidence contracts/testing.md#independent-expectations The JSX specification gives a lowercase tag no binding and an attribute text no escapes.
// @evidence contracts/testing.md#distinguishing-cases Each form stands beside its twin that does read a variable or does hold an escape.
// @evidence contracts/testing.md#execution-ownership TSX texts are parsed in the lint Go process without a disk project.
func TestUnicornRulesReadJSXTagsAndAttributeTexts(t *testing.T) {
  assertUnicornRuleRows(t, "main.tsx", []unicornRuleRow{
    {"unicorn/isolated-functions", "const Widget = f, div = 1;\nmakeSynchronous(() => <div><Widget /></div>);\n", []string{"Widget"}},
    {"unicorn/escape-case", `const a = <b c="\xa9" d={"\xaf"} />;`, []string{`"\xaf"`}},
    {"unicorn/no-hex-escape", `const a = <b c="\xa9" d={"\xaf"} />;`, []string{`"\xaf"`}},
  })

  const intrinsic = "function f() { const a = <div />; var div = 1; return [a, div]; }\nexport {};\n"
  assertFixSnapshotFile(t, "no-var", "main.tsx", intrinsic, "function f() { const a = <div />; let div = 1; return [a, div]; }\nexport {};\n")
  const component = "function f() { const a = <Div />; var Div = 1; return [a, Div]; }\nexport {};\n"
  if got, applied := runFixSnapshotFile(t, "no-var", "main.tsx", component); applied != 0 {
    t.Errorf("a `var` that a component tag reads earlier became %q", got)
  }
}
