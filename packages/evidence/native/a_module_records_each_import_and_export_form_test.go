package evidence

import (
  "reflect"
  "testing"
)

/**
 * Verifies the tables of a module hold each name that it imports or publishes,
 * and no name that the source leaves out.
 *
 * A citation resolves through these tables. A form that is missing makes a
 * right citation unresolved, and an entry without a name would answer for one
 * that nobody wrote.
 *
 * 1. Parse a module with every import form, a side effect and unnamed ones.
 * 2. Compare the import table with a literal one.
 * 3. Parse a module with every export form and compare the export table.
 * 4. Compare the default bindings of a name exported as a value and as a type.
 *
 * @evidence contracts/testing.md#behavioral-verification collectImportBindings, collectModuleExports and collectDefaultExportBindings read parsed sources, and each whole table is compared.
 * @evidence contracts/testing.md#independent-expectations The tables are literals written from the syntax of each line.
 * @evidence contracts/testing.md#distinguishing-cases A default, a renamed, a quoted, a namespace, a required and a type-only import stand beside a side effect, an alias of a namespace, an empty specifier and a missing name. A name exported once as a value stays a value whichever line comes first.
 * @evidence contracts/testing.md#execution-ownership TestAModuleRecordsEachImportAndExportForm is a Go unit entry that parses strings in process and reads no file.
 */
func TestAModuleRecordsEachImportAndExportForm(t *testing.T) {
  imports := collectImportBindings(parseTestSourceFile(t, "src/imports.ts", `
import "./effect";
import fallback from "./a";
import both, { named, renamed as local, type Kind } from "./b";
import type Only from "./c";
import * as space from "./d";
import { "quoted name" as quoted } from "./e";
import { "" as empty, missing as , } from "./f";
import nowhere from "";
import required = require("./g");
import alias = space.inner;
`))
  if want := map[string]importBinding{
    "fallback": {Local: "fallback", Specifier: "./a", Imported: "default"},
    "both":     {Local: "both", Specifier: "./b", Imported: "default"},
    "named":    {Local: "named", Specifier: "./b", Imported: "named"},
    "local":    {Local: "local", Specifier: "./b", Imported: "renamed"},
    "Kind":     {Local: "Kind", Specifier: "./b", Imported: "Kind", TypeOnly: true},
    "Only":     {Local: "Only", Specifier: "./c", Imported: "default", TypeOnly: true},
    "space":    {Local: "space", Specifier: "./d", Namespace: true},
    "quoted":   {Local: "quoted", Specifier: "./e", Imported: "quoted name"},
    "required": {Local: "required", Specifier: "./g", Namespace: true},
  }; !reflect.DeepEqual(imports, want) {
    t.Errorf("imports %+v, want %+v", imports, want)
  }

  exports := collectModuleExports(parseTestSourceFile(t, "src/exports.ts", `
export * from "./a";
export type * from "./b";
export * as space from "./c";
export * as "" from "./d";
export { named, renamed as local, type Kind } from "./e";
export { "" as empty, missing as , } from "./f";
export type { Only } from "./g";
`))
  if want := []moduleExport{
    {Specifier: "./a"},
    {Specifier: "./b", TypeOnly: true},
    {Public: "Kind", Specifier: "./e", Imported: "Kind", TypeOnly: true},
    {Public: "Only", Specifier: "./g", Imported: "Only", TypeOnly: true},
    {Public: "local", Specifier: "./e", Imported: "renamed"},
    {Public: "named", Specifier: "./e", Imported: "named"},
    {Public: "space", Specifier: "./c", Namespace: true},
  }; !reflect.DeepEqual(exports, want) {
    t.Errorf("exports %+v, want %+v", exports, want)
  }

  for source, typeOnly := range map[string]bool{
    "export { value as default };":                                         false,
    "export type { value as default };":                                    true,
    "export { value as default };\nexport type { value as default };":      false,
    "export type { value as default };\nexport { value as default };":      false,
    "export type { value as default };\nexport { type value as default };": true,
  } {
    bindings := collectDefaultExportBindings(parseTestSourceFile(t, "src/default.ts", source).Statements)
    if len(bindings) != 1 || bindings["value"].TypeOnly != typeOnly {
      t.Errorf("%q binds %+v, want a type alone: %t", source, bindings, typeOnly)
    }
  }
}
