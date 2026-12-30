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
    {multiple, executor("try { throw e; } catch (e) { reject(e); }"), nil},
    {multiple, executor("try { a(); } finally { resolve(1); } reject(2);"), []string{"reject(2)"}},
    {multiple, executor("try { if (a) return resolve(1); } finally { done(); } reject(2);"), nil},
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
    {"promise/no-return-wrap", "p.then(() => Promise.resolve(1) as A); p.then(() => { return Promise.reject(2)!; }); p.then(() => q.resolve(3) as A);", []string{"Promise.resolve(1) as A", "Promise.reject(2)!"}},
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
    {"promise/always-return", "p.then(() => { switch (a) { case 1: break; default: process.exit(); } }); p.then(() => { switch (a) { case 1: return 1; default: process.exit(); } }); p.then(() => { try { a(); } finally { process.exit(); } });", []string{"() => { switch (a) { case 1: break; default: process.exit(); } }"}},
    {"promise/always-return", "p.then(() => { process.exit(); }); p.then(() => { if (a) { process.abort(); } else { return 1; } }); p.then(() => { while (true) { a(); } });", nil},
    {"promise/always-return", "p.then(() => { if (a) { process.exit(); } }); p.then(() => { process.on('a', b); }); p.then(() => { a(() => { process.exit(); }); });", []string{"() => { if (a) { process.exit(); } }", "() => { process.on('a', b); }", "() => { a(() => { process.exit(); }); }"}},
    {"promise/always-return", "p.then((x) => { globalThis.a = x; }); void p.then((x) => { globalThis['a'].b = x; }).catch(c); (p.then((x) => { globalThis.a = x; }), c);", nil},
    {"promise/always-return", "async () => { await p.then((x) => { globalThis.a = x; }); (c, p.then((x) => { globalThis.b = x; })); q(p.then((x) => { globalThis.c = x; })); p.then((x) => { globalThis.d == x; }); };", []string{"(x) => { globalThis.c = x; }", "(x) => { globalThis.d == x; }"}},
    {"promise/always-return", "q = p.then((x) => { globalThis.a = x; }); p.then((x) => { globalThis.b = x; }).then(d); p.then((x) => { a = x; });", []string{"(x) => { globalThis.a = x; }", "(x) => { globalThis.b = x; }", "(x) => { a = x; }"}},
    {"promise/always-return", "import process from 'node:process'; p.then(() => { process.exit(); }); function f(process, globalThis) { p.then(() => { process.exit(); }); p.then((x) => { globalThis.a = x; }); }", []string{"() => { process.exit(); }", "(x) => { globalThis.a = x; }"}},

    {"promise/no-return-in-finally", "p.finally(() => { if (a) return; b(); }); p.finally(() => { q(() => { return 1; }); }); p.then(() => { return 1; });", nil},
    {"promise/no-return-in-finally", "p.finally(() => { if (a) return 1; return 2; });", []string{"return 1;", "return 2;"}},

    {"promise/no-nesting", "p.then(() => { q.then(b); }); p.catch(() => q.catch(b)); p.then((x) => x.then((y) => c(y)));", []string{"q.then(b)", "q.catch(b)", "x.then((y) => c(y))"}},
    {"promise/no-nesting", "p.then((x) => q(x).then((y) => c(x, y))); p.then((x) => { const z = d(x); return q(x).then(() => z); }); p.finally(() => { q.then(b); }); p.then(() => q.finally(b)); f(() => q.then(b)); p.then(a).then(b);", nil},
    {"promise/no-nesting", "f((o) => p.then((x) => q.then((y) => c(o, y))));", []string{"q.then((y) => c(o, y))"}},
    {"promise/no-nesting", "p.then((x) => q.then((y) => r(x).then((z) => c(x, z))));", []string{"r(x).then((z) => c(x, z))"}},
    // A type that names the value keeps the callback where it stands, too.
    {"promise/no-nesting", "p.then((x) => q.then((y) => y as typeof x)); p.then((x) => q.then((y) => y as typeof x.z));", nil},
    {"promise/no-nesting", "p.then((x) => q.then((y) => y as typeof z.x));", []string{"q.then((y) => y as typeof z.x)"}},

    {"promise/no-callback-in-promise", "p.then(() => { cb(); callback(1); }); p.catch(() => next()); p.then((xs) => { xs.forEach((x) => done(x)); }); p.then(cb); p.catch(next);", []string{"cb()", "callback(1)", "next()", "done(x)", "cb", "next"}},
    {"promise/no-callback-in-promise", "p.finally(() => done()); p.then(() => { setTimeout(() => cb(), 1); process.nextTick(function () { cb(); }); }); cb(); q(cb); p.then(a); p.then(() => other());", nil},

    {"promise/no-promise-in-callback", "f((err) => { p.then(a); }); f(function (error) { xs.forEach((x) => { x.catch(a); }); }); function g(err) { Promise.all(a); }", []string{"p.then", "x.catch", "Promise.all"}},
    {"promise/no-promise-in-callback", "f((err) => { return p.then(a); }); f((err) => p.then(a)); f((x) => { p.then(a); }); p.catch((err) => { q.then(a); }); f((err) => { Promise.withResolvers(); q.map(a); });", nil},

    {"promise/prefer-await-to-callbacks", "cb(1); callback(); function f(a, cb) {} const g = function (callback) {}; const h = (cb) => {}; f(1, (err) => {}); f(function (error) {}); async.map(xs, work, (err) => {});", []string{"cb(1)", "callback()", "cb", "callback", "cb", "f(1, (err) => {})", "f(function (error) {})", "async.map(xs, work, (err) => {})"}},
    {"promise/prefer-await-to-callbacks", "next(); done(); function f(cb, a) {} f((x) => {}); xs.map((err) => {}); map(xs, (err) => {}); _.filter(xs, (err) => {}); a.on('b', (err) => {}); a.once('b', (err) => {}); async () => { await f((err) => {}); };", nil},

    // `p["catch"]` names the method of `p.catch`. `p[then]` and `p.#then` name others.
    {"promise/valid-params", "p['then'](); Promise['resolve'](1, 2); p[`catch`](a, b); p[then](); class A { #then; f() { this.#then(); } }", []string{"p['then']()", "Promise['resolve'](1, 2)", "p[`catch`](a, b)"}},
    {"promise/spec-only", "Promise['delay'](1); Promise.prototype['done']; Promise['resolve'](1); Promise[delay](1); Promise['prototype']['then'];", []string{"Promise['delay']", "Promise.prototype['done']"}},
    {"promise/no-return-wrap", "p['then'](() => Promise['resolve'](1)); p.then(function () { return Promise.resolve(2); }['bind'](this)); p[then](() => Promise.resolve(3));", []string{"Promise['resolve'](1)", "Promise.resolve(2)"}},
    {"promise/prefer-await-to-then", "function f() { p['then'](a); p[then](a); }", []string{"p['then'](a)"}},
    {"promise/catch-or-return", "p['then'](a); p.then(a)['catch'](b); p.then(a)[b]();", []string{"p['then'](a);"}},
    {"promise/always-return", "p['then'](() => { a(); }); p.then((x) => { globalThis.a = x; })['catch'](c);", []string{"() => { a(); }"}},

    {"security/detect-unsafe-regex", `/(a+)+b/; /(?:a*?)+/; /([+]+)+/; new RegExp("(x+)+"); RegExp("(y+)+");`, []string{"/(a+)+b/", "/(?:a*?)+/", "/([+]+)+/", `new RegExp("(x+)+")`, `RegExp("(y+)+")`}},
    {"security/detect-unsafe-regex", `/(a\+)+b/; /[+)+]/; /[\]+)+]/; /(a+)b+/; /\(a+\)+/;`, nil},
    {"security/detect-unsafe-regex", `/(a+b)*/; /(a*|b)+/; /((a+))+/; /(a{2,})+/; /(a+){2,}/; /(?<n>a+)*/; /[[a]b](c+)+/v;`, []string{"/(a+b)*/", "/(a*|b)+/", "/((a+))+/", "/(a{2,})+/", "/(a+){2,}/", "/(?<n>a+)*/", "/[[a]b](c+)+/v"}},
    {"security/detect-unsafe-regex", `/^\d+(\.\d+)?$/; /(a+){2,5}/; /(a{2,5})+/; /(ab)+c+/; /(a{,}b)+/; /(a+)(b)+/; /a+)+/; /[[(]a+)+]/v; new RegExp(x); RegExp(x); a.RegExp("(x+)+");`, nil},

    {"security/detect-bidi-characters", "a('\u061c'); // \u200e\nb`\u200f\u2069`; c('\u05d0');", []string{"\u061c", "\u200e", "\u200f", "\u2069"}},

    {"security/detect-buffer-noassert", "a.readUInt8(0, true); a.writeUInt8(1, 0, true); a.writeDoubleBE(1, 0, (true)); a.readInt32LE(0, false); a.writeInt8(1, true); a.readUInt8(0); a.read(0, true); readUInt8(0, true);", []string{"a.readUInt8(0, true)", "a.writeUInt8(1, 0, true)", "a.writeDoubleBE(1, 0, (true))"}},

    {"security/detect-disable-mustache-escape", "a.escapeMarkup = false; a.escapeMarkup = true; a.escapeMarkup = b; a.escapeMarkup == false; a.other = false;", []string{"a.escapeMarkup = false"}},

    {"security/detect-object-injection", "a[b]; a[b.c] = 1; a['b']; a[0]; a[-1]; a[`b`]; a.b;", []string{"a[b]", "a[b.c]"}},

    {"security/detect-possible-timing-attacks", "if (password === a) {} if (a !== (secret)) {} const b = apiKey == a; TOKEN != a; a === auth!; hash === a; pass === a; api === a;", []string{"password === a", "a !== (secret)", "apiKey == a", "TOKEN != a", "a === auth!", "hash === a", "pass === a", "api === a"}},
    {"security/detect-possible-timing-attacks", "if (tokenCount === 1) {} if (token.kind === a) {} if (a.password === b) {} if (hash(a) === b) {} if (secrets.length !== 0) {} token = a; token > a;", nil},

    {"security/detect-child-process", "require('child_process'); f(require('node:child_process')); require('fs'); const a = require('child_process'); b = require('child_process'); require('child_process').spawn(c); const d = require('child_process') as any;", []string{"require('child_process')", "require('node:child_process')"}},
    {"security/detect-child-process", "import a, { exec as b, execSync as c } from 'child_process'; import * as d from 'node:child_process'; import e = require('child_process'); a.exec(x); b(x); d.exec(x); e.exec(x); d['exec'](x); c(x); a.spawn(x); a.exec('ls'); a.exec();", []string{"a.exec(x)", "b(x)", "d.exec(x)", "e.exec(x)", "d['exec'](x)"}},
    {"security/detect-child-process", "const { exec, exec: a, ...b } = require('child_process'); const c = require('child_process').exec; const d = b; exec(x); a(x); b.exec(x); c(x); d.exec(x);", []string{"exec(x)", "a(x)", "b.exec(x)", "c(x)", "d.exec(x)"}},
    // No import and no require names the module here.
    {"security/detect-child-process", "process.getBuiltinModule('child_process').exec(x); const { exec } = process.getBuiltinModule('child_process'); exec(x);", nil},
    {"security/detect-child-process", "import a from 'child_process'; function f(a, exec) { a.exec(x); exec(x); } const { [b]: c } = a; c(x); const [d] = a; d.exec(x); const e = e; e.exec(x); g.exec(x); /a/.exec(x);", nil},

    {"security/detect-eval-with-expression", "eval(a); eval('b'); eval(); c.eval(a); eval(`b${1}`); eval(`b${a}`);", []string{"eval(a)", "eval(`b${a}`)"}},
    {"security/detect-eval-with-expression", "import { sep, posix } from 'path'; import * as path from 'path'; eval(sep); eval(posix.sep); eval(path); eval(path.sep.length); eval([1]); eval(() => 1);", []string{"eval(path)", "eval(path.sep.length)", "eval([1])", "eval(() => 1)"}},
    {"security/detect-new-buffer", "new Buffer(a); new Buffer('b'); new Buffer(); new Other(a); Buffer(a);", []string{"new Buffer(a)"}},
    {"security/detect-non-literal-require", "require(a); require('b'); require(); require('b' + a); require('b' + 'c'); c.require(a);", []string{"require(a)", "require('b' + a)"}},

    {"security/detect-non-literal-regexp", "new RegExp(a); RegExp(a); new RegExp('b'); RegExp(); new RegExp('b' as string); new Other(a); b.RegExp(a);", []string{"new RegExp(a)", "RegExp(a)"}},
    {"security/detect-non-literal-regexp", "const a = 'x'; let b = a + `y${a}`; function f() { new RegExp(a); new RegExp(b); } function g(a) { new RegExp(a); } const c = c; new RegExp(c); const { d } = e; new RegExp(d); let h; new RegExp(h); { const b = i; new RegExp(b); }", []string{"new RegExp(a)", "new RegExp(c)", "new RegExp(d)", "new RegExp(h)", "new RegExp(b)"}},
    {"security/detect-non-literal-regexp", "let a = '', b = '', c = '', d = '', e = '', f = '', g = '', h = '', i = ''; (a as string) = x; (<string>b) += x; ++((c satisfies string)); ((d as string))++; for ((e as string) of x) {} for ((f satisfies string) in x) {} [(g as string), { y: (<string>h) }] = x; ((((i!) as string) satisfies string)) = x; RegExp(a); RegExp(b); RegExp(c); RegExp(d); RegExp(e); RegExp(f); RegExp(g); RegExp(h); RegExp(i);", []string{"RegExp(a)", "RegExp(b)", "RegExp(c)", "RegExp(d)", "RegExp(e)", "RegExp(f)", "RegExp(g)", "RegExp(h)", "RegExp(i)"}},
    {"security/detect-non-literal-regexp", "let a = ''; (a.b as string) = x; RegExp(a); { let a = x; a = x; } var b = ''; var b = x; RegExp(b); RegExp('a' && 'b'); RegExp(('a', 'b')); RegExp(b = 'a');", []string{"RegExp(b)", "RegExp('a' && 'b')", "RegExp(('a', 'b'))", "RegExp(b = 'a')"}},

    {"security/detect-non-literal-fs-filename", "import fs from 'fs'; import path, { sep, posix } from 'node:path'; import { join } from 'path/posix'; import { fileURLToPath as to } from 'url'; const root = path.dirname(to(import.meta.url)); fs.readFileSync(path.join(root, 'a')); fs.readFileSync(path.resolve(__dirname, `b${sep}c`)); fs.readFileSync(join(__filename, '..')); fs.readFileSync(posix.normalize('a') + path.delimiter); fs.readFileSync(require.resolve('a')); fs.readFileSync(process.cwd() + path.posix.sep);", nil},
    {"security/detect-non-literal-fs-filename", "import fs from 'fs'; import path from 'path'; import { pathToFileURL } from 'url'; fs.statSync(path.join(__dirname, a)); fs.statSync(path.join()); fs.statSync(path.parse('a')); fs.statSync(other.join('a')); fs.statSync(require.resolve(a)); fs.statSync(pathToFileURL('a')); fs.statSync(path.win); function f(process, require, __dirname) { fs.statSync(process.cwd()); fs.statSync(require.resolve('a')); fs.statSync(__dirname); }", []string{"fs.statSync(path.join(__dirname, a))", "fs.statSync(path.join())", "fs.statSync(path.parse('a'))", "fs.statSync(other.join('a'))", "fs.statSync(require.resolve(a))", "fs.statSync(pathToFileURL('a'))", "fs.statSync(path.win)", "fs.statSync(process.cwd())", "fs.statSync(require.resolve('a'))", "fs.statSync(__dirname)"}},
    {"security/detect-non-literal-fs-filename", "import { readFile as a, promises as b } from 'node:fs'; import c from 'fs-extra'; import * as d from 'fs/promises'; const { promises: { stat } } = require('fs'); const e = require('fs').promises; a(x); b.open(x); c.exists(x); d.rm(x); stat(x); e.unlink(x); require('node:fs/promises').mkdir(x);", []string{"a(x)", "b.open(x)", "c.exists(x)", "d.rm(x)", "stat(x)", "e.unlink(x)", "require('node:fs/promises').mkdir(x)"}},
    {"security/detect-non-literal-fs-filename", "import fs from 'fs'; fs.rename('a', x); fs.symlinkSync('a', x); fs.link(x, 'a'); fs.copyFile('a', x); fs.unwatchFile(x); fs.writeFile('a', x); fs.rename('a', 'b', x); fs.close(x); fs.other.readFile(x); fs.promises.a.readFile(x); fs[y](x); other.readFile(x); readFile(x);", []string{"fs.rename('a', x)", "fs.symlinkSync('a', x)", "fs.link(x, 'a')", "fs.copyFile('a', x)", "fs.unwatchFile(x)"}},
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
