package ast

import "testing"

// TestIsBinaryExpression verifies the node predicate used for assignments.
//
//  1. Supply binary and unary nodes without any child expressions.
//  2. Require a match only for the binary expression.
//
// @evidence contracts/testing.md#behavioral-verification Calls the exported predicate on both kinds.
// @evidence contracts/testing.md#independent-expectations The authored syntax kinds determine the answer.
// @evidence contracts/testing.md#distinguishing-cases Both inputs are expressions but only one is binary.
// @evidence contracts/testing.md#execution-ownership In-memory Go unit with no parser or checker.
func TestIsBinaryExpression(t *testing.T) {
  if !IsBinaryExpression(&Node{Kind: KindBinaryExpression}) || IsBinaryExpression(&Node{Kind: KindPrefixUnaryExpression}) {
    t.Fatal("binary and unary expressions were not distinguished")
  }
}
