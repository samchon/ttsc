package linthost

import "testing"

// TestDeclarationDetailsRecordEveryCommentImportersRead verifies an edit of a
// documentation comment counts as a moved declaration wherever another file's
// rule reads that comment and the declaration output does not hold it (#2559).
//
// An importer keeps its type-scoped findings while the declarations it reaches
// stand. `typescript/no-deprecated` reads the comment of each declaration of a
// name, so a comment that nothing records leaves its finding stale.
//
//  1. Put a comment in one place of a source, and leave it out.
//  2. Compare the details of both texts, with and without removeComments.
//  3. Require a difference where importers read the comment, and none for a
//     comment inside a body that a written type hides or for a line comment.
//
// @evidence contracts/testing.md#behavioral-verification The details are the exact value the resident graph compares to decide whether importers run again.
// @evidence contracts/testing.md#independent-expectations Each row follows from which declarations TypeScript lists for a name and from what declaration output prints, not from the recorded text.
// @evidence contracts/testing.md#distinguishing-cases An overload's implementation is told apart from its signature and from an unrelated function; every nested place is told apart from a hidden body.
// @evidence contracts/testing.md#execution-ownership Parsed texts in memory; no Program, project or process starts.
func TestDeclarationDetailsRecordEveryCommentImportersRead(t *testing.T) {
  const comment = "/** @deprecated */ "
  for _, c := range []struct {
    name, before, after string
    // kept and removed are the expected differences with comments in the
    // declaration output and with removeComments.
    kept, removed bool
  }{
    {"function overload's implementation", "export function f(a: string): void;\n", "export function f(a: unknown): void {}\n", true, true},
    {"method overload's implementation", "export class C {\n  m(a: string): void;\n  ", "m(a: unknown): void {}\n}\n", true, true},
    {"constructor overload's implementation", "export class C {\n  constructor(a: string);\n  ", "constructor(a: unknown) {}\n}\n", true, true},
    {"overload signature", "", "export function f(a: string): void;\nexport function f(a: unknown): void {}\n", false, true},
    {"function after another signature", "export declare function g(): void;\n", "export function f(): void {}\n", false, true},
    {"function", "", "export function f(): void {}\n", false, true},
    {"variable", "", "export const v = 1;\n", false, true},
    // Behind a token of its own line the compiler reads no documentation, except
    // in front of an export specifier.
    {"enum member", "export enum E {\n  ", "A, B }\n", false, true},
    {"type literal's member", "export type T = {\n  ", "a: number };\n", false, true},
    {"interface member", "export interface I {\n  ", "a: number }\n", false, true},
    {"interface member behind its brace", "export interface I { ", "a: number }\n", false, false},
    {"object's property", "export const o = {\n  ", "a: 1 };\n", false, true},
    {"inferred result's property", "export function f() { return {\n  ", "a: 1 }; }\n", false, true},
    {"export specifier", "const a = 1;\nexport { ", "a };\n", false, true},
    {"namespace member", "export namespace N {\n  ", "export const a = 1; }\n", false, true},
    {"local of a hidden body", "export function f(): void {\n  ", "const a = 1; }\n", false, false},
  } {
    t.Run(c.name, func(t *testing.T) {
      plain := parseTSFile(t, "/project/a.ts", c.before+c.after)
      documented := parseTSFile(t, "/project/a.ts", c.before+comment+c.after)
      for _, mode := range []struct {
        removeComments, want bool
      }{{false, c.kept}, {true, c.removed}} {
        moved := declarationDetails(plain, mode.removeComments) != declarationDetails(documented, mode.removeComments)
        if moved != mode.want {
          t.Errorf("removeComments %v: moved %v, want %v", mode.removeComments, moved, mode.want)
        }
      }
    })
  }
  member := func(comment string) string {
    return declarationDetails(parseTSFile(t, "/project/a.ts", "export interface I {\n  "+comment+"a: number;\n}\n"), true)
  }
  if member("// note\n  ") != member("") {
    t.Error("a line comment above a member moved the declarations")
  }
}
