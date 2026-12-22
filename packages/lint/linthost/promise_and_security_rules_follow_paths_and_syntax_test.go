package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestPromiseAndSecurityRulesFollowPathsAndSyntax verifies the promise rules
// follow the paths of an executor and the security rules read the syntax of a
// pattern or a file name.
//
// Counting resolver calls reports `if (e) reject(e); else resolve(v);`, which
// settles once. Searching a pattern for `+)+` reports an escaped plus.
//
//  1. Run one rule on each authored text.
//  2. Compare the reported texts, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed text and returns its findings.
// @evidence contracts/testing.md#independent-expectations ECMAScript control flow, the Promise signatures and the RegExp grammar decide each row.
// @evidence contracts/testing.md#distinguishing-cases Each reported path or pattern stands beside one that settles once, names another API or holds the same characters as text.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestPromiseAndSecurityRulesFollowPathsAndSyntax(t *testing.T) {
  const multiple = "promise/no-multiple-resolved"
  executor := func(body string) string { return "new Promise((resolve, reject) => { " + body + " });" }
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    {multiple, executor("resolve(1); reject(2);"), []string{"reject(2)"}},
    {multiple, executor("if (e) reject(e); else resolve(v);"), nil},
    {multiple, executor("if (e) { reject(e); return; } resolve(v);"), nil},
    {multiple, executor("if (e) { reject(e); } resolve(v);"), []string{"resolve(v)"}},
    {multiple, executor("if (e) return reject(e); if (f) return reject(f); resolve(v);"), nil},
    {multiple, executor("e ? reject(e) : resolve(v);"), nil},
    {multiple, executor("e && reject(e); resolve(v);"), []string{"resolve(v)"}},
    {multiple, executor("read((e, v) => { if (e) reject(e); resolve(v); });"), []string{"resolve(v)"}},
    {multiple, executor("on('a', () => resolve(1)); on('b', () => reject(2));"), nil},
    {multiple, executor("switch (k) { case 1: resolve(1); break; case 2: reject(2); break; default: reject(3); }"), nil},
    {multiple, executor("switch (k) { case 1: resolve(1); case 2: reject(2); }"), []string{"reject(2)"}},
    {multiple, executor("try { resolve(parse(v)); } catch (e) { reject(e); }"), nil},
    {multiple, executor("try { resolve(v); parse(v); } catch (e) { reject(e); }"), []string{"reject(e)"}},
    {multiple, executor("try { resolve(v); } finally { done(); } reject(1);"), []string{"reject(1)"}},
    {multiple, executor("try { return resolve(v); } finally { reject(1); }"), []string{"reject(1)"}},
    {multiple, executor("try { v = parse(v); } catch (e) { return reject(e); } resolve(v);"), nil},
    {multiple, executor("for (const x of xs) { if (x) { resolve(x); return; } } reject(1);"), nil},
    {multiple, executor("for (const x of xs) { if (x) { resolve(x); break; } } reject(1);"), []string{"reject(1)"}},
    {multiple, executor("out: { if (e) { reject(e); break out; } return; } resolve(v);"), []string{"resolve(v)"}},
    {multiple, executor("resolve(1); { const reject = f; reject(2); }"), nil},
    {multiple, executor("resolve(1); f((resolve) => resolve(2)); resolve;"), nil},
    {multiple, "new Promise(function (done) { done(1); done(2); });", []string{"done(2)"}},
    {multiple, executor("try { resolve(1); throw e; } catch { reject(2); }"), []string{"reject(2)"}},
    {multiple, executor("try { if (a) { resolve(1); throw e; } } catch { } reject(2);"), []string{"reject(2)"}},
    {multiple, "new Promise(async (resolve, reject) => { try { resolve(1); await a; } catch { reject(2); } });", []string{"reject(2)"}},
    {multiple, executor("try { resolve(1); new A(); } catch { reject(2); }"), []string{"reject(2)"}},
    {multiple, executor("for (const x of xs) { if (x) { resolve(x); continue; } } reject(1);"), []string{"reject(1)"}},
    {multiple, executor("for (const x of xs) { switch (x) { case 1: resolve(x); continue; } return; } reject(1);"), []string{"reject(1)"}},
    {multiple, executor("try { a(); } finally { resolve(1); } reject(2);"), []string{"reject(2)"}},
    {multiple, executor("try { try { resolve(1); a(); } finally { b(); } } catch { reject(2); }"), []string{"reject(2)"}},
    {multiple, executor("try { try { return resolve(1); } finally { b(); } } finally { reject(2); }"), []string{"reject(2)"}},
    {multiple, executor("try { resolve(1); } finally { return; } reject(2);"), nil},
    {multiple, executor("e || reject(e); resolve(v);"), []string{"resolve(v)"}},
    {multiple, executor("e ?? reject(e); resolve(v);"), []string{"resolve(v)"}},
    {multiple, "new Promise((resolve, reject, other) => { resolve(1); other(2); });", nil},

    {"promise/valid-params", "path.resolve(a, b); d.all(); q.race(1, 2); Promise.resolve(1, 2); p.then(); p.catch(a, b); p.then(...args);", []string{"Promise.resolve(1, 2)", "p.then()", "p.catch(a, b)"}},
    {"promise/valid-params", "Promise.reject(1, 2); Promise.all(); Promise.race(1, 2); Promise.allSettled(); Promise.any(); p.finally(); p.then(a, b, c);", []string{"Promise.reject(1, 2)", "Promise.all()", "Promise.race(1, 2)", "Promise.allSettled()", "Promise.any()", "p.finally()", "p.then(a, b, c)"}},
    {"promise/valid-params", "Promise.reject(); Promise.resolve(1); Promise.all(a); Promise.race(a); Promise.allSettled(a); Promise.any(a); p.finally(a); p.then(a, b); Promise.withResolvers();", nil},

    {"promise/no-return-wrap", "p.then((() => { return Promise.resolve(1); }));", []string{"Promise.resolve(1)"}},
    {"promise/no-return-wrap", "p.then(() => Promise.resolve(1)); q((() => { return Promise.resolve(1); }));", []string{"Promise.resolve(1)"}},
    {"promise/no-return-wrap", "p.catch(() => Promise.reject(1)); p.then(function () { return Promise.resolve(2); }.bind(this)); p.finally(() => Promise.resolve(3));", []string{"Promise.reject(1)", "Promise.resolve(2)", "Promise.resolve(3)"}},
    {"promise/no-return-wrap", "p.then(() => Promise.all(a)); p.then(() => { q(() => { return Promise.resolve(1); }); }); p.then(() => { Promise.resolve(1); }); p.then(function () { return Promise.resolve(2); }.call(this));", nil},

    {"promise/param-names", "new Promise((a, b) => {}); new Promise((_resolve, _reject) => {}); new Promise((resolve) => {}); new Promise(() => {}); new Promise(run); new Other((a) => {});", []string{"a", "b"}},
    {"promise/avoid-new", "new Promise(a); new Other(a); Promise.resolve(1);", []string{"new Promise(a)"}},
    {"promise/no-new-statics", "new Promise.resolve(1); new Promise.try(a); new Promise(a); new Promise.other(); new Other.resolve(1);", []string{"new Promise.resolve(1)", "new Promise.try(a)"}},
    {"promise/spec-only", "Promise.delay(1); Promise.prototype.done; Promise.try(a); Promise.withResolvers(); Promise.prototype; Promise.prototype.then; Other.delay(1);", []string{"Promise.delay", "Promise.prototype.done"}},

    {"promise/no-native", "new Promise(a); Promise.resolve(1);", []string{"Promise"}},
    {"promise/no-native", "const P = Promise;", []string{"Promise"}},
    {"promise/no-native", "const { Promise } = require('bluebird'); new Promise(a);", nil},
    {"promise/no-native", "import Promise = require('bluebird'); new Promise(a);", nil},
    {"promise/no-native", "import * as Promise from 'bluebird'; new Promise(a);", nil},
    {"promise/no-native", "let a: Promise<number>; b.Promise;", nil},

    {"promise/prefer-catch", "p.then(a, b); p.then(a); p.catch(a); q(a, b);", []string{"b"}},

    {"promise/prefer-await-to-then", "function f() { p.then(a); p.catch(b); p.finally(c); q.map(d); }", []string{"p.then(a)", "p.catch(b)", "p.finally(c)"}},
    {"promise/prefer-await-to-then", "async function f() { await p.then(a); await q(p.catch(b)); } function* g() { yield p.then(a); } class A { constructor() { p.then(a); } } cy.get('a').then(b);", nil},
    {"promise/prefer-await-to-then", "class A { load() { p.then(a); } } cy.then; cypress.then(b);", []string{"p.then(a)", "cypress.then(b)"}},

    {"promise/catch-or-return", "p.then(a); Promise.all(a); p.finally(a); p.catch(a).then(b); p.then(a).other();", []string{"p.then(a);", "Promise.all(a);", "p.finally(a);", "p.catch(a).then(b);", "p.then(a).other();"}},
    {"promise/catch-or-return", "p.then(a).catch(b); p.catch(a); void p.then(a); q = p.then(a); cy.get('a').then(b); q(p.then(a)); Promise.withResolvers(); q.map(a); async () => { await p.then(a); };", nil},

    {"promise/always-return", "p.then(() => { a(); }); p.then(function () { if (a) return 1; }); p.then(() => { switch (a) { default: if (b) break; return 1; } });", []string{"() => { a(); }", "function () { if (a) return 1; }", "() => { switch (a) { default: if (b) break; return 1; } }"}},
    {"promise/always-return", "p.then(() => { try { a(); } catch { return 1; } }); p.then(() => { try { return 1; } finally { a(); } });", []string{"() => { try { a(); } catch { return 1; } }"}},
    {"promise/always-return", "p.then(() => { a: { return 1; } }); p.then(() => { switch (a) { case 1: return 1; default: throw b; } }); p.then(() => { return; }); p.then(() => a()); p.then(a); p.catch(() => { a(); }); p.then(a, () => { b(); });", nil},
    {"promise/always-return", "p.then(() => { process.exit(); }); p.then(() => { if (a) { process.abort(); } else { return 1; } }); p.then(() => { while (true) { a(); } });", nil},
    {"promise/always-return", "p.then(() => { if (a) { process.exit(); } }); p.then(() => { process.on('a', b); }); p.then(() => { a(() => { process.exit(); }); });", []string{"() => { if (a) { process.exit(); } }", "() => { process.on('a', b); }", "() => { a(() => { process.exit(); }); }"}},
    {"promise/always-return", "p.then((x) => { globalThis.a = x; }); void p.then((x) => { globalThis['a'].b = x; }).catch(c); (p.then((x) => { globalThis.a = x; }), c);", nil},
    {"promise/always-return", "q = p.then((x) => { globalThis.a = x; }); p.then((x) => { globalThis.b = x; }).then(d); p.then((x) => { a = x; });", []string{"(x) => { globalThis.a = x; }", "(x) => { globalThis.b = x; }", "(x) => { a = x; }"}},

    {"promise/no-return-in-finally", "p.finally(() => { if (a) return; b(); }); p.finally(() => { q(() => { return 1; }); }); p.then(() => { return 1; });", nil},
    {"promise/no-return-in-finally", "p.finally(() => { if (a) return 1; return 2; });", []string{"return 1;", "return 2;"}},

    {"promise/no-nesting", "p.then(() => { q.then(b); }); p.catch(() => q.catch(b)); p.then((x) => x.then((y) => c(y)));", []string{"q.then(b)", "q.catch(b)", "x.then((y) => c(y))"}},
    {"promise/no-nesting", "p.then((x) => q(x).then((y) => c(x, y))); p.then((x) => { const z = d(x); return q(x).then(() => z); }); p.finally(() => { q.then(b); }); p.then(() => q.finally(b)); f(() => q.then(b)); p.then(a).then(b);", nil},
    {"promise/no-nesting", "f((o) => p.then((x) => q.then((y) => c(o, y))));", []string{"q.then((y) => c(o, y))"}},
    {"promise/no-nesting", "p.then((x) => q.then((y) => r(x).then((z) => c(x, z))));", []string{"r(x).then((z) => c(x, z))"}},

    {"promise/no-callback-in-promise", "p.then(() => { cb(); callback(1); }); p.catch(() => next()); p.then((xs) => { xs.forEach((x) => done(x)); }); p.then(cb); p.catch(next);", []string{"cb()", "callback(1)", "next()", "done(x)", "cb", "next"}},
    {"promise/no-callback-in-promise", "p.finally(() => done()); p.then(() => { setTimeout(() => cb(), 1); process.nextTick(function () { cb(); }); }); cb(); q(cb); p.then(a); p.then(() => other());", nil},

    {"promise/no-promise-in-callback", "f((err) => { p.then(a); }); f(function (error) { xs.forEach((x) => { x.catch(a); }); }); function g(err) { Promise.all(a); }", []string{"p.then", "x.catch", "Promise.all"}},
    {"promise/no-promise-in-callback", "f((err) => { return p.then(a); }); f((err) => p.then(a)); f((x) => { p.then(a); }); p.catch((err) => { q.then(a); }); f((err) => { Promise.withResolvers(); q.map(a); });", nil},

    {"promise/prefer-await-to-callbacks", "cb(1); callback(); function f(a, cb) {} const g = function (callback) {}; const h = (cb) => {}; f(1, (err) => {}); f(function (error) {}); async.map(xs, work, (err) => {});", []string{"cb(1)", "callback()", "cb", "callback", "cb", "f(1, (err) => {})", "f(function (error) {})", "async.map(xs, work, (err) => {})"}},
    {"promise/prefer-await-to-callbacks", "next(); done(); function f(cb, a) {} f((x) => {}); xs.map((err) => {}); map(xs, (err) => {}); _.filter(xs, (err) => {}); a.on('b', (err) => {}); a.once('b', (err) => {}); async () => { await f((err) => {}); };", nil},

    {"security/detect-unsafe-regex", `/(a+)+b/; /(?:a*?)+/; /([+]+)+/; new RegExp("(x+)+");`, []string{"/(a+)+b/", "/(?:a*?)+/", "/([+]+)+/", `new RegExp("(x+)+")`}},
    {"security/detect-unsafe-regex", `/(a\+)+b/; /[+)+]/; /[\]+)+]/; /(a+)b+/; /\(a+\)+/;`, nil},

    {"security/detect-non-literal-fs-filename", "import fs from 'fs'; fs.readFileSync(import.meta.filename); fs.readFileSync(import.meta.url); fs.readFileSync(import.meta.dirname + '/a');", nil},
    {"security/detect-non-literal-fs-filename", "import fs from 'fs'; fs.readFileSync(import.meta.env); fs.readFileSync(x.meta.url);", []string{"fs.readFileSync(import.meta.env)", "fs.readFileSync(x.meta.url)"}},
  } {
    engine, err := newRuleSnapshotEngine(row.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    findings := engine.Run([]*shimast.SourceFile{parseTSFile(t, "/virtual/test.ts", row.source)}, nil)
    var got []string
    for _, finding := range findings {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
    recordFindingBehavioralWitnesses(t, findings, behavioralWitnessEngine)
  }
}
