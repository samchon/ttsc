# Conventions

## Product

Plugin descriptors are JS and transform logic is Go; JS transform functions are not public contract. First-party plugin options live in a `*.config.*` file found by an upward walk from the entry. Shipped packages accept only `configFile` beyond host entry keys.

Tests, fixtures, CI, wiring, dependencies and generated baselines are specification. Change them only on request or for a product reason, and say so.

## Layout

A TypeScript source file exports one symbol named after it, right after the imports. Helpers of one concern become one namespace.

## Inputs

Trust declared types; callers match the contract.

- Never test a typed value for its type, shape or `NaN`.
- Decode external input by its grammar alone.
  - External input includes user configuration, files and process output.

Branch at runtime only to:

- narrow a declared union;
- choose an integer-dependent calculation;
- enforce a domain condition the types cannot express.

## Algorithms

Each algorithm has one owner, so search for it before writing a helper.

Port each algorithm whole from its paper or from MIT, BSD, Apache-2.0, zlib or ISC source. Design one only when no paper or permissive source solves the problem, and record the searches that came up empty. Copy no source under any other license. Keep the upstream reference and required attribution beside the adapted source.

## Documents

Update the matching guide under `website/src/content/docs/` in the same change.

A package README gives what the package is, when to use it, installation, the smallest working setup and a link to its guide. The guide holds internals, protocols and edge cases.

## Comments

Write doc comments under the [writing rules](../prompting/documentation.md). A maintained declaration's doc comment answers its [contracts](../contracts/SKILL.md).

Comment non-obvious logic with why it takes that approach. Record the assumptions, invariants and cost bounds future changes must preserve, citing the issue that set each one, such as `samchon/ttsc#1246`.
