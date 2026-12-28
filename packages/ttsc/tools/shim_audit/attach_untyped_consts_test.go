package main

import (
  "reflect"
  "testing"
)

// TestAttachUntypedConsts is the crux: it pins both the type-name attribution
// (longest wins) and the abbreviation fallback that closes the untyped+
// unprefixed blind spot (OuterExpressionKinds' OEKExcludeJSDocTypeAssertion),
// plus the negative twins that must NOT over-attach.
//
// @evidence contracts/testing.md#behavioral-verification Untyped constants attach to their enum type by longest type-name prefix and, failing that, by a shared abbreviation prefix, while unrelated constants stay unattached.
// @evidence contracts/testing.md#independent-expectations The expected attachments are literal maps written from the enum naming convention, for example OEK constants joining OuterExpressionKinds.
// @evidence contracts/testing.md#distinguishing-cases Negative cases that must not over-attach sit beside the attaching ones.
// @evidence contracts/testing.md#execution-ownership TestAttachUntypedConsts is a Go unit test of the shim_audit tool package: it calls the analysis helper in-process on literal or synthetic type-checker values and starts no Go toolchain run.
func TestAttachUntypedConsts(t *testing.T) {
  t.Run("abbreviation fallback (OEK blind spot)", func(t *testing.T) {
    enums := []string{"OuterExpressionKinds", "Kind"}
    typed := map[string][]string{
      "OuterExpressionKinds": {"OEKParentheses", "OEKTypeAssertions", "OEKNonNullAssertions", "OEKSatisfies"},
      "Kind":                 {"KindCallExpression", "KindIdentifier"},
    }
    untyped := []string{"OEKExcludeJSDocTypeAssertion", "KindFoo", "Unrelated"}
    got := attachUntypedConsts(enums, typed, untyped)
    want := map[string][]string{
      "OuterExpressionKinds": {"OEKExcludeJSDocTypeAssertion"},
      "Kind":                 {"KindFoo"},
    }
    if !reflect.DeepEqual(got, want) {
      t.Errorf("got %v, want %v", got, want)
    }
  })

  t.Run("longest type-name prefix wins", func(t *testing.T) {
    enums := []string{"Foo", "FooBar"}
    got := attachUntypedConsts(enums, nil, []string{"FooBarBaz", "FooQux"})
    want := map[string][]string{"FooBar": {"FooBarBaz"}, "Foo": {"FooQux"}}
    if !reflect.DeepEqual(got, want) {
      t.Errorf("got %v, want %v", got, want)
    }
  })

  t.Run("no abbreviation candidate when members are type-name-prefixed", func(t *testing.T) {
    enums := []string{"NodeFlags"}
    typed := map[string][]string{"NodeFlags": {"NodeFlagsNone", "NodeFlagsConst"}}
    // "NodeFlagsExtra" attaches via the type name; "NFXfoo" must NOT attach
    // (no spurious 2/3-char "NF"/"Nod" abbreviation candidate is created).
    got := attachUntypedConsts(enums, typed, []string{"NodeFlagsExtra", "NFXfoo"})
    want := map[string][]string{"NodeFlags": {"NodeFlagsExtra"}}
    if !reflect.DeepEqual(got, want) {
      t.Errorf("got %v, want %v", got, want)
    }
  })

  t.Run("lowercase boundary is not a member", func(t *testing.T) {
    got := attachUntypedConsts([]string{"Modifier"}, nil, []string{"Modifierabc"})
    if len(got) != 0 {
      t.Errorf("expected no attachment, got %v", got)
    }
  })

  t.Run("short shared prefix (<3) is not used as an abbreviation", func(t *testing.T) {
    // Tristate members share only "TS" (2 chars); an unrelated "TSConfig" const
    // must not be pulled in by an over-broad abbreviation.
    enums := []string{"Tristate"}
    typed := map[string][]string{"Tristate": {"TSUnknown", "TSFalse", "TSTrue"}}
    got := attachUntypedConsts(enums, typed, []string{"TSConfig"})
    if len(got) != 0 {
      t.Errorf("expected no attachment, got %v", got)
    }
  })
}
