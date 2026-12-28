package linthost

import (
  "encoding/json"
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestUnicornNoRulesFollowTheirDocumentation verifies the unicorn rules that
// forbid a form report every documented spelling of it and nothing they allow.
//
// Each rule once looked for one shape. `(a, b) => a + b` was a reducer to
// rewrite, reading a cookie was writing one, and `module.exports = class {}`,
// `(await a)[0]` or `new Set(a ?? [])` passed.
//
//  1. Give each rule the forms its documentation lists as failures.
//  2. Give it the forms its documentation allows, next to them.
//  3. Compare the reported text of each source, in order.
//  4. Repeat the reducer and the comparison under their options, and require
//     that an option of another type is refused.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TypeScript and returns its findings.
// @evidence contracts/testing.md#independent-expectations The documentation of each eslint-plugin-unicorn rule decides every authored row.
// @evidence contracts/testing.md#distinguishing-cases Every rule has a row it reports and a row of the nearest forms it must leave alone, and both options change the answer of one source.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornNoRulesFollowTheirDocumentation(t *testing.T) {
  rows := []struct {
    rule, options, source string
    want                  []string
  }{
    {"unicorn/no-array-reduce", "", "a.reduce(f); a.reduceRight((b, c) => ({ ...b, c }), {}); a.reduce((b, c) => { d(); return b + c; }); a.reduce((b, c) => b && c); [].reduce.call(a, f); Array.prototype.reduceRight.apply(a, b);", []string{"a.reduce(f)", "a.reduceRight((b, c) => ({ ...b, c }), {})", "a.reduce((b, c) => { d(); return b + c; })", "a.reduce((b, c) => b && c)", "[].reduce.call(a, f)", "Array.prototype.reduceRight.apply(a, b)"}},
    {"unicorn/no-array-reduce", "", "a.reduce((b, c) => b + c); a.reduce((b, c) => (b * c), 1); a.reduce(function (b, c) { return b | c; }); [].reduce.call(a, (b, c) => b + c); a.reduce(); a.reduce('b'); a.reduce(f, 1, 2); a.reduce(...b); a.reduce; reduce(f); a.b.call(c, f);", nil},
    {"unicorn/no-array-reduce", `{"allowSimpleOperations":false}`, "a.reduce((b, c) => b + c);", []string{"a.reduce((b, c) => b + c)"}},
    {"unicorn/no-document-cookie", "", "document.cookie = a; window.document.cookie += b; document['cookie'] = c;", []string{"document.cookie", "window.document.cookie", "document['cookie']"}},
    {"unicorn/no-document-cookie", "", "a = document.cookie; f(document.cookie); document.cookie.b = 1; c.document.cookie = d; { const document = e; document.cookie = f; }", nil},
    {"unicorn/no-for-loop", "", "for (let i = 0; i < a.length; i++) { f(a[i]); } for (let i = 0; b.length > i; ++i) { f(b[i], i); } for (let i = 0; i < c.length; i += 1) { c[i].d = 1; }", []string{"for (let i = 0; i < a.length; i++) { f(a[i]); }", "for (let i = 0; b.length > i; ++i) { f(b[i], i); }", "for (let i = 0; i < c.length; i += 1) { c[i].d = 1; }"}},
    {"unicorn/no-for-loop", "", "for (let i = 0; i < a.length; i++) f(a[i]); for (let i = 0; i < a.length; i++) { f(i); } for (let i = 0; i < a.length; i++) { a[i] = 1; } for (let i = 0; i < a.length; i++) { f(a[i], a[i + 1]); } for (let i = 0; i < a.length; i++) { f(a[i]); i++; } for (let i = 0; i < a.length; i++) { f(a[i]); a.push(1); } for (let i = 0; i < a.length; i++) { delete a[i]; } for (let i = 1; i < a.length; i++) { f(a[i]); } for (let i = 0; i < a.length; i += 2) { f(a[i]); } for (let i = 0; i < n; i++) { f(a[i]); } for (let i = 0; i <= a.length; i++) { f(a[i]); }", nil},
    {"unicorn/no-for-loop", "", "for (let i = 0; i < a.length; i++) { f(a[i]); b.forEach((c, i) => { i++; }); }", []string{"for (let i = 0; i < a.length; i++) { f(a[i]); b.forEach((c, i) => { i++; }); }"}},
    {"unicorn/no-for-loop", "", "for (let i = 0; i < a.length; i++) { b.forEach((c, i) => f(a[i])); } for (let i = 0; i < a.length; i++) { f(a[i]); b.forEach((c, i) => f(a[i])); }", nil},
    {"unicorn/no-for-loop", "", "for (let i = 0, n = a.length; i < n; i++) { f(a[i]); } for (let i = 0, n = b.length; n > i; i++, n) { f(b[i], n); } for (let i = 0; i < c.length; i = i + 1) { f(c[i]); }", []string{"for (let i = 0, n = a.length; i < n; i++) { f(a[i]); }", "for (let i = 0, n = b.length; n > i; i++, n) { f(b[i], n); }", "for (let i = 0; i < c.length; i = i + 1) { f(c[i]); }"}},
    // A type that names the array is a use of it beside its elements.
    {"unicorn/no-for-loop", "", "for (let i = 0; i < a.length; i++) { f(a[i] as typeof a); } for (let i = 0; i < a.length; i++) { f(a[i] as typeof a.b); }", nil},
    {"unicorn/no-for-loop", "", "for (let i = 0; i < a.length; i++) { f(a[i] as typeof b.a); }", []string{"for (let i = 0; i < a.length; i++) { f(a[i] as typeof b.a); }"}},
    // Upstream passes the first object and reports the second, whose member it
    // cannot evaluate. `for…of` throws on both.
    {"unicorn/no-for-loop", "", "const a = { length: 1, 0: 'b' }, c = { length: d }; for (let i = 0; i < a.length; i++) { f(a[i]); } for (let i = 0; i < c.length; i++) { f(c[i]); }", nil},
    {"unicorn/no-for-loop", "", "for (let i = 0; i < a.length; (i)++) { f(a[i]); } for (let i = 0; i < b.length; i += (1)) { f(b[i]); }", []string{"for (let i = 0; i < a.length; (i)++) { f(a[i]); }", "for (let i = 0; i < b.length; i += (1)) { f(b[i]); }"}},
    {"unicorn/no-for-loop", "", "for (let i = 0, n = a.length; i < n; i++) { f(a[i]); n--; } for (let i = 0, n = a.length; i < m; i++) { f(a[i]); } for (let i = 0, n = a.length, o = 1; i < n; i++) { f(a[i]); } const s = 'a'; for (let i = 0; i < s.length; i++) { f(s[i]); }", nil},
    {"unicorn/no-null", "", "const a = null; if (b == null) {} f(null); Object.create(null, null); useRef(b, null); c.insertBefore(null, null);", []string{"null", "null", "null", "null", "null", "null"}},
    {"unicorn/no-null", "", "if (a === null || (null) !== b) {} Object.create(null); Object.create(null, c); useRef(null); React.useRef(null); d.insertBefore(e, null); let f: string | null;", nil},
    {"unicorn/no-null", `{"checkStrictEquality":true}`, "a === null; null !== b;", []string{"null", "null"}},
    {"unicorn/no-nested-ternary", "", "a ? b : c ? d : e; f ? (g ? h : (i ? j : k)) : l; m ? n ? 1 : 2 : 3;", []string{"c ? d : e", "i ? j : k", "n ? 1 : 2"}},
    {"unicorn/no-nested-ternary", "", "a ? b : (c ? d : e); (f ? g : h) ? 1 : 2; i ? j : k; l ? [m ? 1 : 2] : 3;", nil},
    {"unicorn/no-process-exit", "", "process.exit(); process.exit(1); process.once.b(() => process.exit(2)); f.on('a', () => { process.exit(3); });", []string{"process.exit()", "process.exit(1)", "process.exit(2)", "process.exit(3)"}},
    // The module exports the global object, so another name for it is the same.
    {"unicorn/no-process-exit", "", "import a from 'node:process'; import * as b from 'process'; a.exit(1); b.exit(2);", []string{"a.exit(1)", "b.exit(2)"}},
    {"unicorn/no-process-exit", "", "process.on('SIGINT', () => { process.exit(1); }); process.once('a', function () { process.exit(); }); process.exit; a.exit(); { const process = b; process.exit(); }", nil},
    {"unicorn/no-process-exit", "", "#!/usr/bin/env node\nprocess.exit(1);", nil},
    {"unicorn/no-process-exit", "", "import { a } from 'node:worker_threads'; process.exit(1);", nil},
    {"unicorn/no-process-exit", "", "const { a } = require('worker_threads'); process.exit(1);", nil},
    {"unicorn/no-array-for-each", "", "a.forEach(f); a.R.forEach(f); Children.b().forEach(f);", []string{"a.forEach(f)", "a.R.forEach(f)", "Children.b().forEach(f)"}},
    {"unicorn/no-array-for-each", "", "React.Children.forEach(a, f); Children.forEach(a, f); (R).forEach(f, a); Effect.forEach(a, f); pIteration.forEach(a, f); a.forEach; forEach(f);", nil},
    {"unicorn/no-object-as-default-parameter", "", "function f(a = { b: 1 }) {} class A { constructor(b = { c: 1 }) {} }", []string{"a = { b: 1 }", "b = { c: 1 }"}},
    {"unicorn/no-object-as-default-parameter", "", "class A { constructor(private b = { c: 1 }, readonly d = { e: 1 }) {} } function f(a = {}, { b } = { b: 1 }, c = [1]) {}", nil},
    {"unicorn/no-anonymous-default-export", "", "export default function (a: string): void; export default function (a: unknown) {}", []string{"export default function (a: unknown) {}"}},
    {"unicorn/no-anonymous-default-export", "", "module.exports = class {}; exports = () => {}; module.exports = function () {};", []string{"module.exports = class {}", "exports = () => {}", "module.exports = function () {}"}},
    {"unicorn/no-anonymous-default-export", "", "module.exports = class A {}; module.exports.a = () => {}; exports.b = class {}; if (c) { module.exports = () => {}; } module.exports = d;", nil},
    {"unicorn/no-empty-file", "", "'use strict'; { ; {} }", []string{"'use strict';"}},
    {"unicorn/no-empty-file", "", "// a\n", []string{"/"}},
    {"unicorn/no-empty-file", "", "/// <reference types=\"node\" />\n", nil},
    {"unicorn/no-empty-file", "", "{ f(); }", nil},
    {"unicorn/no-magic-array-flat-depth", "", "a.flat(2); a.flat(99); /* b */ a.flat(3) /* c */;", []string{"a.flat(2)", "a.flat(99)", "a.flat(3)"}},
    {"unicorn/no-magic-array-flat-depth", "", "a.flat(/* b */ 2); a.flat(3 /* c */); a.flat(1); a.flat(Infinity); a.flat(d); a.flat(); a.flat(2, e);", nil},

    {"unicorn/no-await-expression-member", "", "async () => { (await a).b; (await a)[0]; (await a).c(); }", []string{"(await a).b", "(await a)[0]", "(await a).c"}},
    {"unicorn/no-await-expression-member", "", "async () => { const { b } = await a; await a.b; await a[0]; [await a]; c[await a]; }", nil},
    {"unicorn/no-await-in-promise-methods", "", "async () => { Promise.all([await a, b, (await c)]); Promise.any([await d]); }", []string{"await a", "await c", "await d"}},
    {"unicorn/no-await-in-promise-methods", "", "async () => { Promise.all([a, [await b]]); Promise.resolve([await a]); Promise.all(await a); { const Promise = c; Promise.all([await a]); } }", nil},
    {"unicorn/no-negated-condition", "", "if (!a) {} else {} if (a != b) {} else {} if (a) {} else if (!b) {} else {} !a ? b : c; (a !== b) ? c : d;", []string{"if (!a) {} else {}", "if (a != b) {} else {}", "if (!b) {} else {}", "!a ? b : c", "(a !== b) ? c : d"}},
    {"unicorn/no-negated-condition", "", "if (!a) {} if (!a) {} else if (b) {} if (a) {} else {} if (!a && b) {} else {} a === b ? c : d; !a || b;", nil},
    {"unicorn/no-negation-in-equality-check", "", "!a === b; !a !== b; !a == b; !a != b;", []string{"!a === b", "!a !== b", "!a == b", "!a != b"}},
    {"unicorn/no-negation-in-equality-check", "", "a === !b; !(a === b); (!a) === b; !!a === b; -a === b; !a < b; !a && b;", nil},
    {"unicorn/no-new-buffer", "", "new Buffer(1); new Buffer;", []string{"new Buffer(1)", "new Buffer"}},
    {"unicorn/no-new-buffer", "", "Buffer.from(a); Buffer(1); new a.Buffer(1); new ArrayBuffer(1);", nil},
    {"unicorn/no-unnecessary-array-flat-depth", "", "a.flat(1); a?.flat((1));", []string{"a.flat(1)", "a?.flat((1))"}},
    {"unicorn/no-unnecessary-array-flat-depth", "", "a.flat(); a.flat(2); a.flat(1, b); a.flat(b); flat(1); a.flat('1'); a.flatMap(1);", nil},
    {"unicorn/no-unnecessary-await", "", "async () => { await await a; await [a, b]; await (() => a); await function () {}; await class {}; await (a + b); await (a === b); await !a; await a++; await typeof a; await void a; await (a, 1); }", []string{"await await a", "await [a, b]", "await (() => a)", "await function () {}", "await class {}", "await (a + b)", "await (a === b)", "await !a", "await a++", "await typeof a", "await void a", "await (a, 1)"}},
    {"unicorn/no-unnecessary-await", "", "async () => { await a; await a(); await (a || 1); await (a && 1); await (a ?? 1); await (a = 1); await (a ??= 1); await (1, a); await new A(); await (a ? 1 : 2); await import('a'); }", nil},
    {"unicorn/no-useless-error-capture-stack-trace", "", "class A extends Error { constructor() { super(); Error.captureStackTrace(this, A); Error.captureStackTrace(this, new.target); globalThis.Error.captureStackTrace(this, this.constructor); } } (class B extends TypeError { constructor() { super(); if (a) Error.captureStackTrace(this, B); } });", []string{"Error.captureStackTrace(this, A)", "Error.captureStackTrace(this, new.target)", "globalThis.Error.captureStackTrace(this, this.constructor)", "Error.captureStackTrace(this, B)"}},
    {"unicorn/no-useless-error-capture-stack-trace", "", "class A { constructor() { Error.captureStackTrace(this, A); } } class B extends A { constructor() { super(); Error.captureStackTrace(this, B); } } class C extends Error { constructor(a) { super(); Error.captureStackTrace(this); Error.captureStackTrace(this, C, a); Error.captureStackTrace(a, C); Error.captureStackTrace(this, a); (function () { Error.captureStackTrace(this, C); })(); } d() { Error.captureStackTrace(this, C); } } function e() { Error.captureStackTrace(this, e); } { class Error {} class F extends Error { constructor() { super(); Error.captureStackTrace(this, F); } } }", nil},
    {"unicorn/no-useless-error-capture-stack-trace", "", "class A extends Error { constructor(A) { super(); Error.captureStackTrace(this, A); } }", nil},
    {"unicorn/no-useless-error-capture-stack-trace", "", "class A extends Error { constructor() { super(); Error.captureStackTrace(this, this.create); Error.captureStackTrace(this, this['constructor']); } }", nil},
    {"unicorn/no-named-default", "", "import { default as a, 'default' as b } from 'c'; export { d as default };", []string{"default as a", "'default' as b", "d as default"}},
    {"unicorn/no-named-default", "", "import a, { b as c } from 'd'; export { e as default } from 'f'; export type { g as default }; export { h };", nil},
    {"unicorn/no-invalid-remove-event-listener", "", "a.removeEventListener('b', () => {}); a.removeEventListener('b', c.bind(d)); a.removeEventListener('b', function () {}, e);", []string{"a.removeEventListener('b', () => {})", "a.removeEventListener('b', c.bind(d))", "a.removeEventListener('b', function () {}, e)"}},
    {"unicorn/no-invalid-remove-event-listener", "", "a.removeEventListener('b', c); a.removeEventListener('b', d()); a.removeEventListener('b', bind(c)); a.addEventListener('b', c.bind(d)); a.removeEventListener('b');", nil},
    {"unicorn/no-useless-collection-argument", "", "new Set([]); new Map(null); new WeakSet(undefined); new Set(''); new WeakMap(a ?? []); new Set(a ?? undefined);", []string{"new Set([])", "new Map(null)", "new WeakSet(undefined)", "new Set('')", "new WeakMap(a ?? [])", "new Set(a ?? undefined)"}},
    {"unicorn/no-useless-collection-argument", "", "new Set(); new Set([a]); new Set('b'); new Set(a ?? [b]); new Set(a || []); new Array([]); { class Set {} new Set([]); }", nil},
    {"unicorn/no-useless-iterator-to-array", "", "for (const b of a.toArray()) {} [...a.toArray()]; new Set(a.toArray()); new Uint8Array(a.toArray()); Promise.all(a.toArray()); Object.fromEntries(a.toArray()); Array.from(a.toArray(), f); function* g() { yield* (a.toArray()); } a.toArray().some(f);", []string{"a.toArray()", "a.toArray()", "a.toArray()", "a.toArray()", "a.toArray()", "a.toArray()", "a.toArray()", "a.toArray()", "a.toArray()"}},
    {"unicorn/no-useless-iterator-to-array", "", "const b = a.toArray(); a.toArray().length; a.toArray()[0]; a.toArray().map(f); a.toArray(1); for (const c of [...a.values()]) {} async () => { for (const d of await a.toArray()) {} }; function* g() { yield a.toArray(); } h(a.toArray()); new Set(a.toArray(), 1); { class Set {} new Set(a.toArray()); }", nil},
    {"unicorn/no-useless-spread", "", "[a, ...[b, c]]; f(...[a], b); ({ a, ...{ b } }); new Set([...a]); Promise.all([...a]); for (const b of [...a]) {} function* g() { yield* [...a]; } [...a.toSorted()]; [...Object.keys(a)];", []string{"...[b, c]", "...[a]", "...{ b }", "[...a]", "[...a]", "[...a]", "[...a]", "[...a.toSorted()]", "[...Object.keys(a)]"}},
    {"unicorn/no-useless-spread", "", "[...a]; [...a, b]; ({ ...a }); f(...a); new Set([...a, b]); new Set([...a], 1); g([...a]); [...a.map(f)]; [...a.slice()]; [...b.keys()]; [...a.toSorted(), c]; { class Set {} new Set([...a]); }", nil},
    {"unicorn/no-unnecessary-array-splice-count", "", "a.splice(1, a.length); a.toSpliced(1, Number.POSITIVE_INFINITY);", []string{"a.length", "Number.POSITIVE_INFINITY"}},
    {"unicorn/no-unnecessary-array-splice-count", "", "a.splice(...b, a.length); a.splice(1, Number.MAX_VALUE); a.splice(1, b.POSITIVE_INFINITY);", nil},
    {"unicorn/no-unnecessary-slice-end", "", "a.slice(1, a.length); a.slice(1, Number.POSITIVE_INFINITY);", []string{"a.length", "Number.POSITIVE_INFINITY"}},
    {"unicorn/no-unnecessary-slice-end", "", "a.slice(...b, Infinity); a.slice(1, Number.MAX_VALUE);", nil},
  }
  for _, row := range rows {
    engine, err := newRuleSnapshotEngine(row.rule, json.RawMessage(row.options))
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTSFile(t, "/virtual/main.ts", row.source)}, nil) {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s %s on %q reports %q, want %q", row.rule, row.options, row.source, got, row.want)
    }
  }
  for rule, options := range map[string]string{
    "unicorn/no-array-reduce": `{"allowSimpleOperations":1}`,
    "unicorn/no-null":         `{"checkStrictEquality":"b"}`,
  } {
    if _, err := newRuleSnapshotEngine(rule, json.RawMessage(options)); err == nil {
      t.Errorf("%s accepts %s", rule, options)
    }
  }
}
