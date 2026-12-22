package main

import (
  "go/token"
  "go/types"
  "reflect"
  "strings"
  "testing"

  "golang.org/x/tools/go/packages"
)

// TestLinknameRe pins the two //go:linkname target shapes the reachability scan
// must recognize — a package-level symbol and a (pointer-)receiver method — plus
// slashed (nested) package suffixes, and rejects non-typescript-go targets.
//
// @evidence contracts/testing.md#behavioral-verification The linkname regular expression recognizes package-level and pointer-receiver method targets, including nested package suffixes, and rejects non-typescript-go targets.
// @evidence contracts/testing.md#independent-expectations The expected package, name and hit values are literal strings written beside each input line.
// @evidence contracts/testing.md#distinguishing-cases Receiver and plain forms, slashed package suffixes and a foreign target are the decision differences.
// @evidence contracts/testing.md#execution-ownership TestLinknameRe is a Go unit test of the shim_audit tool package: it calls the analysis helper in-process on literal or synthetic type-checker values and starts no Go toolchain run.
func TestLinknameRe(t *testing.T) {
  cases := []struct {
    line     string
    wantPkg  string
    wantName string
    wantHit  bool
  }{
    {"//go:linkname checkerGetMinArgumentCount github.com/microsoft/TypeScript/tsc/internal/checker.(*Checker).getMinArgumentCount", "checker", "getMinArgumentCount", true},
    {"//go:linkname x github.com/microsoft/TypeScript/tsc/internal/checker.(Checker).foo", "checker", "foo", true},
    {"//go:linkname GetSourceFileOfNode github.com/microsoft/TypeScript/tsc/internal/ast.getSourceFileOfNode", "ast", "getSourceFileOfNode", true},
    {"//go:linkname From github.com/microsoft/TypeScript/tsc/internal/vfs/cachedvfs.From", "vfs/cachedvfs", "From", true},
    {"//go:linkname FS github.com/microsoft/TypeScript/tsc/internal/vfs/osvfs.FS", "vfs/osvfs", "FS", true},
    {"//go:linkname foo runtime.bar", "", "", false}, // not a tsgo internal target
    {"// just a comment", "", "", false},
  }
  for _, c := range cases {
    m := linknameRe.FindStringSubmatch(c.line)
    if !c.wantHit {
      if m != nil {
        t.Errorf("expected no match for %q, got %v", c.line, m)
      }
      continue
    }
    if m == nil {
      t.Errorf("expected match for %q, got none", c.line)
      continue
    }
    if m[1] != c.wantPkg || m[2] != c.wantName {
      t.Errorf("for %q: got pkg=%q name=%q, want pkg=%q name=%q", c.line, m[1], m[2], c.wantPkg, c.wantName)
    }
  }
}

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

// TestTierOf pins the kind→tier mapping the gate and report depend on.
//
// @evidence contracts/testing.md#behavioral-verification tierOf maps the six authored finding kinds to their literal confidence tiers; the enum-removal tier is checked by the removal-specific test.
// @evidence contracts/testing.md#independent-expectations The expected tier numbers are literals from the audit's stated tier policy.
// @evidence contracts/testing.md#distinguishing-cases The six rows include tier-one, tier-two, tier-three and default-tier cases; their authored mapping detects a changed result for those kinds.
// @evidence contracts/testing.md#execution-ownership TestTierOf is a Go unit test of the shim_audit tool package: it calls the analysis helper in-process on literal or synthetic type-checker values and starts no Go toolchain run.
func TestTierOf(t *testing.T) {
  cases := map[string]int{"ENUM": 1, "FUNC": 2, "PRODUCER": 2, "ESCAPE": 3, "ENUM?": 4, "UNEXPORTED": 4}
  for kind, want := range cases {
    if got := tierOf(kind); got != want {
      t.Errorf("tierOf(%q) = %d, want %d", kind, got, want)
    }
  }
}

// TestIndexInternalPackages proves dependency-only internal type packages stay
// available to the named producer-contract scanner and load failures stay fatal.
//
// @evidence contracts/testing.md#behavioral-verification indexInternalPackages keeps dependency-only internal type packages available and reports a package whose types are missing as a closed failure.
// @evidence contracts/testing.md#independent-expectations The expected index entries and error map follow from the synthetic packages the test builds.
// @evidence contracts/testing.md#distinguishing-cases A loaded dependency, the same dependency with nil Types and the same with one error contrast success and failure.
// @evidence contracts/testing.md#execution-ownership TestIndexInternalPackages is a Go unit test of the shim_audit tool package: it calls the analysis helper in-process on literal or synthetic type-checker values and starts no Go toolchain run.
func TestIndexInternalPackages(t *testing.T) {
  dependencyTypes := types.NewPackage(internalPrefix+"lsp/lsproto", "lsproto")
  dependency := &packages.Package{
    PkgPath: internalPrefix + "lsp/lsproto",
    Types:   dependencyTypes,
  }
  root := &packages.Package{
    PkgPath: internalPrefix + "lsp",
    Types:   types.NewPackage(internalPrefix+"lsp", "lsp"),
    Imports: map[string]*packages.Package{dependency.PkgPath: dependency},
  }
  indexed, errored := indexInternalPackages([]*packages.Package{root})
  if indexed["lsp"] != root || indexed["lsp/lsproto"] != dependency || len(errored) != 0 {
    t.Fatalf("indexed=%+v errored=%+v, want root and dependency", indexed, errored)
  }

  dependency.Types = nil
  indexed, errored = indexInternalPackages([]*packages.Package{root})
  if indexed["lsp/lsproto"] != nil || errored["lsp/lsproto"] == "" {
    t.Fatalf("failed dependency indexed=%+v errored=%+v, want closed failure", indexed, errored)
  }

  // One error leaves partial types behind.
  dependency.Types, dependency.Errors = dependencyTypes, []packages.Error{{Msg: "undefined: Gone"}}
  indexed, errored = indexInternalPackages([]*packages.Package{root})
  if indexed["lsp/lsproto"] != nil || !strings.Contains(errored["lsp/lsproto"], "undefined: Gone") {
    t.Fatalf("erroneous dependency indexed=%+v errored=%+v, want its error", indexed, errored)
  }
}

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

// TestIsReachable covers the structural recursion plus the decisive case: an
// internal named type is reachable only when the shim exposes it.
//
// @evidence contracts/testing.md#behavioral-verification isReachable treats basic types and composites of them as reachable and an internal named type as reachable only after the shim exposes it.
// @evidence contracts/testing.md#independent-expectations The expected booleans follow from the reachability rule the audit documents, using synthetic types.
// @evidence contracts/testing.md#distinguishing-cases The same internal named type is checked unexposed and exposed.
// @evidence contracts/testing.md#execution-ownership TestIsReachable is a Go unit test of the shim_audit tool package: it calls the analysis helper in-process on literal or synthetic type-checker values and starts no Go toolchain run.
func TestIsReachable(t *testing.T) {
  fresh := func() map[types.Type]bool { return map[types.Type]bool{} }
  r := reachable{}

  if !isReachable(types.Typ[types.Int], r, fresh()) {
    t.Error("basic int should be reachable")
  }
  if !isReachable(types.NewPointer(types.NewSlice(types.Typ[types.String])), r, fresh()) {
    t.Error("pointer-to-slice-of-basic should be reachable")
  }

  pkg := types.NewPackage("github.com/microsoft/TypeScript/tsc/internal/checker", "checker")
  obj := types.NewTypeName(token.NoPos, pkg, "Foo", nil)
  named := types.NewNamed(obj, types.NewStruct(nil, nil), nil)
  if isReachable(named, reachable{}, fresh()) {
    t.Error("internal checker.Foo must be UNreachable when the shim does not expose it")
  }
  exposed := reachable{}
  exposed.add("checker", "Foo")
  if !isReachable(named, exposed, fresh()) {
    t.Error("internal checker.Foo must be reachable once the shim exposes it")
  }
  for _, unnamed := range []types.Type{
    types.NewMap(types.NewPointer(named), types.Typ[types.Int]),
    types.NewMap(types.Typ[types.Int], types.NewPointer(named)),
  } {
    if isReachable(unnamed, reachable{}, fresh()) || !isReachable(unnamed, exposed, fresh()) {
      t.Errorf("%s must follow both its key and its element", unnamed)
    }
  }
}
