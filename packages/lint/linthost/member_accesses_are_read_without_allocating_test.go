package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestMemberAccessesAreReadWithoutAllocating verifies a member access is taken
// apart without an object of its own for the key.
//
// Rules ask for the parts of nearly every expression. Each `x.y` once left a
// string header of 16 bytes behind, 18 MiB in one full check. They filled the
// spans of the small objects that a resident host keeps, so the heap held
// 10 MiB of nearly empty spans after the check.
//
//  1. Parse one expression for each form of a member access, and one other.
//  2. Require the key, or the expression in the brackets, and both flags.
//  3. Require no allocation unless brackets spell the key.
//
// @evidence contracts/testing.md#behavioral-verification The parser makes the expressions, and referenceMemberParts takes them apart as the rules ask it to.
// @evidence contracts/testing.md#independent-expectations The keys, flags and allowed allocations are authored beside each source text.
// @evidence contracts/testing.md#distinguishing-cases Dots separate a key in the tree from a copied one, an unknown key in brackets separates a prepared copy from a needed one, and the call separates a member from another expression.
// @evidence contracts/testing.md#execution-ownership One virtual file needs no Program, checker or process.
func TestMemberAccessesAreReadWithoutAllocating(t *testing.T) {
  cases := []struct {
    source   string
    member   bool
    key      string
    dynamic  bool
    optional bool
    private  bool
    // allocates allows the copy of a key that brackets spell.
    allocates bool
  }{
    {source: `object.name;`, member: true, key: "name"},
    {source: `object?.name;`, member: true, key: "name", optional: true},
    {source: `object.#name;`, member: true, key: "#name", private: true},
    {source: `object[name];`, member: true, dynamic: true},
    {source: `object["name"];`, member: true, key: "name", allocates: true},
    {source: `object();`},
  }
  for _, c := range cases {
    statement := parseTS(t, c.source).Statements.Nodes[0]
    node := statement.AsExpressionStatement().Expression
    member, ok := referenceMemberParts(node)
    if ok != c.member {
      t.Errorf("%s: a member access: %t, want %t", c.source, ok, c.member)
      continue
    }
    if ok {
      if object := identifierText(member.object); object != "object" {
        t.Errorf("%s: the object is %q", c.source, object)
      }
      if c.dynamic {
        if member.staticKey != nil || identifierText(member.dynamicKey) != "name" {
          t.Errorf("%s: the key in brackets is lost", c.source)
        }
      } else if member.staticKey == nil || *member.staticKey != c.key || member.dynamicKey != nil {
        t.Errorf("%s: the key is not %q alone", c.source, c.key)
      }
      if member.optional != c.optional || member.private != c.private {
        t.Errorf("%s: optional %t and private %t, want %t and %t",
          c.source, member.optional, member.private, c.optional, c.private)
      }
    }
    if c.allocates {
      continue
    }
    if allocated := testing.AllocsPerRun(10, func() { referenceMemberParts(node) }); allocated != 0 {
      t.Errorf("%s: %.0f allocations, want none", c.source, allocated)
    }
  }
}
