package main

import (
  "testing"
)

// TestCommonPrefix covers the helper feeding the abbreviation fallback.
//
// @evidence contracts/testing.md#behavioral-verification commonPrefix returns the longest shared prefix of the supplied names, the single name itself, and the empty string for no overlap or no input.
// @evidence contracts/testing.md#independent-expectations Each expected prefix is a literal beside its input.
// @evidence contracts/testing.md#distinguishing-cases Shared, single, disjoint and empty inputs are the boundary cases.
// @evidence contracts/testing.md#execution-ownership TestCommonPrefix is a Go unit test of the shim_audit tool package: it calls the analysis helper in-process on literal or synthetic type-checker values and starts no Go toolchain run.
func TestCommonPrefix(t *testing.T) {
  cases := []struct {
    in   []string
    want string
  }{
    {[]string{"OEKParentheses", "OEKTypeAssertions", "OEKSatisfies"}, "OEK"},
    {[]string{"TypeFlagsAny", "TypeFlagsObject"}, "TypeFlags"},
    {[]string{"Foo"}, "Foo"},
    {[]string{"abc", "xyz"}, ""},
    {nil, ""},
  }
  for _, c := range cases {
    if got := commonPrefix(c.in); got != c.want {
      t.Errorf("commonPrefix(%v) = %q, want %q", c.in, got, c.want)
    }
  }
}
