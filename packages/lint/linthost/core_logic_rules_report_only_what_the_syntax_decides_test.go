package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestCoreLogicRulesReportOnlyWhatTheSyntaxDecides verifies core rules report a
// form whose outcome the syntax fixes and stay silent where a value decides.
//
// A step of unknown sign was reported as a wrong direction, and an assignment
// tested by a conditional expression could never be reported. Each guess costs
// a user a correct line, and each gap hides the defect the rule is named for.
//
//  1. Run each rule on silent and reported forms.
//  2. Require the exact text of every finding, in order.
//  3. Require the form that no-implicit-coercion proposes for each coercion.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed source and returns its findings.
// @evidence contracts/testing.md#independent-expectations The run-time meaning of each authored form decides its row, as ESLint documents it.
// @evidence contracts/testing.md#distinguishing-cases Known and unknown steps, constant and variable operands, and each unsafe use of a chain beside its safe twin separate the branches.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestCoreLogicRulesReportOnlyWhatTheSyntaxDecides(t *testing.T) {
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    {"for-direction", "for (; i < 9; i--) {} for (; i <= 9; --i) {} for (; i > 0; i++) {} for (; i >= 0; i += 2) {}", []string{"i--", "--i", "i++", "i += 2"}},
    {"for-direction", "for (; n > i; i--) {} for (; 0 < i; i++) {} for (; (i < 9); (i -= +1)) {}", []string{"i--", "i++", "(i -= +1)"}},
    {"for-direction", "for (; i > 0; i += step) {} for (; i < 9; i -= f()) {} for (; i < 9; i -= -step) {} for (; i < 9; i -= 0) {}", nil},
    {"for-direction", "for (; i < n; n--) {} for (; n > i; i++) {} for (; i < 9; j--) {} for (; i !== 9; i--) {} for (; i < 9; i *= 2) {}", nil},
    {"for-direction", "for (; i < 9; i -= ~1) {} for (; i < 9n; i -= 0n) {} for (; i < 9n; i -= 1n) {}", []string{"i -= 1n"}},

    {"no-cond-assign", "x((a = b) ? c : d);", []string{"a = b"}},
    {"no-cond-assign", "while (a = b) {} do {} while (a += b); for (; a = b; ) {}", []string{"a = b", "a += b", "a = b"}},
    {"no-cond-assign", "x(((a = b)) ? c : d, (a === b) ? c : d); if ((a = b)) {} for (; (a = b); ) {} for (;;) {}", nil},

    {"no-constant-condition", "if (typeof x) {} if (void x) {} if (undefined) {} if (new A()) {} if (class {}) {}", []string{"typeof x", "void x", "undefined", "new A()", "class {}"}},
    {"no-constant-condition", "if (1 === 1) {} if (!0) {} if (-1) {} if ((x, 1)) {} if (x = 1) {} if ([x]) {} if (typeof 1 === 'a') {}", []string{"1 === 1", "!0", "-1", "x, 1", "x = 1", "[x]", "typeof 1 === 'a'"}},
    {"no-constant-condition", "if (x || true) {} if (false && x) {} if (x || (y || true)) {} if (1 && 'a') {} if (x ||= true) {} if (x &&= false) {}", []string{"x || true", "false && x", "x || (y || true)", "1 && 'a'", "x ||= true", "x &&= false"}},
    {"no-constant-condition", "if (`a${x}`) {} if (`${x}a`) {} if (`${x}a${y}`) {} if (`${1}`) {} if ([1, , ...'a'] + '') {}", []string{"`a${x}`", "`${x}a`", "`${x}a${y}`", "`${1}`", "[1, , ...'a'] + ''"}},
    {"no-constant-condition", "if (`${x}`) {} if (`${x}${y}`) {} if (typeof x === 'a') {} if (x || 1) {} if (x && true) {} if (x += 1) {} if (x ??= true) {}", nil},
    {"no-constant-condition", "if ([x] == y) {} if ([x] + '') {} if ({} === {}) {} if ('a' in {}) {} if (-x) {} if (x, y) {} if (x = y) {} if (f()) {} if (x ?? 1) {}", nil},
    {"no-constant-condition", "if ((x || true) === 1) {} if ((x || true || y) === 1) {} if ((x && false && y) === 1) {} if ((x ||= true) === 1) {} if ((x &&= false) === 1) {} if (`a${x}` === 'b') {} if (x || void 0) {}", nil},
    {"no-constant-condition", "if ((true || x) === 1) {} if (x || true || y) {} if (![x]) {} if (x && void 0) {} if (x || (true || y)) {}", []string{"(true || x) === 1", "x || true || y", "![x]", "x && void 0", "x || (true || y)"}},
    {"no-constant-condition", "while (true) {} for (;;) {}", nil},
    {"no-constant-condition", "while (1) {} do {} while (true); for (; true; ) {} x(1 ? a : b);", []string{"1", "true", "true", "1"}},

    {"use-isnan", "switch (NaN) {} switch (x) { case NaN: case Number.NaN: }", []string{"NaN", "NaN", "Number.NaN"}},
    {"use-isnan", "x < NaN; NaN != x;", []string{"x < NaN", "NaN != x"}},
    {"use-isnan", "switch (x) { case 1: default: } x = NaN; x + NaN;", nil},

    {"valid-typeof", "typeof x === ''; `` != typeof x; typeof x === `strin`;", []string{"''", "``", "`strin`"}},
    {"valid-typeof", "typeof x === y; typeof x === typeof y; typeof x === `string`;", nil},

    {"no-this-before-super", "class A extends B { constructor() { super(this.a); this.b; } }", []string{"this"}},
    {"no-this-before-super", "class A extends B { constructor() { super['a']; super(super.b); super.c; } }", []string{"super['a']", "super.b"}},
    {"no-this-before-super", "class A extends B { constructor() { x(class { [this.k] = 1; }); super(); } }", []string{"this"}},
    {"no-this-before-super", "class A extends B { constructor() { x(class { [this.k]() {} get [this.l]() { return 1; } }, { [this.m]() {} }); super(); } }", []string{"this", "this", "this"}},
    {"no-this-before-super", "class A extends B { constructor() { x(class { y = this.z; static { this.w; } f() { this.v; } }); super(); } }", nil},
    {"no-this-before-super", "class A extends B { constructor() { this.a; } }", []string{"this"}},
    {"no-this-before-super", "class A { constructor() { this.a; } } class C implements D { constructor() { this.a; } }", nil},

    {"no-dupe-class-members", "class A { ['a']() {} a() {} 1() {} ['1']() {} }", []string{"a() {}", "['1']() {}"}},
    {"no-dupe-class-members", "class A { [a]() {} [a]() {} ['b']() {} static ['b']() {} get ['c']() { return 1; } set c(v) {} }", nil},

    {"no-dupe-keys", "f({ a: 1, get a() { return 1; } });", []string{"get a() { return 1; }"}},
    {"no-dupe-keys", "f({ set a(v) {}, a() {} });", []string{"a() {}"}},
    {"no-dupe-keys", "f({ get a() { return 1; }, set a(v) {}, get a() { return 2; }, a });", []string{"get a() { return 2; }", "a"}},
    {"no-dupe-keys", "f({ get a() { return 1; }, set a(v) {}, ...a, ...a, b: { a: 1 } });", nil},
    {"no-dupe-keys", "({ a: b, a: c } = d); [{ a: b, a: c }] = d; for ({ a: b, a: c } of d) {} f({ __proto__: a, ['__proto__']: 1 });", nil},
    {"no-dupe-keys", "({ a = { b: 1, b: 2 } } = d); ({ a: 1, a: 2 }).c = d; f({ ['__proto__']: 1, ['__proto__']: 2 });", []string{"b: 2", "a: 2", "['__proto__']: 2"}},
    {"no-dupe-keys", "f({ '': 1, ['']: 2, null: 3, [null]: 4, '-1': 5, [-1]: 6, 1: 7, [1n]: 8 });", []string{"['']: 2", "[null]: 4", "[-1]: 6", "[1n]: 8"}},

    {"prefer-object-spread", "Object.assign({}, a); Object.assign(({}), a, b);", []string{"Object.assign({}, a)", "Object.assign(({}), a, b)"}},
    {"prefer-object-spread", "Object.assign({}); Object.assign({ a: 1 }, b); Object.assign({ get a() { return 1; } }); Object.assign({ __proto__: a }, b);", []string{"Object.assign({})", "Object.assign({ a: 1 }, b)", "Object.assign({ get a() { return 1; } })", "Object.assign({ __proto__: a }, b)"}},
    {"prefer-object-spread", "Object.assign({}, ...a); Object.assign({}, a, ...b); Object.assign(a, b); Object.assign(a, { b: 1 }); Object.assign(a); Object.assign(); Object.assign({}, { get a() { return 1; } }); Object.assign({ set a(b) {} }, c); Object.assign({}, { __proto__: a });", nil},
    {"prefer-object-spread", "globalThis.Object.assign({}, a); function f(Object) { Object.assign({}, b); }", []string{"globalThis.Object.assign({}, a)"}},

    {"prefer-object-has-own", "Object.prototype.hasOwnProperty.call(a, k); Object.hasOwnProperty.call(a, k); ({}).hasOwnProperty.call(a, k);", []string{"Object.prototype.hasOwnProperty.call(a, k)", "Object.hasOwnProperty.call(a, k)", "({}).hasOwnProperty.call(a, k)"}},
    {"prefer-object-spread", "Object['assign']({}, a); Object[assign]({}, a);", []string{"Object['assign']({}, a)"}},
    {"prefer-object-has-own", "Object['prototype']['hasOwnProperty']['call'](a, k); Object.prototype[hasOwnProperty].call(a, k);", []string{"Object['prototype']['hasOwnProperty']['call'](a, k)"}},
    {"prefer-object-has-own", "a.hasOwnProperty.call(b, k); A.prototype.hasOwnProperty.call(b, k); ({ c: 1 }).hasOwnProperty.call(b, k); Object.hasOwn(a, k);", nil},
    {"prefer-object-has-own", "function f(Object) { Object.hasOwnProperty.call(a, k); Object.prototype.hasOwnProperty.call(a, k); }", nil},

    {"no-unsafe-optional-chaining", "new (a?.b)(); (a?.b)`c`; [...a?.b]; f(...a?.b);", []string{"(a?.b)", "(a?.b)", "a?.b", "a?.b"}},
    {"no-unsafe-optional-chaining", "x in a?.b; x instanceof a?.b; for (const x of a?.b) {} class C extends (a?.b) {}", []string{"a?.b", "a?.b", "a?.b", "(a?.b)"}},
    {"no-unsafe-optional-chaining", "const { c } = a?.b; const [d] = a?.b; ({ c } = a?.b); [d] = a?.b;", []string{"a?.b", "a?.b", "a?.b", "a?.b"}},
    {"no-unsafe-optional-chaining", "function f({ c } = a?.b) {} ([c] = a?.b) => c; const { x: { c } = a?.b, y: [d] = a?.b } = z; ({ x: { c } = a?.b } = z);", []string{"a?.b", "a?.b", "a?.b", "a?.b", "a?.b"}},
    {"no-unsafe-optional-chaining", "function f(c = a?.b, { d }) {} const { x = a?.b, y: c = a?.b } = z; const [, e = a?.b] = z;", nil},
    {"no-unsafe-optional-chaining", "(c && a?.b).d; (a?.b && c).d; (c || a?.b).d; (c ? a?.b : 1).d; (c, a?.b).d;", []string{"(c && a?.b).d", "(a?.b && c).d", "(c || a?.b).d", "(c ? a?.b : 1).d", "(c, a?.b).d"}},
    {"no-unsafe-optional-chaining", "(c ? 1 : a?.b).d; (c ?? a?.b).d;", []string{"(c ? 1 : a?.b).d", "(c ?? a?.b).d"}},
    {"no-unsafe-optional-chaining", "async () => (await a?.b).c;", []string{"(await a?.b).c"}},
    {"no-unsafe-optional-chaining", "(a?.b || c).d; (a?.b ?? c).d; (a?.b, c).d; f({ ...a?.b }); a?.b in x; const c = a?.b; c = a?.b; a?.b === c; for (const x in a?.b) {}", nil},
    {"no-unsafe-optional-chaining", "with (a?.b) {} with (a?.b || c) {}", []string{"a?.b"}},

    {"no-implicit-coercion", "'' + x; x + ''; `` + x;", []string{"'' + x", "x + ''", "`` + x"}},
    {"no-implicit-coercion", "'' + 'a'; `${x}` + ''; '' + String(x); '' + ''; 'a' + x; +1; !x; -x;", nil},
    {"no-implicit-coercion", "!!x; !(!x); +x; - -x; -(-x); x * 1; 1 * x; x - 0; x += '';", []string{"!!x", "!(!x)", "+x", "- -x", "-(-x)", "x * 1", "1 * x", "x - 0", "x += ''"}},
    {"no-implicit-coercion", "~x.indexOf(y); ~x['lastIndexOf'](y); ~(x?.indexOf(y));", []string{"~x.indexOf(y)", "~x['lastIndexOf'](y)", "~(x?.indexOf(y))"}},
    {"no-implicit-coercion", "x * 1 / y; Number(x) * 1; 1 * parseInt(x, 10); (x + y) * 1; 1 * 1; x * 2; 0 - x; x - 1; 1 - 0; parseFloat(x) - 0; -(-1); - -Number(x); +Number(x); x += 'a'; x -= 0;", nil},
    {"no-implicit-coercion", "y / (x * 1); x * 1 * y; function f(Number) { Number(x) * 1; }", []string{"x * 1", "x * 1", "Number(x) * 1"}},
    {"no-implicit-coercion", "~x; ~f(y); ~indexOf(y); ~x.search(y); ~x[indexOf](y); ~x.indexOf;", nil},
  } {
    file := parseTS(t, row.source)
    findings := NewEngine(RuleConfig{row.rule: SeverityError}).Run([]*shimast.SourceFile{file}, nil)
    var got []string
    for _, finding := range findings {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }

  _, _, findings := runRuleFindingsSnapshot(t, "no-extra-boolean-cast", "declare const x: unknown;\nif (!(!x)) {}\n", nil)
  if len(findings) != 1 {
    t.Fatalf("no-extra-boolean-cast has %d findings for a parenthesized negation, want 1", len(findings))
  }

  // The message holds the form to write instead, which must mean the same.
  for _, row := range [][2]string{
    {"!!x;", "Boolean(x)"},
    {"+x;", "Number(x)"},
    {"1 * (x);", "Number(x)"},
    {"+(x, y);", "Number((x, y))"},
    {"x.y + '';", "String(x.y)"},
    {"x.y += '';", "x.y = String(x.y)"},
    {"~x.indexOf(y);", "x.indexOf(y) !== -1"},
    // `undefined !== -1` would claim a hit in a missing list.
    {"~x?.indexOf(y);", "x?.indexOf(y) >= 0"},
  } {
    _, _, findings := runRuleFindingsSnapshot(t, "no-implicit-coercion", row[0], nil)
    want := "Unexpected implicit coercion encountered. Use `" + row[1] + "` instead."
    if len(findings) != 1 || findings[0].Message != want {
      t.Errorf("no-implicit-coercion on %q reports %+v, want %q", row[0], findings, want)
    }
  }
}
