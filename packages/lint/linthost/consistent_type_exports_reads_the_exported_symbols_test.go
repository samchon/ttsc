package linthost

import (
  "path"
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestConsistentTypeExportsReadsTheExportedSymbols verifies the rule judges an
// exported name by what it stands for, wherever it is declared
// (samchon/ttsc#2742).
//
//  1. Load one Program with a module of types, one of values and one user file
//     per row.
//  2. Require the reported export declarations of every user file.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on files of a real Program with its checker.
// @evidence contracts/testing.md#independent-expectations The authored declarations decide which names have a value.
// @evidence contracts/testing.md#distinguishing-cases Local, imported and re-exported types stand beside classes, written type exports, merged names and unresolved ones.
// @evidence contracts/testing.md#execution-ownership One Program over texts in memory serves all rows; no command or project folder takes part.
func TestConsistentTypeExportsReadsTheExportedSymbols(t *testing.T) {
  runBesideOthers(t)
  rows := map[string]struct {
    source string
    want   []string
  }{
    "local.ts":    {"interface A {} type B = 1; const c = 1; export { A, B as D }; export { A as E, c };", []string{"export { A, B as D };", "export { A as E, c };"}},
    "imported.ts": {"import { T } from './types'; export { T };", []string{"export { T };"}},
    "again.ts":    {"export { T } from './types'; export * from './types'; export * as n from './types';", []string{"export { T } from './types';", "export * from './types';", "export * as n from './types';"}},
    "values.ts":   {"export class C {} export type V = 1;", nil},
    "silent.ts":   {"import { C } from './values'; interface M {} const M = 1; enum E {} export { C, M, E }; export * from './values'; export { C as F } from './values';", nil},
    "written.ts":  {"import type { T } from './types'; import { C } from './values'; export type { T }; export { type T as U, C }; export type * from './types'; export {};", nil},
    "nothing.ts":  {"export * from './empty';", nil},
    "missing.ts":  {"export { X } from './nowhere'; export * from './nowhere'; export { Y } from './types';", nil},
  }
  files := map[string]string{
    "tsconfig.json": `{"compilerOptions":{"module":"commonjs","strict":true,"target":"ES2022","types":[]},"files":["types.ts","empty.ts","nothing.ts","local.ts","imported.ts","again.ts","values.ts","silent.ts","written.ts","missing.ts"]}`,
    "types.ts":      "export interface T {}\n",
    "empty.ts":      "export {};\n",
  }
  for name, row := range rows {
    files[name] = row.source
  }
  program, _, err := loadMemoryProgram(t, memoryProjectRoot(t), files, loadProgramOptions{forceNoEmit: true, needsRuleChecker: true})
  if err != nil || program == nil || program.checker == nil {
    t.Fatalf("load: program %v, error %v", program != nil, err)
  }
  defer program.close()
  engine, err := newRuleSnapshotEngine("typescript/consistent-type-exports", nil)
  if err != nil {
    t.Fatal(err)
  }
  judged := 0
  for _, file := range program.userSourceFiles() {
    row, ok := rows[path.Base(string(file.FileName()))]
    if !ok {
      continue
    }
    judged++
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{file}, program.checker) {
      got = append(got, file.Text()[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%q reports %q, want %q", row.source, got, row.want)
    }
  }
  if judged != len(rows) {
    t.Errorf("the Program holds %d of %d files", judged, len(rows))
  }
  recordBehavioralWitness(t, "typescript/consistent-type-exports", behavioralWitnessChecker)
}
