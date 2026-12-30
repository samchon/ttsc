package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestCoreProblemRulesJudgeTheConstruct verifies core rules see every spelling
// of the construct they judge, and nothing that only resembles it.
//
// Each rule once matched one text or one node kind. Parentheses, an element
// access or a destructured write hid a defect, while a shadowed name, an
// escaped bracket or a comment-like pattern raised a false one.
//
//  1. Run each rule on a silent and a reported form.
//  2. Require the exact text of every finding, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed source and returns its findings.
// @evidence contracts/testing.md#independent-expectations ESLint's documented behavior and the ECMAScript grammar decide each authored row.
// @evidence contracts/testing.md#distinguishing-cases Each reported spelling stands beside the nearest correct one, across scopes, flags, escapes and lines.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestCoreProblemRulesJudgeTheConstruct(t *testing.T) {
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    {"no-ex-assign", "try {} catch (e) { e = 1; }", []string{"e"}},
    {"no-ex-assign", "try {} catch (e) { e++; --e; e ??= 1; }", []string{"e", "e", "e"}},
    {"no-ex-assign", "try {} catch (e) { [e = 1] = x; ({ a: e } = y); }", []string{"e", "e"}},
    {"no-ex-assign", "try {} catch (e) { for (e of x) {} for (e in x) {} }", []string{"e", "e"}},
    {"no-ex-assign", "try {} catch ({ a: b, c: [d] }) { a = 1; b = 1; c = 1; d = 1; }", []string{"b", "d"}},
    {"no-ex-assign", "try {} catch ([, a]) { a = 1; }", []string{"a"}},
    {"no-ex-assign", "try {} catch (e) { const f = () => { e = 1; }; }", []string{"e"}},
    {"no-ex-assign", "try {} catch (e) { { var e = 1; e = 2; } }", []string{"e"}},
    {"no-ex-assign", "try {} catch (e) { e.message = 1; x[e] = 1; } e = 1;", nil},
    {"no-ex-assign", "try {} catch { e = 1; }", nil},
    {"no-ex-assign", "try {} catch (e) { const f = (e) => { e = 1; }; }", nil},
    {"no-ex-assign", "try {} catch (e) { function f({ a: [e] }) { e = 1; } }", nil},
    {"no-ex-assign", "try {} catch (e) { const f = function e() { e = 1; }; }", nil},
    {"no-ex-assign", "try {} catch (e) { function f() { if (x) { var e; } e = 1; } }", nil},
    {"no-ex-assign", "try {} catch (e) { { let e; e = 1; } }", nil},
    {"no-ex-assign", "try {} catch (e) { { function e() {} e = 1; } }", nil},
    {"no-ex-assign", "try {} catch (e) { switch (x) { case 1: let e; default: e = 1; } }", nil},
    {"no-ex-assign", "try {} catch (e) { for (let e = 0; e < 1; e++) {} for (let e of x) { e = 1; } }", nil},
    {"no-ex-assign", "try {} catch (e) { try {} catch (e) { e = 1; } }", []string{"e"}},

    {"no-dupe-else-if", "if (/[//]a/.test(s)) {} else if (/[//]b/.test(s)) {}", nil},
    {"no-dupe-else-if", "if (/a/.test(s)) {} else if (/a/.test(s)) {}", []string{"/a/.test(s)"}},
    {"no-dupe-else-if", "if (`${a}//b` === s) {} else if (`${a}//c` === s) {}", nil},
    {"no-dupe-else-if", "if () {} else if () {}", nil},
    {"no-dupe-else-if", "if (a === b) {} else if (a /* same */ === b) {}", []string{"a /* same */ === b"}},

    {"no-misleading-character-class", "f(/[👍]/);", []string{"/[👍]/"}},
    {"no-misleading-character-class", "f(/[\\👍]/);", []string{"/[\\👍]/"}},
    {"no-misleading-character-class", "f(/[\\]👍]/);", []string{"/[\\]👍]/"}},
    {"no-misleading-character-class", "f(/[A\\p{L}\u0301]/u);", nil},
    {"no-misleading-character-class", "f(/[👍]/u, /[👍]/v, /👍/, /\\[👍/, /[a]👍/);", nil},
    // Two halves of a pair, a combining accent, a skin tone, a flag, a joiner.
    {"no-misleading-character-class", "f(/[\\ud83d\\udc4d]/, /[\\u{d83d}\\u{dc4d}]/u, /[\\u0041\\u0301]/);", []string{"/[\\ud83d\\udc4d]/", "/[\\u{d83d}\\u{dc4d}]/u", "/[\\u0041\\u0301]/"}},
    {"no-misleading-character-class", "f(/[\\u{1f476}\\u{1f3fb}]/u, /[\\u{1f1ef}\\u{1f1f5}]/u, /[\\u{1f468}\\u200d\\u{1f466}]/u);", []string{"/[\\u{1f476}\\u{1f3fb}]/u", "/[\\u{1f1ef}\\u{1f1f5}]/u", "/[\\u{1f468}\\u200d\\u{1f466}]/u"}},
    {"no-misleading-character-class", "f(/[A\u0301]/, /[\U0001F1EF\U0001F1F5]/u);", []string{"/[A\u0301]/", "/[\U0001F1EF\U0001F1F5]/u"}},
    {"no-misleading-character-class", "f(/[\\ud83d\\udc4d]/u, /[\\u{1f44d}]/u, /[\\u0301A]/, /[\\udc4d\\ud83d]/, /[a\\u200d]/, /[\\u{1f1e6}-\\u{1f1ff}]/u, /[\\u{1f1ef}\\d\\u{1f1f5}]/u, /[\\u{1f1ef}][\\u{1f1f5}]/u, /\\u0041\\u0301[a]/);", nil},
    {"no-misleading-character-class", "new RegExp('[👍]'); RegExp('[\\\\ud83d\\\\udc4d]', ''); globalThis.RegExp(/[👍]/u, '');", []string{"'[👍]'", "'[\\\\ud83d\\\\udc4d]'", "/[👍]/u"}},
    {"no-misleading-character-class", "RegExp('[👍]', 'u'); RegExp('[👍]', flags); RegExp(/[👍]/, 'u'); RegExp(pattern); RegExp(); RegExp('[👍'); new Other('[👍]'); { const RegExp = f; RegExp('[👍]'); }", nil},

    // A backslash in the text of a JSX attribute is that character, and a tag
    // reads the raw text of a template.
    {"no-octal-escape", "f(<a b='\\1' c={'\\1'} />, String.raw`\\1`);", []string{"'\\1'"}},

    {"no-control-regex", "f(/\\x1f/);", []string{"/\\x1f/"}},
    {"no-control-regex", "f(/\\u001F/);", []string{"/\\u001F/"}},
    {"no-control-regex", "f(/\x01/, /a\tb/);", []string{"/\x01/", "/a\tb/"}},
    {"no-control-regex", "f(/\\u{1}/u, /\\u{00001f}/v);", []string{"/\\u{1}/u", "/\\u{00001f}/v"}},
    {"no-control-regex", "f(/\\x1g/, /\\u001g/, /\\x1/, /\\u{1}/, /\\u{20}/u, /\\x20/, /\\\\x1f/, /\\t\\n/);", nil},
    {"no-control-regex", "new RegExp('\\\\x1f'); RegExp('\\x1f', flags); globalThis.RegExp('\\\\u{1}', 'u');", []string{"'\\\\x1f'", "'\\x1f'", "'\\\\u{1}'"}},
    {"no-control-regex", "new RegExp('\\\\t'); RegExp(pattern); RegExp(); RegExp('\\\\u{1}'); new Other('\\\\x1f'); f('\\\\x1f'); { const RegExp = f; RegExp('\\\\x1f'); }", nil},
    // Only the plugin reports a raw character behind a backslash.
    {"no-control-regex", "f(/\\\t/);", nil},
    {"regexp/no-control-character", "f(/\\\t/, /\\x1f/, /\\t/); new RegExp('\\\\x1f');", []string{"/\\\t/", "/\\x1f/"}},

    {"no-prototype-builtins", "(o.hasOwnProperty)(k);", []string{"(o.hasOwnProperty)(k)"}},
    {"no-prototype-builtins", "o['isPrototypeOf'](k);", []string{"o['isPrototypeOf'](k)"}},
    {"no-prototype-builtins", "o?.propertyIsEnumerable(k);", []string{"o?.propertyIsEnumerable(k)"}},
    {"no-prototype-builtins", "hasOwnProperty(k); o[hasOwnProperty](k); o.hasOwnProperty.call(p, k); Object.hasOwn(o, k);", nil},
    {"no-prototype-builtins", "class A { #hasOwnProperty() {} f() { this.#hasOwnProperty(); } }", nil},

    {"no-async-promise-executor", "new Promise((async () => {}));", []string{"async () => {}"}},
    {"no-async-promise-executor", "new Promise(async function () {});", []string{"async function () {}"}},
    {"no-async-promise-executor", "new Promise(() => async () => {}); new Other(async () => {}); new Promise();", nil},

    {"no-extra-boolean-cast", "if (Boolean?.(a)) {} if (Boolean(...a)) {} if (Boolean(a, b)) {}", []string{"Boolean(...a)", "Boolean(a, b)"}},
    {"no-unsafe-negation", "f(-a in b, (!a) in b, !a in b);", []string{"!a in b"}},

    {"no-multi-str", "f('a\\\nb');", []string{"'a\\\nb'"}},
    {"no-multi-str", "f('a\\\r\nb');", []string{"'a\\\r\nb'"}},
    {"no-multi-str", "f('a\\nb', `a\\\nb`);", nil},
    {"no-multi-str", "f(<a b='c\\\nd' />);", nil},
    {"no-multi-str", "f(<a b={'c\\\nd'} />);", []string{"'c\\\nd'"}},

    {"no-useless-concat", "f('a' + 'b');", []string{"'a' + 'b'"}},
    {"no-useless-concat", "f(a + 'b' + 'c');", []string{"a + 'b' + 'c'"}},
    {"no-useless-concat", "f('a' + ('b' + c));", []string{"'a' + ('b' + c)"}},
    {"no-useless-concat", "f('a' + `${b}`);", []string{"'a' + `${b}`"}},
    {"no-useless-concat", "f('a' +\n  'b', 'a'\n  + 'b');", nil},
    {"no-useless-concat", "f(`a\nb` + 'c');", []string{"`a\nb` + 'c'"}},
    {"no-useless-concat", "f('a' + b + 'c', 1 + 'a', 'a' + 'b'.length, 'a' - 'b', 'a' + (b * 'c'));", nil},

    {"no-irregular-whitespace", "f('\u00a0', '\u00a0');\u00a0f('\u00a0');\u2003", []string{"\u00a0", "\u2003"}},
    {"no-irregular-whitespace", "\u00a0f('a');", []string{"\u00a0"}},
  } {
    file := parseTSXFile(t, "/virtual/test.tsx", row.source)
    findings := NewEngine(RuleConfig{row.rule: SeverityError}).Run([]*shimast.SourceFile{file}, nil)
    var got []string
    for _, finding := range findings {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }
}
