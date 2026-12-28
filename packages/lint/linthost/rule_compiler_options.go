package linthost

import shimcore "github.com/microsoft/typescript-go/shim/core"

// ruleCompilerOptions answers what a type-aware rule may ask about the compiler
// options its checker works with. It reads the options of the current Program
// and hands out no way to change them. Without a Program, it answers as an empty
// configuration does.
//
// A new answer must come from an option that decides types. The findings kept
// between two checks are withdrawn when such an option moves, but not when an
// output path does (see lintIncrementalConfigHash). For the same reason only a
// rule with a checker gets the value: a finding that depends on the text alone
// outlives every change of the options.
type ruleCompilerOptions struct {
  options *shimcore.CompilerOptions
}

func (o ruleCompilerOptions) source() *shimcore.CompilerOptions {
  if o.options == nil {
    return &shimcore.CompilerOptions{}
  }
  return o.options
}

// strictNullChecks reports whether `null` and `undefined` are types of their
// own, by the option itself or by `strict`.
func (o ruleCompilerOptions) strictNullChecks() bool {
  options := o.source()
  return options.GetStrictOptionValue(options.StrictNullChecks)
}

// noPropertyAccessFromIndexSignature reports whether `a.b` is an error when only
// an index signature gives the type of `a` the key `b`.
func (o ruleCompilerOptions) noPropertyAccessFromIndexSignature() bool {
  return o.source().NoPropertyAccessFromIndexSignature.IsTrue()
}

// isolatedDeclarations reports whether an exported declaration has to spell its
// type.
func (o ruleCompilerOptions) isolatedDeclarations() bool {
  return o.source().IsolatedDeclarations.IsTrue()
}
