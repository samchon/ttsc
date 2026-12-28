package main

import (
  "reflect"
  "testing"
)

// TestDedupe locks the determinism guarantee: one entry per kind|pkg|symbol,
// keeping the lexicographically smallest detail, ordered by pkg, kind, symbol.
//
// @evidence contracts/testing.md#behavioral-verification dedupe keeps one finding per kind, package and symbol with the lexicographically smallest detail, ordered by package, kind and symbol.
// @evidence contracts/testing.md#independent-expectations The expected slice is written literally.
// @evidence contracts/testing.md#distinguishing-cases A duplicate key with a larger detail and distinct kinds and packages show the ordering and tie-break.
// @evidence contracts/testing.md#execution-ownership TestDedupe is a Go unit test of the shim_audit tool package: it calls the analysis helper in-process on literal or synthetic type-checker values and starts no Go toolchain run.
func TestDedupe(t *testing.T) {
  in := []finding{
    {"FUNC", "checker", "B", "detail-z"},
    {"FUNC", "checker", "B", "detail-a"}, // duplicate key, smaller detail wins
    {"FUNC", "ast", "A", "d2"},
    {"ENUM", "ast", "A", "d1"},
  }
  got := dedupe(in)
  want := []finding{
    {"ENUM", "ast", "A", "d1"},
    {"FUNC", "ast", "A", "d2"},
    {"FUNC", "checker", "B", "detail-a"},
  }
  if !reflect.DeepEqual(got, want) {
    t.Errorf("dedupe mismatch:\n got %+v\nwant %+v", got, want)
  }
}
