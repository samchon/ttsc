package linthost

import "testing"

// TestNoUselessConstructorPreservesArgumentFiltering verifies constructor forwarding facts.
//
// An implicit derived constructor forwards every caller argument. A zero-arg
// or fixed positional super call filters extra arguments and is meaningful.
//
// 1. Parse each authored base or derived constructor with the owning Engine.
// 2. Assert exact findings for empty base and unchanged forwarding only.
// 3. Leave out the names, as an editor does while they are typed, and require
// no finding.
//
// @evidence contracts/testing.md#behavioral-verification The Engine permits argument filtering, reordering, parameter work and a reopened base constructor while reporting unchanged derived forwarding and an empty base constructor.
// @evidence contracts/testing.md#independent-expectations The implicit derived constructor's all-argument forwarding differs from super() and fixed positional calls, independently of a particular invocation's argument count. This syntax oracle does not establish runtime equivalence: explicit rest spread also observes the array iterator.
// @evidence contracts/testing.md#distinguishing-cases Zero arguments, positional filtering, exact rest, the arguments object, reordered/default/destructured parameters, visibility with and without a base, parameter properties and names that are still missing have authored finding-count oracles.
// @evidence contracts/testing.md#execution-ownership TestNoUselessConstructorPreservesArgumentFiltering uses runRuleFindingsSnapshot in the enrolled Go rules unit batch without compiling or installing a consumer or launching a host.
func TestNoUselessConstructorPreservesArgumentFiltering(t *testing.T) {
  cases := []struct {
    name, source string
    want         int
  }{
    {"empty-base", "class A { constructor() {} }", 1},
    {"zero-filter", "class A {} class B extends A { constructor() { super(); } }", 0},
    {"positional-filter", "class A {} class B extends A { constructor(a: unknown, b: unknown) { super(a, b); } }", 0},
    {"rest", "class A {} class B extends A { constructor(...args: unknown[]) { super(...args); } }", 1},
    {"prefix-rest", "class A {} class B extends A { constructor(a: unknown, ...args: unknown[]) { super(a, ...args); } }", 0},
    {"reordered", "class A {} class B extends A { constructor(a: unknown, b: unknown) { super(b, a); } }", 0},
    {"default", "class A {} class B extends A { constructor(a = 1) { super(a); } }", 0},
    {"destructured", "class A {} class B extends A { constructor({a}: {a: number}) { super(a); } }", 0},
    {"private", "class A { private constructor() {} }", 0},
    {"protected", "class A {} class B extends A { protected constructor(...args: unknown[]) { super(...args); } }", 0},
    {"public-derived", "class A {} class B extends A { public constructor(...args: unknown[]) { super(...args); } }", 0},
    {"public-base", "class A { public constructor() {} }", 1},
    {"arguments", "class A {} class B extends A { constructor() { super(...arguments); } }", 1},
    {"arguments-named", "class A {} class B extends A { constructor(a: unknown, b: unknown) { super(...arguments); } }", 1},
    {"arguments-default", "class A {} class B extends A { constructor(a = 1) { super(...arguments); } }", 0},
    {"arguments-destructured", "class A {} class B extends A { constructor({ a }: any) { super(...arguments); } }", 0},
    {"rest-of-another-name", "class A {} class B extends A { constructor(...args: unknown[]) { super(...others); } }", 0},
    {"rest-of-a-member", "class A {} class B extends A { constructor(...args: any) { super(...args.a); } }", 0},
    {"rest-behind-a-name", "class A {} class B extends A { constructor(a: unknown, ...args: unknown[]) { super(...args); } }", 0},
    {"not-a-rest", "class A {} class B extends A { constructor(args: unknown[]) { super(...args); } }", 0},
    {"another-call", "class A {} class B extends A { constructor(...args: unknown[]) { f(...args); } }", 0},
    {"another-statement", "class A {} class B extends A { constructor(...args: unknown[]) { return f(...args); } }", 0},
    {"another-expression", "class A {} class B extends A { constructor(...args: unknown[]) { args; } }", 0},
    {"parenthesized", "class A {} class B extends A { constructor(...args: unknown[]) { (super(...(args))); } }", 1},
    {"overload", "class A { constructor(); constructor(a?: unknown) { f(a); } }", 0},
    {"arguments-and-more", "class A {} class B extends A { constructor() { super(...arguments, 1); } }", 0},
    {"parameter-property", "class A { constructor(private value: number) {} }", 0},
    {"parameter-decorator", "declare const dec: any; class A {} class B extends A { constructor(@dec ...args: unknown[]) { super(...args); } }", 0},
    {"names-still-to-be-typed", "class A {} class B extends A { constructor(...) { super(...) } }", 0},
    {"arguments-behind-a-missing-name", "class A {} class B extends A { constructor(...) { super(...arguments); } }", 0},
    {"ordinary-work", "class A { value = 0; constructor() { this.value++; } }", 0},
  }
  for _, c := range cases {
    t.Run(c.name, func(t *testing.T) {
      _, _, findings := runRuleFindingsSnapshot(t, "no-useless-constructor", c.source, nil)
      if len(findings) != c.want {
        t.Errorf("findings=%d, want %d: %+v", len(findings), c.want, findings)
      }
    })
  }
}
