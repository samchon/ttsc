package graph

import "testing"

// TestNodeFileReadsOnlySymbolIDs verifies the file of a node id, which an
// address of an artifact does not have, and a quoted text that is no byte.
//
//  1. Ask for the file of a declaration, a file and an address.
//  2. Parse names whose backslashes quote nothing.
//
// @evidence contracts/testing.md#behavioral-verification NodeFile and the id parser answer for literal ids.
// @evidence contracts/testing.md#independent-expectations The grammar is path#name:kind. A byte is quoted by two uppercase hexadecimal digits from 80 on, because smaller ones are valid text.
// @evidence contracts/testing.md#distinguishing-cases The three names differ in one digit from a quoted byte.
// @evidence contracts/testing.md#execution-ownership The functions are called in this process with values of the test. No file or process is involved.
func TestNodeFileReadsOnlySymbolIDs(t *testing.T) {
  for id, want := range map[string]string{
    "src/a.ts#run:function": "src/a.ts",
    "src/a.ts":              "",
    "prisma:Sale.price":     "",
  } {
    if got := NodeFile(id); got != want {
      t.Errorf("the file of %q is %q, want %q", id, got, want)
    }
  }
  for written, want := range map[string]string{
    `\xE9`: "\xE9",
    `\x79`: `\x79`,
    `\xEG`: `\xEG`,
  } {
    parts, ok := parseNodeID("a.ts#" + written + ":variable")
    if !ok || parts.name != want {
      t.Errorf("the name %q was read as %q, want %q", written, parts.name, want)
    }
  }
}
