package linthost

import "testing"

// TestNoUnneededTernaryUsesIntrinsicBooleanCoercion verifies the
// no-unneeded-ternary fix coerces with double negation, never a named Boolean.
//
// A lexical or replaced global Boolean must not change the rewrite, and
// assignment or logical conditions keep their precedence.
//
//  1. Fix ternaries over sources that shadow Boolean by a function declaration or a
//     parameter.
//  2. Fix ternaries over low-precedence assignment and logical conditions and over
//     inverted false-then-true branches.
//  3. Assert each complete rewritten output uses !! or ! with the required
//     parentheses.
//
// @evidence contracts/testing.md#behavioral-verification Real ternary edits use intrinsic coercion for function/parameter shadowing and preserve assignment/logical precedence and false/true inversion.
// @evidence contracts/testing.md#independent-expectations Intrinsic logical negation evaluates the condition once without resolving a named binding; complete authored outputs preserve grouping for double negation and inverted branches.
// @evidence contracts/testing.md#distinguishing-cases Function and parameter shadowing, low-precedence assignment/logical expressions and inverted branches distinguish binding and precedence failures.
// @evidence contracts/testing.md#execution-ownership Parser, Engine and disk edit applier execute within this Go unit; no installed artifact or product subprocess is used.
func TestNoUnneededTernaryUsesIntrinsicBooleanCoercion(t *testing.T) {
  assertFixSnapshot(t, "no-unneeded-ternary", `function Boolean(){return false}; const out=1 ? true : false;`, `function Boolean(){return false}; const out=!!1;`)
  assertFixSnapshot(t, "no-unneeded-ternary", `function f(Boolean,x){return x ? true : false}`, `function f(Boolean,x){return !!x}`)
  assertFixSnapshot(t, "no-unneeded-ternary", `const out=(x=y) ? true : false;`, `const out=!!((x=y));`)
  assertFixSnapshot(t, "no-unneeded-ternary", `const out=a || b ? true : false;`, `const out=!!(a || b);`)
  assertFixSnapshot(t, "no-unneeded-ternary", `const out=a || b ? false : true;`, `const out=!(a || b);`)
  // Two equal branches need no condition, unless reading it can have an effect.
  assertFixSnapshot(t, "no-unneeded-ternary", `const out=a ? false : (false);`, `const out=false;`)
  assertReportOnlySnapshot(t, "no-unneeded-ternary", `const out=a() ? true : true;`)
  assertReportOnlySnapshot(t, "no-unneeded-ternary", `const out=a ? true : /* why */ true;`)
}
