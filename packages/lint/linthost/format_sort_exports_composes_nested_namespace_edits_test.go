package linthost

import "testing"

// TestFormatSortExportsComposesNestedNamespaceEdits verifies that sorting
// a moved ambient declaration also applies edits inside it.
//
//  1. Parse a declaration file with leading JSDoc and nested namespace bodies.
//  2. Apply one pass of the export sorter to all three statement lists.
//  3. Compare the complete source, including indentation and JSDoc.
//
// @evidence contracts/testing.md#behavioral-verification One rule and fix pass moves the top-level class, the nested namespace and the public type. Exact output catches overlapping edits that would otherwise be dropped.
// @evidence contracts/testing.md#independent-expectations Authored output puts each public declaration ahead of its local peer while retaining indentation and the outer namespace's documentation.
// @evidence contracts/testing.md#distinguishing-cases The outer namespace moves as a whole while its own list and a descendant list also change. The declaration-file path exercises ambient ordering of a class.
// @evidence contracts/testing.md#execution-ownership This Go unit applies edits with the native syntax rule and fixer in-process. No downstream compiler or installed package runs.
func TestFormatSortExportsComposesNestedNamespaceEdits(t *testing.T) {
  source := "/** Local namespace. */\n" +
    "declare namespace Local {\n" +
    "  type Inside = string;\n" +
    "  export namespace Nested {\n" +
    "    type Private = string;\n" +
    "    export type Value = Private;\n" +
    "  }\n" +
    "}\n" +
    "export declare class Public {}\n"
  expected := "export declare class Public {}\n" +
    "/** Local namespace. */\n" +
    "declare namespace Local {\n" +
    "  export namespace Nested {\n" +
    "    export type Value = Private;\n" +
    "    type Private = string;\n" +
    "  }\n" +
    "  type Inside = string;\n" +
    "}\n"
  assertFixSnapshotFile(t, "format/sort-exports", "main.d.ts", source, expected)
}
