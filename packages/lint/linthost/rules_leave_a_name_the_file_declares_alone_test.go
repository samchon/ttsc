package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestRulesLeaveANameTheFileDeclaresAlone verifies a rule about a built-in
// reports the built-in and stays silent once the file gives its name to another
// value. A rule that compares the name alone reports both.
//
// The value of a local `Date` or `RegExp` is unknown, so the advice for the
// built-in is wrong for it, and an edit that follows the advice breaks the code.
//
//  1. Run each rule on a source that uses a built-in, and require a finding.
//  2. Declare the name in front of the same source, and require none. A type of
//     that name hides no value, so there the finding stays.
//  3. Import the name from the Node module that exports the built-in, and
//     require the finding again.
//  4. Import the module under another name and the name from another module, and
//     require that the module decides.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed source and returns its findings.
// @evidence contracts/testing.md#independent-expectations The scopes of ECMAScript decide which value a name has, and the documentation of Node names the modules that export its globals.
// @evidence contracts/testing.md#distinguishing-cases Each source is run as a global, as a local value and, for a Node global, as an import, so a rule that asks nothing and one that refuses every declaration both fail.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestRulesLeaveANameTheFileDeclaresAlone(t *testing.T) {
  runBesideOthers(t)
  count := func(rule, source string) int {
    file := parseTSXFile(t, "/virtual/main.tsx", source)
    return len(NewEngine(RuleConfig{rule: SeverityError}).Run([]*shimast.SourceFile{file}, nil))
  }
  for _, row := range []struct{ rule, name, source, module string }{
    {rule: "react/jsx-key", name: "Array", source: "Array.from(a, (b) => <li />);"},
    {rule: "react/no-array-index-key", name: "String", source: "a.map((b, i) => <li key={String(i)} />);"},
    {rule: "security/detect-eval-with-expression", name: "eval", source: "eval(a);"},
    {rule: "security/detect-new-buffer", name: "Buffer", source: "new Buffer(a);", module: "node:buffer"},
    {rule: "security/detect-no-csrf-before-method-override", name: "express", source: "express.csrf(); express.methodOverride();"},
    {rule: "security/detect-non-literal-regexp", name: "RegExp", source: "new RegExp(a);"},
    {rule: "security/detect-unsafe-regex", name: "RegExp", source: "new RegExp('(a+)+');"},
    {rule: "solid/no-proxy-apis", name: "Proxy", source: "import 'solid-js'; new Proxy(a, b);"},
    {rule: "solid/no-proxy-apis", name: "Proxy", source: "import 'solid-js'; Proxy.revocable(a, b);"},
    {rule: "unicorn/better-regex", name: "RegExp", source: "new RegExp('[0-9]');"},
    {rule: "unicorn/consistent-date-clone", name: "Date", source: "new Date(a.getTime());"},
    {rule: "unicorn/consistent-assert", name: "assert", source: "assert.equal(a, b);"},
    {rule: "unicorn/no-new-buffer", name: "Buffer", source: "new Buffer(1);", module: "buffer"},
    {rule: "unicorn/no-unnecessary-array-splice-count", name: "Number", source: "a.splice(1, Number.POSITIVE_INFINITY);"},
    {rule: "unicorn/no-unnecessary-slice-end", name: "Infinity", source: "a.slice(1, Infinity);"},
    {rule: "unicorn/prefer-bigint-literals", name: "BigInt", source: "BigInt(1);"},
    {rule: "unicorn/prefer-code-point", name: "String", source: "String.fromCharCode(1);"},
    {rule: "unicorn/prefer-date-now", name: "Date", source: "+new Date();"},
    {rule: "unicorn/prefer-date-now", name: "Date", source: "new Date().getTime();"},
    {rule: "unicorn/prefer-event-target", name: "EventEmitter", source: "new EventEmitter();", module: "node:events"},
    {rule: "unicorn/prefer-import-meta-properties", name: "fileURLToPath", source: "fileURLToPath(import.meta.url);", module: "node:url"},
    {rule: "unicorn/prefer-json-parse-buffer", name: "JSON", source: "JSON.parse(a.toString());"},
    {rule: "unicorn/prefer-set-size", name: "Set", source: "[...new Set(a)].length;"},
    // The label "utf-8" is right for the decoder and wrong everywhere else.
    {rule: "unicorn/text-encoding-identifier-case", name: "TextDecoder", source: "new TextDecoder('utf8');", module: "util"},
  } {
    if count(row.rule, row.source) == 0 {
      t.Errorf("%s reports nothing for %s", row.rule, row.source)
    }
    if count(row.rule, "const "+row.name+" = given; "+row.source) != 0 {
      t.Errorf("%s reports a local %s in %s", row.rule, row.name, row.source)
    }
    if count(row.rule, "interface "+row.name+" {} "+row.source) == 0 {
      t.Errorf("%s takes a type %s for the value in %s", row.rule, row.name, row.source)
    }
    if row.module != "" && count(row.rule, "import { "+row.name+" } from '"+row.module+"'; "+row.source) == 0 {
      t.Errorf("%s reports nothing for the %s of %s", row.rule, row.name, row.module)
    }
  }
  // A type has the same two readings.
  for _, row := range []struct{ rule, name, source string }{
    {rule: "functional/prefer-readonly-type", name: "Map", source: "let a: Map<b, c>;"},
    {rule: "functional/readonly-type", name: "ReadonlyArray", source: "let a: ReadonlyArray<b>;"},
    {rule: "typescript/array-type", name: "Array", source: "let a: Array<b>;"},
    {rule: "typescript/no-unsafe-function-type", name: "Function", source: "let a: Function;"},
    {rule: "unicorn/prefer-set-size", name: "Set", source: "let a: Set<b>; [...a].length;"},
  } {
    if count(row.rule, row.source) == 0 {
      t.Errorf("%s reports nothing for %s", row.rule, row.source)
    }
    if count(row.rule, "type "+row.name+"<A, B> = given; "+row.source) != 0 {
      t.Errorf("%s reports a local %s in %s", row.rule, row.name, row.source)
    }
  }
  // A module that is the built-in itself gives it to any name, and the same
  // name from another module is another value.
  for source, want := range map[string]int{
    "import check from 'node:assert'; check.equal(a, b);":                  1,
    "import { strict as assert } from 'node:assert'; assert.equal(a, b);":  0,
    "import { assert } from 'chai'; assert.equal(a, b);":                   0,
    "import Emitter from 'events'; new Emitter();":                         1,
    "import { EventEmitter } from '@angular/core'; new EventEmitter();":    0,
    "import * as url from 'node:url'; url.fileURLToPath(import.meta.url);": 1,
  } {
    if got := count("unicorn/consistent-assert", source) + count("unicorn/prefer-event-target", source) +
      count("unicorn/prefer-import-meta-properties", source); got != want {
      t.Errorf("%s has %d findings, want %d", source, got, want)
    }
  }
}
