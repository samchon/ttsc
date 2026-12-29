package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestSmallCoreRulesReadEverySpellingOfAReference verifies small core rules
// judge a reference by what it names, not by one way to write it.
//
// `a.b`, `a["b"]` and `a.#b` are read by several rules. A rule that sees only
// the first misses the second, and one that drops the private name takes two
// different members for the same.
//
//  1. Run each rule on the forms it must report and on their nearest twins.
//  2. Require the exact text of every finding, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed source and returns its findings.
// @evidence contracts/testing.md#independent-expectations The run-time meaning of each authored form decides the row, as the upstream rules document it.
// @evidence contracts/testing.md#distinguishing-cases Private names, static and dynamic keys, spreads, scopes and ambient code stand beside the nearest form with the other result.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestSmallCoreRulesReadEverySpellingOfAReference(t *testing.T) {
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    {"no-self-compare", "class A { #a; #b; f() { return this.#a === this.#a; } }", []string{"this.#a === this.#a"}},
    {"no-self-compare", "class A { #a; #b; f() { return this.#a === this.#b || this.#a === this['#a']; } }", nil},
    {"no-self-compare", "a.b === a['b']; a[b] < a[(b)]; a?.b !== a.b; a[0] == a[0]; null === null;", []string{"a.b === a['b']", "a[b] < a[(b)]", "a?.b !== a.b", "a[0] == a[0]", "null === null"}},
    // Two calls may return two values, which the page of the rule gives as the
    // reason to accept them against upstream.
    {"no-self-compare", "a.b === a[b]; a[b] === a[c]; a.b === b; a() === a(); a[b()] === a[b()]; a === (a as T); 1 === '1'; a + a;", nil},

    {"no-self-assign", "a &&= a; a ||= a; a ??= a; a.b = a['b']; this.a = (this.a);", []string{"a &&= a", "a ||= a", "a ??= a", "a.b = a['b']", "this.a = (this.a)"}},
    {"no-self-assign", "a += a; a -= a; a = b; a = a as T; a = a!; a.b = c.b;", nil},
    {"no-self-assign", "[a, b] = [a, c]; [, b] = [a, b]; [a, ...b] = [c, ...b]; [[a]] = [[a]]; [a.b] = [a.b];", []string{"a", "b", "b", "a", "a.b"}},
    {"no-self-assign", "[a, b] = [b, a]; [...a] = [...a, b]; [a, b] = [...c, b]; [a = 1] = [a]; [a] = a; [a, b] = [];", nil},
    {"no-self-assign", "({ a } = { a }); ({ a: b, c } = { d, a: b }); ({ ['a']: b } = { a: b }); ({ a: [b] } = { a: [b] }); ({ a } = { ...b, a });", []string{"a", "b", "b", "b", "a"}},
    {"no-self-assign", "({ a } = { a, ...b }); ({ a = 1 } = { a }); ({ a: b } = { b }); ({ a } = { a() {} }); ({ a } = { a, get a() { return 1; } }); ({ ...a } = { ...a }); ({ [a]: b } = { [a]: b });", nil},

    {"no-iterator", "a.__iterator__; a['__iterator__']; a?.[`__iterator__`];", []string{"a.__iterator__", "a['__iterator__']", "a?.[`__iterator__`]"}},
    {"no-iterator", "a[__iterator__]; __iterator__; f({ __iterator__: 1 }); a['iterator'];", nil},
    {"no-proto", "a.__proto__; a['__proto__']; a.b['__proto__'] = c;", []string{"a.__proto__", "a['__proto__']", "a.b['__proto__']"}},
    {"no-proto", "a[__proto__]; f({ __proto__: b }); class A { #__proto__; f() { return this.#__proto__; } }", nil},

    {"no-throw-literal", "throw 'a';", []string{"'a'"}},
    {"no-throw-literal", "throw `a ${b}`;", []string{"`a ${b}`"}},
    {"no-throw-literal", "throw 'a' + b;", []string{"'a' + b"}},
    {"no-throw-literal", "throw { a };", []string{"{ a }"}},
    {"no-throw-literal", "throw ['a'];", []string{"['a']"}},
    {"no-throw-literal", "throw () => a;", []string{"() => a"}},
    {"no-throw-literal", "throw function () {};", []string{"function () {}"}},
    {"no-throw-literal", "throw class {};", []string{"class {}"}},
    {"no-throw-literal", "throw !a;", []string{"!a"}},
    {"no-throw-literal", "throw a++;", []string{"a++"}},
    {"no-throw-literal", "throw typeof a;", []string{"typeof a"}},
    {"no-throw-literal", "throw void 0;", []string{"void 0"}},
    {"no-throw-literal", "throw delete a.b;", []string{"delete a.b"}},
    {"no-throw-literal", "throw undefined;", []string{"undefined"}},
    {"no-throw-literal", "throw ('a' as any);", []string{"('a' as any)"}},
    {"no-throw-literal", "throw (a, 'b');", []string{"(a, 'b')"}},
    {"no-throw-literal", "throw a = 'b';", []string{"a = 'b'"}},
    {"no-throw-literal", "throw a += b;", []string{"a += b"}},
    {"no-throw-literal", "throw a && 'b';", []string{"a && 'b'"}},
    {"no-throw-literal", "throw a &&= 'b';", []string{"a &&= 'b'"}},
    {"no-throw-literal", "throw 'a' || 'b';", []string{"'a' || 'b'"}},
    {"no-throw-literal", "throw a ? 'b' : 1;", []string{"a ? 'b' : 1"}},
    // The page of the rule accepts `this` against upstream: it can be an Error.
    {"no-throw-literal", "function f() { throw a; throw a.b; throw a(); throw new A(); throw this; throw a`b`; throw a?.b; throw a!; throw (a as Error); }", nil},
    {"no-throw-literal", "async function* f() { throw import('a'); throw await import('a'); throw await a; throw yield a; }", []string{"import('a')"}},
    {"no-throw-literal", "function f() { throw ('a', b); throw a = b; throw a ??= 'b'; throw a ||= 'b'; throw a &&= b; throw 'a' && b; throw a || 'b'; throw 'a' ?? b; throw a ? b : 'c'; }", nil},

    {"no-eval", "eval(a); (eval)(a); eval?.(a); (0, eval)(a); globalThis.eval(a); window['eval'](a); global.eval(a);", []string{"eval(a)", "(eval)(a)", "eval?.(a)", "eval", "globalThis.eval(a)", "window['eval'](a)", "global.eval(a)"}},
    {"no-eval", "const b = eval; b(a); f({ eval }); window.window.eval; this.eval(a); (() => this.eval(a))(); function g(eval) { eval(a); }", []string{"eval", "eval", "window.window.eval", "this.eval(a)", "this.eval(a)", "eval(a)"}},
    {"no-eval", "a.eval(b); evaluate(a); a.window.eval(b); f({ eval: a }); class A { #eval; eval() { this.eval(a); this.#eval(a); } } new Function(a);", nil},
    {"no-eval", "export {}; this.eval(a); function g(eval, window) { f(eval); window.eval(a); }", nil},

    {"typescript/no-non-null-asserted-nullish-coalescing", "a! ?? b; (a.b!) ?? c; a! ?? b!;", []string{"a!", "a.b!", "a!"}},
    {"typescript/no-non-null-asserted-nullish-coalescing", "let b: string; b = 'c'; b! ?? ''; let d!: string; d! ?? ''; let e = f(); e! ?? ''; declare let g: string; g! ?? ''; for (const h of i) h! ?? ''; function j(k?: string) { k! ?? ''; }", []string{"b!", "d!", "e!", "g!", "h!", "k!"}},
    {"typescript/no-non-null-asserted-nullish-coalescing", "a ?? b!; a!.b ?? c; a! || b; a! && b; let d: string; d! ?? ''; d = 'e'; let f: string; { let f = 1; f = 2; } f! ?? '';", nil},

    {"typescript/no-unsafe-declaration-merging", "interface A {} class A {} namespace N { class B {} interface B {} } function f() { class C {} interface C {} }", []string{"interface A {}", "interface B {}", "interface C {}"}},
    {"typescript/no-unsafe-declaration-merging", "class A {} namespace N { interface A {} class B {} } interface B {} function f() { interface A {} } interface C {} interface C {}", nil},

    {"typescript/no-dynamic-delete", "delete a[b]; delete (a[b]); delete a[-b]; delete a[+1]; delete a['b' + c]; delete a[b()];", []string{"delete a[b]", "delete (a[b])", "delete a[-b]", "delete a[+1]", "delete a['b' + c]", "delete a[b()]"}},
    // Upstream accepts a string or a number literal alone.
    {"typescript/no-dynamic-delete", "delete a[`b`]; delete a[(`b`)]; delete a[`b${c}`];", []string{"delete a[`b`]", "delete a[(`b`)]", "delete a[`b${c}`]"}},
    {"typescript/no-dynamic-delete", "delete a[-1]; delete a[1]; delete a['b']; delete a[('b')]; delete a.b; delete a[b].c;", nil},

    {"prefer-named-capture-group", "f(/(a)/, /(?i:(a))/, /[(](a)/, /\\((a)/, /[[a]b](a)/v);", []string{"/(a)/", "/(?i:(a))/", "/[(](a)/", "/\\((a)/", "/[[a]b](a)/v"}},
    {"prefer-named-capture-group", "f(/(?i:a)/, /(?-i:a)/, /(?:a)/, /(?<a>b)/, /(?=a)(?!b)(?<=c)(?<!d)/, /[(a)]/, /\\(a\\)/, /[\\](]/);", nil},
    {"prefer-named-capture-group", "f(/(a(b))(?<c>d)(e)/, new RegExp('(a)'), RegExp(`(a)`, b), new window.RegExp('(a)'), RegExp(/(a)/));", []string{"/(a(b))(?<c>d)(e)/", "/(a(b))(?<c>d)(e)/", "/(a(b))(?<c>d)(e)/", "new RegExp('(a)')", "RegExp(`(a)`, b)", "new window.RegExp('(a)')", "/(a)/"}},
    {"prefer-named-capture-group", "new RegExp; RegExp(a); RegExp('(a'); RegExp('a)(b'); RegExp('(?:a)'); new A('(a)'); a.RegExp('(a)'); window.A('(a)'); globalThis[a]('(a)'); function f(RegExp) { RegExp('(a)'); }", nil},

    {"prefer-rest-params", "function f() { return arguments; } function g() { return arguments[0]; } function h() { return { arguments }; } class A { constructor() { f(arguments); } b() { arguments; } }", []string{"arguments", "arguments", "arguments", "arguments", "arguments"}},
    {"prefer-rest-params", "function f() { return () => arguments[0]; } function g(a = arguments) {} function h(a = arguments) { arguments[0]; arguments[1]; }", []string{"arguments", "arguments", "arguments", "arguments", "arguments"}},
    {"prefer-rest-params", "function f() { arguments.length; a.arguments; f({ arguments: 1 }); const { arguments: b } = a; } () => arguments; arguments; function g(): void; function h(arguments) { arguments[0]; } function i() { var arguments = a; arguments[0]; }", nil},

    {"prefer-rest-params", "function f() { return { [arguments[0]]() {} }; } function g() { class A { @h(arguments) b() {} } } f({ [arguments[1]]() {} });", []string{"arguments", "arguments"}},
    {"prefer-rest-params", "f(function () { arguments; }); f({ get a() { return arguments; }, set a(v) { arguments; } });", []string{"arguments", "arguments", "arguments"}},

    {"no-bitwise", "a & b; a | b; a ^ b; a << b; a >> b; a >>> b; a &= b; a |= b; a ^= b; a <<= b; a >>= b; a >>>= b; ~a;", []string{"a & b", "a | b", "a ^ b", "a << b", "a >> b", "a >>> b", "a &= b", "a |= b", "a ^= b", "a <<= b", "a >>= b", "a >>>= b", "~a"}},
    {"no-bitwise", "!a; -a; a && b; a || b; a &&= b; a < b; type A = B | C;", nil},
    {"no-caller", "arguments.callee; arguments.caller;", []string{"arguments.callee", "arguments.caller"}},
    {"no-caller", "(arguments).callee;", []string{"(arguments).callee"}},
    {"no-caller", "arguments.length; a.callee; a.arguments.callee;", nil},
    {"no-case-declarations", "switch (a) { case 1: const b = 1; let c; default: function d() {} class E {} }", []string{"const b = 1;", "let c;", "function d() {}", "class E {}"}},
    {"no-case-declarations", "switch (a) { case 1: var b; { let c; } case 2: { class D {} } default: f(); }", nil},
    {"no-eq-null", "a == null; null == a; a != null; a == (null);", []string{"a == null", "null == a", "a != null", "a == (null)"}},
    {"no-eq-null", "a === null; a !== null; a == undefined; a < null;", nil},
    {"no-lone-blocks", "{ a(); } { var b; } { { c(); } } namespace N { { d(); } }", []string{"{ a(); }", "{ var b; }", "{ { c(); } }", "{ c(); }", "{ d(); }"}},
    {"no-lone-blocks", "{} { const a = 1; } { let b; } { class A {} } { function f() {} } { enum E {} } { type T = 1; } { interface I {} } if (a) { b(); } a: { b(); }", nil},
    {"no-lone-blocks", "switch (a) { case 1: { b(); } break; case 2: { b(); } case 3: { let c; } break; default: c(); { d(); } }", []string{"{ b(); }", "{ d(); }"}},
    // Alone in the body of a function, a block limits no scope of its own.
    {"no-lone-blocks", "function f() { { let a; } } () => { { class A {} } };", []string{"{ let a; }", "{ class A {} }"}},
    {"no-lone-blocks", "function f() { { let a; } { let b; } } function g() { h(); { let a; } }", nil},
    {"no-lonely-if", "if (a) {} else { if (b) {} } if (a) {} else { if (b) {} else {} }", []string{"if (b) {}", "if (b) {} else {}"}},
    {"no-lonely-if", "if (a) { if (b) {} } if (a) {} else if (b) {} if (a) {} else { if (b) {} c(); } while (a) { if (b) {} }", nil},
    {"no-negated-condition", "if (!a) {} else {} if (a != b) {} else {} !a ? b : c; (a !== b) ? c : d;", []string{"if (!a) {} else {}", "if (a != b) {} else {}", "!a ? b : c", "(a !== b) ? c : d"}},
    {"no-negated-condition", "if (!a) {} if (!a) {} else if (b) {} if (a) {} else {} -a ? b : c; a === b ? c : d; !a || b ? c : d;", nil},
    {"no-nested-ternary", "a ? b ? 1 : 2 : 3; a ? 1 : (b ? 2 : 3);", []string{"a ? b ? 1 : 2 : 3", "a ? 1 : (b ? 2 : 3)"}},
    {"no-nested-ternary", "(a ? b : c) ? 1 : 2; a ? f(b ? 1 : 2) : 3;", nil},
    {"no-new", "new A(); (new A());", []string{"new A();", "(new A());"}},
    {"no-new", "const a = new A(); f(new A()); new A().b();", nil},
    {"no-new-func", "new Function('a'); Function('a'); new (Function)('a');", []string{"new Function('a')", "Function('a')", "new (Function)('a')"}},
    {"no-new-func", "new Functions(); a.Function(); Function; new A(Function); new Function.call(a); Function.toString();", nil},
    {"no-new-func", "Function.call(a, 'b'); Function.apply(a, ['b']); Function.bind(a)('b'); new globalThis.Function('a');", []string{"Function.call(a, 'b')", "Function.apply(a, ['b'])", "Function.bind(a)", "new globalThis.Function('a')"}},
    {"no-new-func", "Function['call'](a, 'b'); Function[call](a, 'b');", []string{"Function['call'](a, 'b')"}},
    {"no-object-constructor", "new Object(); new Object; Object(); (Object)();", []string{"new Object()", "new Object", "Object()", "(Object)()"}},
    {"no-object-constructor", "new Object(1); Object(a); a.Object(); new A();", nil},
    {"no-array-constructor", "new Array(); new Array; Array(1, 2); (Array)(); Array(...a); Array?.();", []string{"new Array()", "new Array", "Array(1, 2)", "(Array)()", "Array(...a)", "Array?.()"}},
    {"no-array-constructor", "new Array(1); Array(a); new Array<string>(); Array<string>(); a.Array(); new A();", nil},
    {"no-new-wrappers", "new String('a'); new (Number)(1); new Boolean; new window.String('a');", []string{"new String('a')", "new (Number)(1)", "new Boolean", "new window.String('a')"}},
    {"no-new-wrappers", "String('a'); new Symbol(); new a.String('a');", nil},
    {"no-obj-calls", "Math(); (JSON)(); new Reflect(); Atomics?.(); new Intl(); globalThis.Math();", []string{"Math()", "(JSON)()", "new Reflect()", "Atomics?.()", "new Intl()", "globalThis.Math()"}},
    {"no-obj-calls", "Math.abs(a); new Intl.Collator(); a.JSON();", nil},
    {"radix", "parseInt(a); (parseInt)(a); Number.parseInt(a); Number['parseInt'](a); globalThis.parseInt(a);", []string{"parseInt(a)", "(parseInt)(a)", "Number.parseInt(a)", "Number['parseInt'](a)", "globalThis.parseInt(a)"}},
    {"radix", "parseInt(); parseInt(a, -10); parseInt(a, +1); parseInt(a, (37));", []string{"parseInt()", "-10", "+1", "37"}},
    {"radix", "a.parseInt(b); Number.parseFloat(a); parseInt(a, b); parseInt(...a); parseInt(a, ...b); parseInt(a, +10); parseInt(a, -b);", nil},
    {"no-async-promise-executor", "new (Promise)(async () => {});", []string{"async () => {}"}},
    {"use-isnan", "a === Number['NaN']; (NaN) === a;", []string{"a === Number['NaN']", "(NaN) === a"}},
    {"no-undef-init", "let a = (undefined);", []string{"(undefined)"}},
    // One `var` lives through every turn of a loop, so the value empties it.
    {"no-undef-init", "for (;;) { var a = undefined; } while (b) { if (c) { var d = undefined; } }", nil},
    {"no-undef-init", "for (;;) { let a = undefined; } while (b) { f(() => { var c = undefined; }); } for (var d = undefined; ; ) {} var e = undefined;", []string{"undefined", "undefined", "undefined", "undefined"}},

    // A declaration of the file takes the name of the built-in, an ambient one
    // states that the built-in exists.
    {"no-new-func", "import { Function } from 'a'; new Function('a'); Function.call(b);", nil},
    {"no-object-constructor", "function f(Object) { return new Object(); }", nil},
    {"no-array-constructor", "class Array {} new Array();", nil},
    {"no-new-wrappers", "import { String } from 'a'; new String('a');", nil},
    {"no-obj-calls", "function f(Math) { Math(); } { const JSON = f; JSON(); }", nil},
    {"radix", "import { parseInt } from 'a'; parseInt(b); function f(Number) { Number.parseInt(b); }", nil},
    {"no-async-promise-executor", "import Promise from 'a'; new Promise(async () => {});", nil},
    {"use-isnan", "function f(NaN, Number) { return a === NaN || a === Number.NaN; }", nil},
    {"no-undef-init", "function f(undefined) { let a = undefined; }", nil},
    {"prefer-exponentiation-operator", "import { Math } from 'a'; Math.pow(b, c);", nil},
    {"no-obj-calls", "declare const Math: any; Math();", []string{"Math()"}},

    {"no-empty-pattern", "const {} = a; const [] = a; function f({}, [[]]) {} ({} = a); [] = a; ({ b: {}, c: [] = d } = a); for ({} of a) {}", []string{"{}", "[]", "{}", "[]", "{}", "[]", "{}", "[]", "{}"}},
    {"no-empty-pattern", "const a = {}; f([], { b: {} }); const { c = {} } = a; ({ c = {}, d: b = [] } = a); ({}).b = a; [{}[c]] = a;", nil},
    {"no-unneeded-ternary", "a ? true : false; a ? (true) : true; a() ? false : false;", []string{"a ? true : false", "a ? (true) : true", "a() ? false : false"}},
    {"no-unneeded-ternary", "a ? true : b; a ? 1 : 1; a ? b : false;", nil},
    {"no-octal-escape", "f('\\7'); f('\\251'); f('\\01'); f('\\08'); f('\\\\\\1');", []string{"'\\7'", "'\\251'", "'\\01'", "'\\08'", "'\\\\\\1'"}},
    {"no-octal-escape", "f('\\0'); f('\\0a'); f('\\\\1'); f('\\8'); f('\\n1'); f('1');", nil},
    {"no-plusplus", "a++; ++a; a--; --a;", []string{"a++", "++a", "a--", "--a"}},
    {"no-plusplus", "-a; +a; !a; a += 1; a + +b;", nil},
    {"yoda", "1 === a; (1) === a; 'a' < b; null != a;", []string{"1 === a", "(1) === a", "'a' < b", "null != a"}},
    {"yoda", "1 === 2; a === 1; a === b; 1 + a; 1 === -1; a < -1; -a === b;", nil},
    {"yoda", "-1 < a; (-(1)) === a; -a === b;", []string{"-1 < a", "(-(1)) === a"}},
    {"prefer-exponentiation-operator", "Math.pow(a, b); (Math)['pow'](a, b); Math?.pow(a, b);", []string{"Math.pow(a, b)", "(Math)['pow'](a, b)", "Math?.pow(a, b)"}},
    {"prefer-exponentiation-operator", "Math.max(a, b); a.pow(b); pow(a, b); a ** b; Math.pow;", nil},

    {"init-declarations", "let a, b = 1, c: string; var d; for (let i, j = 0; ; ) { let k; } function f() { let e; }", []string{"a", "c: string", "d", "k", "e"}},
    {"init-declarations", "declare let a: string; declare namespace N { let b: string; } declare global { var c: string; } for (const d of e) {} for (let f in g) {} for (var h of i) {} let j = 1;", nil},

    {"grouped-accessor-pairs", "class A { get #a() { return 1; } b; set #a(v) {} get ['c']() { return 1; } d; set c(v) {} }", []string{"set #a(v) {}", "set c(v) {}"}},
    {"grouped-accessor-pairs", "f({ get [`a`]() { return 1; }, b: 1, set 'a'(v) {}, get 1() { return 1; }, c: 1, set [1](v) {} });", []string{"set 'a'(v) {}", "set [1](v) {}"}},
    {"grouped-accessor-pairs", "class A { get #a() { return 1; } b; set '#a'(v) {} static get c() { return 1; } d; set c(v) {} static get [e]() { return 1; } f; set [e](v) {} get #g() { return 1; } set #g(v) {} }", nil},
    {"grouped-accessor-pairs", "class A { get [a.b]() { return 1; } c; set [ a . b ](v) {} } f({ get [d]() { return 1; }, e: 1, set [(d)](v) {} });", []string{"set [ a . b ](v) {}", "set [(d)](v) {}"}},
    {"grouped-accessor-pairs", "f({ get [a]() { return 1; }, b: 1, set [c](v) {}, set a(v) {}, set ['a'](v) {} }); class D { get e() { return 1; } get e() { return 2; } f; set e(v) {} } class G { get h() { return 1; } i; get h() { return 2; } }", nil},
  } {
    engine, err := newRuleSnapshotEngine(row.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    findings := engine.Run([]*shimast.SourceFile{parseTS(t, row.source)}, nil)
    var got []string
    for _, finding := range findings {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }

  // The message names the group, since one pattern can hold several.
  if got, want := regexpUnnamedCaptures("(a(b))(?<c>d)(e)"), []string{"(a(b))", "(b)", "(e)"}; !reflect.DeepEqual(got, want) {
    t.Errorf("the pattern has the unnamed groups %q, want %q", got, want)
  }
}
