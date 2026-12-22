package driver_test

import (
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverUnusedDeclarationDiagnosticIsNotFiltered verifies the driver
// withholds unused-declaration findings only on overload signatures.
//
// TypeScript-Go checks the type parameters of every declaration of a function,
// method, call or construct signature, where tsc checks only the last one. The
// driver removes the findings on the earlier signatures. A filter that takes
// every signature without a body also hides what both compilers report, and one
// that knows only functions lets the others through (samchon/ttsc#2408).
//
//  1. Declare one unused name per line of a source under noUnusedLocals and
//     noUnusedParameters.
//  2. Diagnose the Program.
//  3. Require a finding on every line with an unused name but the overloads'.
//
// @evidence contracts/testing.md#behavioral-verification Program.Diagnostics returns the finding of each marked line and none for an overload line.
// @evidence contracts/testing.md#independent-expectations tsc's rule, that only the last declaration of a symbol is checked for its own type parameters and an ambient one never, states which lines are marked. An implementation that a namespace merges with keeps TypeScript-Go's finding, since it is no overload.
// @evidence contracts/testing.md#distinguishing-cases Overloads of a function, a method, a method signature, a call signature and a construct signature stay silent with one and with two unused parameters; an unused interface, an implementation, the last or only signature of each bodiless kind, a callback type and an infer type inside a signature are reported.
// @evidence contracts/testing.md#execution-ownership Go test/driver directly loads and diagnoses the temporary Program with ForceNoEmit, without starting a compiler CLI.
func TestDriverUnusedDeclarationDiagnosticIsNotFiltered(t *testing.T) {
  lines := []struct {
    text     string
    reported bool
  }{
    {"interface UnusedInterface<T> { value: T; }", true},
    {"export function one<T>(input: unknown): string;", false},
    {"export function one(input: unknown): string { return String(input); }", false},
    {"export function two<T, U>(input: unknown): string;", false},
    {"export function two(input: unknown): string { return String(input); }", false},
    {"export function implemented<T>(): void {}", true},
    {"export function merged<T>(): void {}", true},
    {"export namespace merged { export const value = 1; }", false},
    {"export declare function ambient<T>(): void;", false},
    {"export interface Signatures {", false},
    {"  method<T>(input: string): void;", false},
    {"  method<T>(input: number): void;", true},
    {"  <T>(input: string): void;", false},
    {"  <T>(input: number): void;", true},
    {"  new <T, U>(input: string): object;", false},
    {"  new <T, U>(input: number): object;", true},
    {"  alone<T, U>(): void;", true},
    {"}", false},
    {"export abstract class Methods {", false},
    {"  method<T>(input: string): void;", false},
    {"  method<T, U>(input: number): void;", false},
    {"  method(input: unknown): void { void input; }", false},
    {"  implemented<T>(): void {}", true},
    {"  abstract alone<T>(): void;", true},
    {"}", false},
    {"export function nested(call: <T>() => void): void;", true},
    {"export function nested(call: () => void): void { call(); }", false},
    {"export function infers(value: [] extends (infer U)[] ? 1 : 2): void;", true},
    {"export function infers(value: unknown): void { void value; }", false},
  }
  var source strings.Builder
  var want []int
  for index, line := range lines {
    source.WriteString(line.text + "\n")
    if line.reported {
      want = append(want, index+1)
    }
  }
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"strict":true,"module":"commonjs","target":"es2020","noUnusedLocals":true,"noUnusedParameters":true},"files":["index.ts"]}`)
  writeProjectFile(t, root, "index.ts", source.String())
  prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceNoEmit: true})
  if err != nil || len(diags) != 0 {
    t.Fatalf("load: %v %#v", err, diags)
  }
  defer prog.Close()
  var got []int
  for _, diagnostic := range prog.Diagnostics() {
    if diagnostic.Code != 6196 && diagnostic.Code != 6205 {
      t.Errorf("unexpected finding: %s", diagnostic)
    }
    got = append(got, diagnostic.Line)
  }
  slices.Sort(got)
  if !slices.Equal(got, want) {
    t.Fatalf("findings on lines %v, want %v: %v", got, want, prog.Diagnostics())
  }
}
