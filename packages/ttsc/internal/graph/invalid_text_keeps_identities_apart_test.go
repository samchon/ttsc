package graph

import (
  "testing"
  "unicode/utf8"
)

// TestInvalidTextKeepsIdentitiesApart verifies names and files whose bytes are
// no UTF-8 keep identities of their own on the wire.
//
// JSON replaces each such byte with the same character, so two keys, or two
// files, had arrived as one (samchon/ttsc#2919).
//
//  1. Map ids of members that differ only in such bytes, plain and in brackets,
//     beside members whose text only looks like a quoted byte.
//  2. Require valid, distinct ids of the written spelling that map to themselves.
//  3. Map two files that differ only in such a byte, and a declaration of one.
//
// @evidence contracts/testing.md#behavioral-verification The operations that name wire facts receive the bytes the compiler holds, and their answers must be text a JSON reader returns unchanged.
// @evidence contracts/testing.md#independent-expectations Every spelling is written out. UTF-8 defines which bytes are invalid: the two halves of a surrogate pair, and a Latin-1 letter.
// @evidence contracts/testing.md#distinguishing-cases High against low halves, a plain against a bracketed segment, a real U+FFFD, and a literal backslash spelling at the start and inside a name all differ.
// @evidence contracts/testing.md#execution-ownership Authored strings only. The paths are absent, so resolving them may look up their ancestors; no Program or process is started.
func TestInvalidTextKeepsIdentitiesApart(t *testing.T) {
  paths := NewWirePaths("C:/checkout/app")
  paths.mapper.canonicalize = func(path string) string { return path }
  source := "C:/checkout/app/src/main.ts"
  seen := map[string]bool{}
  for _, item := range []struct{ name, wire string }{
    {appendObjectMemberName("api", "\xED\xA0\xBD"), `api.\xED\xA0\xBD`},
    {appendObjectMemberName("api", "\xED\xB8\x80"), `api.\xED\xB8\x80`},
    {appendObjectMemberName("api", "\xED\xA0\xBD.x"), `api["\xED\xA0\xBD.x"]`},
    {appendObjectMemberName("api", "\xED\xB8\x80.x"), `api["\xED\xB8\x80.x"]`},
    {appendObjectMemberName("api", "\uFFFD"), "api.\uFFFD"},
    {appendObjectMemberName("api", `\xED`), `api.\\xED`},
    {`\xED`, `\\xED`},
  } {
    want := "src/main.ts#" + item.wire + ":variable"
    wire, err := paths.NodeID(nodeID(source, item.name, NodeVariable))
    if err != nil || wire != want || !utf8.ValidString(wire) || seen[wire] {
      t.Errorf("%q = %q, %v; want %q", item.name, wire, err, want)
    }
    seen[wire] = true
  }

  for _, item := range []struct{ file, wire string }{
    {"C:/checkout/app/src/\xE9.ts", `src/\xE9.ts`},
    {"C:/checkout/app/src/\xE8.ts", `src/\xE8.ts`},
    {"C:/checkout/app/src/\u00E9.ts", "src/\u00E9.ts"},
  } {
    if wire, err := paths.File(item.file); err != nil || wire != item.wire {
      t.Errorf("%q = %q, %v; want %q", item.file, wire, err, item.wire)
    }
    for _, id := range []string{
      nodeID(item.file, "main", NodeFunction),
      nodeID(item.file, item.file, NodeModule),
    } {
      wire, err := paths.NodeID(id)
      if err != nil || !utf8.ValidString(wire) || nodeFile(wire) != item.wire {
        t.Errorf("%q = %q, %v; want an id of %q", id, wire, err, item.wire)
      }
    }
  }
}
