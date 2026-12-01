# Common Implementation Principles

Answer from the declaration, its callees and its callers. Keep simple decisions brief.

## Principled Implementation

Why does the method give the required result throughout its supported domain?

Connect the method and its bounds to the domain, a specification or an independent source. Explain the boundary cases and the basis of constants, tolerances and exceptions.

Repair failures at the decision or operation that causes them. A fixture-specific rule or substituted result cannot establish correctness for the domain.

## Clear and Simple Design

Does the surface give its consumers the capabilities they need at the right owner?

Trace each non-obvious member, option or layer to a supported use. Reuse representations from their owner. Keep fixture-specific choices and test-only observations outside the contract the product exposes.

For a type, name what the values mean and represent variants explicitly when optional fields would admit impossible combinations. Identify the boundary that establishes the remaining invariants.

## Prohibited Implementation Shortcuts

Does the declaration avoid every shortcut below, or state the one it keeps?

- Special-casing consumers, fixtures, expected answers or measurements.
- Monkey-patching or otherwise replacing foreign methods, globals or internals.
- Production behavior added only to pass a test.
- A disproven assumption kept under wrappers, retries or exceptions.

Contract-defined constants and paths for a real supported difference are allowed. State any such special case and its basis.

## Meaningful documentation

Can readers use the declaration correctly and verify its non-obvious choices?

Explain what the declaration does, which conditions callers must meet and what they can rely on. Include ownership, effects, failures, units, clocks, defaults and the meaning of optional states where these affect use.

Put the premise and derivation beside an operation that needs explaining. Identify where its numbers come from and distinguish a measurement from a fitted value or convention.

Write it under the [writing rules](../prompting/documentation.md), with a blank comment line between prose and tags and a blank line between documented properties.
