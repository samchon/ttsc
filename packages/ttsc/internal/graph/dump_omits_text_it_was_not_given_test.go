package graph

import "testing"

// TestDumpOmitsTextItWasNotGiven verifies a span outside the supplied text
// leaves out what would be read there, and the declaration stays.
//
// The caller supplies the texts beside the graph. A span of another text must
// not end the dump, nor quote what does not belong to the declaration.
//
//  1. Project one declaration with a member against its text, no text, and texts
//     that end before, at and after the member.
//  2. Require the place and the signature only where the text holds them.
//
// @evidence contracts/testing.md#behavioral-verification NewDumpFacts projects one node five times, and its evidence, signature and member are read.
// @evidence contracts/testing.md#independent-expectations The spans are offsets into one literal text, so each expected signature is a slice of it.
// @evidence contracts/testing.md#distinguishing-cases Only the length of the text differs between the rows.
// @evidence contracts/testing.md#execution-ownership The functions are called in this process with values of the test. No file or process is involved.
func TestDumpOmitsTextItWasNotGiven(t *testing.T) {
  const file, text = "/project/a.ts", "const box = { size: 1 };"
  node := &Node{
    ID: nodeID(file, "box", NodeVariable), Name: "box", Simple: "box", Kind: NodeVariable, File: file,
    Pos: 5, End: 23, SignatureEnd: 11,
    ObjectMembers: []ObjectMember{{Name: "size", Kind: NodeVariable, Pos: 13, End: 21, SignatureEnd: 21}},
  }
  for _, row := range []struct {
    sources   map[string]string
    line      int
    signature string
    member    DumpObjectMember
  }{
    {map[string]string{file: text}, 1, "box =", DumpObjectMember{Name: "size", Kind: "property", Line: 1, Signature: "size: 1"}},
    {nil, 0, "", DumpObjectMember{Name: "size", Kind: "property"}},
    {map[string]string{file: text[:3]}, 0, "", DumpObjectMember{Name: "size", Kind: "property"}},
    {map[string]string{file: text[:5]}, 1, "", DumpObjectMember{Name: "size", Kind: "property"}},
    {map[string]string{file: text[:13]}, 1, "box =", DumpObjectMember{Name: "size", Kind: "property", Line: 1}},
    {map[string]string{file: text[:19]}, 1, "box =", DumpObjectMember{Name: "size", Kind: "property", Line: 1, Signature: "size:"}},
  } {
    facts, err := NewDumpFacts(&Graph{Nodes: map[string]*Node{node.ID: node}}, NewWirePaths("/project"), nil, row.sources)
    if err != nil {
      t.Fatal(err)
    }
    dumped := facts.Nodes[0]
    line := 0
    if dumped.Evidence != nil {
      line = dumped.Evidence.StartLine
    }
    if line != row.line || dumped.Signature != row.signature || dumped.ObjectMembers[0] != row.member {
      t.Errorf("with %q: line %d, signature %q, member %+v; want %d, %q, %+v",
        row.sources[file], line, dumped.Signature, dumped.ObjectMembers[0], row.line, row.signature, row.member)
    }
  }
}
