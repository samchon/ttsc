package linthost

import "testing"

// TestFixNoVarKeepsANameThatAHoistedFunctionReadsEarly verifies no-var withholds
// its fix where a function declaration can use the variable before the statement
// that declares it.
//
// A function declaration exists from the start of its block. Code above the
// `var` reads undefined through it, and the same read of a `let` throws. The
// order of the text shows none of that, because the function stands below.
//
//  1. Call, hand on or export such a function, directly and through another one,
//     and require the source to stay as it is.
//  2. Let nobody reach the function before the declaration, and require `let`.
//
// @evidence contracts/testing.md#behavioral-verification The real fixer leaves or rewrites each complete source.
// @evidence contracts/testing.md#independent-expectations ECMAScript hoists function declarations and forbids reading a `let` before its declaration has run, which decides every row.
// @evidence contracts/testing.md#distinguishing-cases A call above the declaration stands beside one below it, an export beside a module that loads others and one that loads none, and a type import beside a value import.
// @evidence contracts/testing.md#execution-ownership The rule and the edit applier run on parsed text in the lint Go process.
func TestFixNoVarKeepsANameThatAHoistedFunctionReadsEarly(t *testing.T) {
  for _, source := range []string{
    "export {}; load(); var a = {}; function load() { return a; }",
    "function f() { load(); var a = {}; function load() { return a; } }",
    "export {}; on('b', load); var a = {}; function load() { return a; }",
    "export {}; on({ load }); var a = {}; function load() { return a; }",
    "export {}; start(); var a = {}; function start() { load(); } function load() { return () => a; }",
    "import './b'; var a = {}; export function load() { return a; }",
    "import { b } from './b'; var a = {}; function load() { return a; } export { load };",
    "export * from './b'; var a = {}; export function start() { load(); } function load() { return a; }",
    "const b = require('./b'); var a = {}; export function load() { return a; }",
  } {
    t.Run(source, func(t *testing.T) { assertNoFixSnapshot(t, "no-var", source) })
  }
  for _, pair := range [][2]string{
    {"export {}; var a = {}; load(); function load() { return a; }", "export {}; let a = {}; load(); function load() { return a; }"},
    {"export {}; f(); var a = {}; function load() { return a; }", "export {}; f(); let a = {}; function load() { return a; }"},
    {"export {}; var a = {}; function load() { return a ?? load(); }", "export {}; let a = {}; function load() { return a ?? load(); }"},
    {"export {}; var a = {}; b(); function b() { c(); } function c() { b(); return a; }", "export {}; let a = {}; b(); function b() { c(); } function c() { b(); return a; }"},
    {"var a = {}; export function load() { return a; }", "let a = {}; export function load() { return a; }"},
    {"import type { B } from './b'; var a = {}; export function load() { return a; }", "import type { B } from './b'; let a = {}; export function load() { return a; }"},
    {"import './b'; var a = {}; export const load = () => a;", "import './b'; let a = {}; export const load = () => a;"},
    {"export {}; f({ load: 1 }); var a = {}; function load() { return a; }", "export {}; f({ load: 1 }); let a = {}; function load() { return a; }"},
  } {
    t.Run(pair[0], func(t *testing.T) { assertFixSnapshot(t, "no-var", pair[0], pair[1]) })
  }
}
