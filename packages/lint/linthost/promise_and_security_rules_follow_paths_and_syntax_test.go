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

    {"promise/valid-params", "path.resolve(a, b); d.all(); q.race(1, 2); Promise.resolve(1, 2); p.then(); p.catch(a, b); p.then(...args);", []string{"Promise.resolve(1, 2)", "p.then()", "p.catch(a, b)"}},
    {"promise/no-return-wrap", "p.then((() => { return Promise.resolve(1); }));", []string{"Promise.resolve(1)"}},
    {"promise/no-return-wrap", "p.then(() => Promise.resolve(1)); q((() => { return Promise.resolve(1); }));", []string{"Promise.resolve(1)"}},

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
