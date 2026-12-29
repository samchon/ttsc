package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestUnicornRulesReportEveryFormOfTheirUpstream verifies the unicorn rules
// report the forms that eslint-plugin-unicorn reports beside the first one it
// documents.
//
// Each rule once knew one form of its idiom. `a.filter(f)[0]` was reported and
// `a.filter(f).shift()` was not, and a regular expression had no escapes (#3716).
//
//  1. Give each rule the further forms of its upstream rule.
//  2. Give it the near forms that ask for another value or belong to another API.
//  3. Compare the reported text of each source, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TypeScript, and a row fails when a form goes silent, a near form is reported or a chain is reported twice.
// @evidence contracts/testing.md#independent-expectations The conditions of the rules of eslint-plugin-unicorn 64.0.0 and the semantics of the JavaScript, DOM and Node functions decide each authored text.
// @evidence contracts/testing.md#distinguishing-cases Every rule has a row of forms it reports and a row of forms that differ in the index, operator, argument, receiver or place alone.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornRulesReportEveryFormOfTheirUpstream(t *testing.T) {
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    {"unicorn/escape-case", `a = [/\xa9/, /\u00ab/g, /\u{1f600}/u, /\cj/, /[\cA\cb]/];`, []string{`/\xa9/`, `/\u00ab/g`, `/\u{1f600}/u`, `/\cj/`, `/[\cA\cb]/`}},
    {"unicorn/escape-case", `a = [/\xA9/, /\\xa9/, /\cJ/, /\\cj/, /\w\d/, "\cj"];`, nil},
    {"unicorn/no-hex-escape", `a = [/\xA9/, /[\x00-\x1F]/g];`, []string{`/\xA9/`, `/[\x00-\x1F]/g`}},
    {"unicorn/no-hex-escape", `a = [/\\xA9/, /\u00A9/, /x41/];`, nil},

    {"unicorn/error-message", "new SuppressedError(a, b); new SuppressedError(a, b, ''); new Error([]); new Error({ a }); new Error(1); new Error(undefined); const c = ''; new TypeError(c);", []string{
      "new SuppressedError(a, b)", "new SuppressedError(a, b, '')", "new Error([])", "new Error({ a })", "new Error(1)", "new Error(undefined)", "new TypeError(c)",
    }},
    {"unicorn/error-message", "new SuppressedError(a, b, 'c'); new SuppressedError(a, ...b); const c = 'd'; new Error(c); new Error(a.b); new Error(f());", nil},

    {"unicorn/no-useless-promise-resolve-reject", "a.then(() => Promise.resolve(1)); a.catch(function () { return Promise.reject(b); }); a.finally(() => { if (b) return Promise.resolve(); }); a.then(b, () => Promise.reject(c));", []string{
      "Promise.resolve(1)", "return Promise.reject(b);", "return Promise.resolve();", "Promise.reject(c)",
    }},
    {"unicorn/no-useless-promise-resolve-reject", "a.map(() => Promise.resolve(1)); a.catch(b, () => Promise.resolve(1)); a.then(...b, () => Promise.resolve(1)); a.then(function* () { return Promise.resolve(1); }); a.then(() => () => Promise.resolve(1)); a.then(b, c, () => Promise.resolve(1));", nil},

    {"unicorn/prefer-array-find", "a.filter(f).shift(); a.filter(f).pop(); b(a.filter(f).at(0), a.filter(f, c).at(-1));", []string{"a.filter(f).shift()", "a.filter(f).pop()", "a.filter(f).at(0)", "a.filter(f, c).at(-1)"}},
    {"unicorn/prefer-array-find", "a.filter(f).shift(1); a.filter(f)?.shift(); a.filter(f).shift?.(); a.filter(f).at(1); a.filter(f).at(); a.filter('b').pop(); _.filter(a, f).pop(); a.map(f).pop();", nil},
    {"unicorn/prefer-array-find", "const [b] = a.filter(f); let [c = 1] = (a.filter(g)); [b] = a.filter(h);", []string{"a.filter(f)", "a.filter(g)", "a.filter(h)"}},
    {"unicorn/prefer-array-find", "const [b, c] = a.filter(f); const [, d] = a.filter(f); const [...e] = a.filter(f); const [] = a.filter(f); const { g } = a.filter(f); [b, c] = a.filter(f); [...b] = a.filter(f); const [h] = a?.filter(f);", nil},
    {"unicorn/prefer-array-find", "const b = a.filter(f); c(b[0]); { const [d] = b; } const e = a.filter(g); [c] = e; const h = a.filter(i); c(h![0]);", []string{"a.filter(f)", "a.filter(g)", "a.filter(i)"}},
    {"unicorn/prefer-array-find", "const b = a.filter(f); c(b[0], b.length); const d = a.filter(f); const e = a.filter(f); c(e[1]); export const g = a.filter(f); c(g[0]); const h = a.filter(f); h[0] = 1; const i = a.filter(f); c(i[0]); export { i };", nil},

    {"unicorn/prefer-array-some", "if (a.find(f)) {} while (a.findLast(f, b)) {} c = a.find(f) ? 1 : 2; d = !a.find(f); e = Boolean(a.find(f)); if (b && (a.find(f) || c)) {}", []string{
      "a.find(f)", "a.findLast(f, b)", "a.find(f)", "a.find(f)", "a.find(f)", "a.find(f)",
    }},
    {"unicorn/prefer-array-some", "b = [a.find(f) !== undefined, a.findLast(f) == null, a.find(f) === undefined, a.find(f) != undefined];", []string{
      "a.find(f) !== undefined", "a.findLast(f) == null", "a.find(f) === undefined", "a.find(f) != undefined",
    }},
    {"unicorn/prefer-array-some", "b = [a.findIndex(f) !== -1, a.findLastIndex(f) === -1, a.findIndex(f) > -1, a.findIndex(f) >= 0, a.findIndex(f) < 0];", []string{
      "a.findIndex(f) !== -1", "a.findLastIndex(f) === -1", "a.findIndex(f) > -1", "a.findIndex(f) >= 0", "a.findIndex(f) < 0",
    }},
    {"unicorn/prefer-array-some", "b = a.find(f); if (a.find(f).c) {} if (a.find('b')) {} if (_.find(a, f)) {} if ($a.find(f)) {} if (a?.find(f)) {} c = a.find(f) || d; c = a.find(f) === null; c = a.find(f) === d; if ((e = a.find(f))) {} f(a.find(f)); c = a.findIndex(f) !== 0; c = a.findIndex(f) > 0; c = a.findIndex(f, d) !== -1; c = a.findIndex(f) === 1;", nil},

    {"unicorn/prefer-at", "a = [b.charAt(b.length - 1), c[c.length - 1 - 1], b.slice(-1)[0], b.slice(-1).shift(), b.slice(-1).pop(), b.slice(-3, c)[0], b.slice(-3, -1).shift(), b.slice(-3, -2).pop(), _.last(b), lodash.last(b), underscore.last(b)];", []string{
      "b.charAt(b.length - 1)", "c[c.length - 1 - 1]", "b.slice(-1)[0]", "b.slice(-1).shift()", "b.slice(-1).pop()", "b.slice(-3, c)[0]", "b.slice(-3, -1).shift()", "b.slice(-3, -2).pop()", "_.last(b)", "lodash.last(b)", "underscore.last(b)",
    }},
    {"unicorn/prefer-at", "a = [b.charAt(c.length - 1), b.charAt(0), b.slice(-2)[0], b.slice(-2).pop(), b.slice(1)[0], b.slice(-1)[1], b.slice(-3, -1).pop(), b.slice(-3, c).pop(), b.slice(-1)?.[0], c.last(b), _.last(b, 1), _.last(arguments)]; b.slice(-1)[0] = 1;", nil},

    {"unicorn/prefer-classlist-toggle", "a.classList[b ? 'add' : 'remove'](c); a.b.classList[(d ? 'remove' : 'add')]('e');", []string{"a.classList[b ? 'add' : 'remove'](c)", "a.b.classList[(d ? 'remove' : 'add')]('e')"}},
    {"unicorn/prefer-classlist-toggle", "a.classList[b ? 'add' : 'add'](c); a.classList[b ? 'add' : 'contains'](c); a.classList[b ? 'add' : 'remove'](c, d); a.classList[b ? 'add' : 'remove'](...c); a.classList?.[b ? 'add' : 'remove'](c); a.list[b ? 'add' : 'remove'](c); a.classList[b](c);", nil},

    {"unicorn/prefer-date-now", "a = [Number(new Date()), BigInt(new Date()), -new Date(), new Date() - b, b * new Date, new Date() / 1000, b % new Date(), new Date() ** 2]; b -= new Date(); b **= (new Date());", []string{
      "Number(new Date())", "new Date()", "new Date()", "new Date()", "new Date", "new Date()", "new Date()", "new Date()", "new Date()", "new Date()",
    }},
    {"unicorn/prefer-date-now", "a = [Number(new Date(0)), -new Date(0), new Date(b) - c, new Date() + b, new Date() > b, !new Date(), String(new Date()), Number(new Date(), 1)]; b += new Date(); b = new Date(); { class Date {} a = new Date() - b; }", nil},

    {"unicorn/prefer-dom-node-dataset", "a.getAttribute('data-b'); a?.getAttribute('data-b'); a.setAttribute('DATA-b', c); a.removeAttribute('data-b'); if (a.hasAttribute('data-b')) {}", []string{
      "a.getAttribute('data-b')", "a?.getAttribute('data-b')", "a.setAttribute('DATA-b', c)", "a.removeAttribute('data-b')", "a.hasAttribute('data-b')",
    }},
    {"unicorn/prefer-dom-node-dataset", "a.getAttribute('id'); a.getAttribute(b); a.getAttribute('data-b', c); a.setAttribute('data-b'); a.toggleAttribute('data-b'); a?.removeAttribute('data-b'); getAttribute('data-b'); async function d() { await a.getAttribute('data-b'); }", nil},

    {"unicorn/prefer-dom-node-text-content", "const { innerText } = a; const { innerText: b = c } = a; function f({ innerText }) {} ({ innerText } = a); ({ innerText: b } = a); [{ innerText: b }] = a;", []string{"innerText", "innerText", "innerText", "innerText", "innerText", "innerText"}},
    {"unicorn/prefer-dom-node-text-content", "const { a: innerText } = b; const { ['innerText']: c } = b; const { ...innerText } = b; const [innerText] = b; d = { innerText }; d = { innerText: 1 }; ({ a: innerText } = b); f(innerText);", nil},

    {"unicorn/prefer-import-meta-properties", "import { fileURLToPath } from 'node:url'; import path, { dirname as d } from 'node:path'; const a = path.dirname(fileURLToPath(import.meta.url)); const b = d(import.meta.filename); const c = fileURLToPath(new URL('.', import.meta.url)); const e = fileURLToPath(new URL('./', import.meta.url)); const g = fileURLToPath(new URL(import.meta.url)); const h = d(g);", []string{
      "path.dirname(fileURLToPath(import.meta.url))", "d(import.meta.filename)", "fileURLToPath(new URL('.', import.meta.url))", "fileURLToPath(new URL('./', import.meta.url))", "fileURLToPath(new URL(import.meta.url))", "d(g)",
    }},
    {"unicorn/prefer-import-meta-properties", "import { fileURLToPath } from 'node:url'; import path from 'node:path'; import { dirname } from 'other'; const a = path.basename(import.meta.filename); const b = dirname(import.meta.filename); const c = fileURLToPath(new URL('..', import.meta.url)); const d = fileURLToPath(new URL('.', e)); const f = path.dirname(e); let g = import.meta.filename; g = e; path.dirname(g); path.dirname(import.meta.url);", nil},

    {"unicorn/prefer-includes", "a = [b.lastIndexOf(c) !== -1, -1 === b.lastIndexOf(c), b.some((d) => d === c), b.some(function (d) { return c.e === d; })];", []string{"b.lastIndexOf(c) !== -1", "-1 === b.lastIndexOf(c)", "b.some((d) => d === c)", "b.some(function (d) { return c.e === d; })"}},
    {"unicorn/prefer-includes", "a = [_.lastIndexOf(b, c) !== -1, b.lastIndexOf(c) > 0, b.some((d) => d == c), b.some((d) => d.e === c), b.some((d) => d === d.e), b.some((d, e) => d === c), b.some(async (d) => d === c), b.every((d) => d === c), some((d) => d === c)];", nil},

    {"unicorn/prefer-logical-operator-over-ternary", "a = !b ? c : b; a = !(b.c) ? d : b['c']; a = !!b ? !b : c;", []string{"!b ? c : b", "!(b.c) ? d : b['c']"}},
    {"unicorn/prefer-logical-operator-over-ternary", "a = !b ? b : c; a = b ? c : b; a = -b ? c : b; a = !b ? c : d;", nil},

    {"unicorn/prefer-native-coercion-functions", "function a(v) { return String(v); } class B { c(v) { return Number(v); } } d = { e(v) { return Boolean(v); } }; f.filter((v) => v); f.some(function (v) { return v; });", []string{
      "function a(v) { return String(v); }", "c(v) { return Number(v); }", "e(v) { return Boolean(v); }", "(v) => v", "function (v) { return v; }",
    }},
    {"unicorn/prefer-native-coercion-functions", "class B { constructor(v) { return String(v); } set c(v) { return String(v); } async d(v) { return String(v); } *e(v) { return String(v); } } declare function g(v): string; f.map((v) => v); f.filter(a, (v) => v); f.filter?.((v) => v); f?.filter((v) => v); f.filter((v) => w); f.filter((v): v is a => v); filter((v) => v);", nil},

    {"unicorn/prefer-negative-index", "Array.prototype.slice.call(a, a.length - 1); [].slice.apply(a, [0, a.length - 2]); ''.slice.call(b, b.length - 3); Uint8Array.prototype.subarray.call(c, c.length - 4); a.slice(a.length - 1 - 5);", []string{"a.length - 1", "a.length - 2", "b.length - 3", "c.length - 4", "a.length - 1 - 5"}},
    {"unicorn/prefer-negative-index", "Array.prototype.slice.call(a, b.length - 1); Array.prototype.splice.call(a, 0, a.length - 1); [].slice.apply(a, b); d.slice.call(a, a.length - 1); [e].slice.call(a, a.length - 1); String.prototype.splice.call(a, a.length - 1); Array.prototype.slice.call(...a, a.length - 1); { const Array = b; Array.prototype.slice.call(a, a.length - 1); }", nil},

    {"unicorn/prefer-node-protocol", "process.getBuiltinModule('fs'); type A = import('path').ParsedPath; type B = typeof import('os');", []string{"'fs'", "'path'", "'os'"}},
    {"unicorn/prefer-node-protocol", "process.getBuiltinModule('node:fs'); process.getBuiltinModule('fs', a); a.getBuiltinModule('fs'); process.getBuiltinModule?.('fs'); type A = import('node:path').ParsedPath; type B = import('./fs').C;", nil},
    // The list of upstream leaves out what is deprecated or for Node itself.
    {"unicorn/prefer-node-protocol", "import 'punycode'; import 'sys'; import '_http_agent'; import 'sqlite'; import 'constants';", []string{"'constants'"}},

    {"unicorn/prefer-prototype-methods", "hasOwnProperty.call(a, 'b'); globalThis.toString.apply(a); Reflect.apply(valueOf, a, []);", []string{"hasOwnProperty", "globalThis.toString", "valueOf"}},
    {"unicorn/prefer-prototype-methods", "hasOwnProperty('b'); a.toString.call(b); Object.prototype.toString.call(a); f.call(a); Reflect.apply(); { const toString = f; toString.call(a); }", nil},

    {"unicorn/prefer-single-call", "a.classList.add(b); a.classList.add(c); a.classList.remove(b); a.classList.remove(c); importScripts(b); importScripts(c);", []string{"a.classList.add(c);", "a.classList.remove(c);", "importScripts(c);"}},
    {"unicorn/prefer-single-call", "a.classList.add(b); a.classList.remove(b); a.add(b); a.add(c); a.classList?.add(b); a.classList?.add(c); a.classList.toggle(b); a.classList.toggle(c); d.classList.add(b); a.classList.add(b);", nil},
    {"unicorn/prefer-single-call", "import { importScripts } from 'a'; importScripts(b); importScripts(c);", nil},

    {"unicorn/prefer-structured-clone", "_.cloneDeep(a); lodash.cloneDeep(a.b);", []string{"_.cloneDeep(a)", "lodash.cloneDeep(a.b)"}},
    {"unicorn/prefer-structured-clone", "_.clone(a); _.cloneDeep(a, b); _.cloneDeep(...a); _.cloneDeep?.(a); a.cloneDeep(b); cloneDeep(a);", nil},
    {"unicorn/prefer-structured-clone", "JSON.parse(JSON.stringify(a)); lodash?.cloneDeep(a); JSON?.parse(JSON.stringify(a)); JSON.parse(JSON?.stringify(a)); JSON.parse?.(JSON.stringify(a));", []string{"JSON.parse(JSON.stringify(a))"}},

    {"unicorn/prefer-ternary", "async function f() { if (a) await b(); else await c(); } function* g() { if (a) { yield b; } else { yield c; } if (a) yield* b; else yield* c; } function h() { if (a) { ; return 1; } else { return 2; } }", []string{
      "if (a) await b(); else await c();", "if (a) { yield b; } else { yield c; }", "if (a) yield* b; else yield* c;", "if (a) { ; return 1; } else { return 2; }",
    }},
    {"unicorn/prefer-ternary", "async function f() { if (a) await (b ? c : d); else await e; if (a) await b; else c(); } function* g() { if (a) yield b; else yield* c; if (a) yield; else yield b; if (a) yield b ? 1 : 2; else yield c; } if (a) { ; } else { ; }", nil},

    {"unicorn/prefer-top-level-await", "load().catch(f); load().finally(f); load().then(f).catch(g).finally(h); a = [load().catch(f)]; a && load().catch(f);", []string{"load().catch(f)", "load().finally(f)", "load().then(f).catch(g).finally(h)", "load().catch(f)", "load().catch(f)"}},
    {"unicorn/prefer-top-level-await", "export {}; await load().catch(f); const a = load().catch(f); void load().finally(f); function b() { load().catch(f); } load().catch; Promise.all([c ? load().catch(f) : (load().then(f)), c && load().then(f), load().then(f) ?? d]);", nil},

    {"unicorn/switch-case-braces", "switch (a) { case 1: {} case 2: { /* b */ } default: { f(); } }", []string{"{}", "{ /* b */ }"}},
    {"unicorn/switch-case-braces", "switch (a) { case 1: case 2: { ; } default: }", nil},
  } {
    engine, err := newRuleSnapshotEngine(row.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTSFile(t, "/virtual/main.ts", row.source)}, nil) {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }
}
