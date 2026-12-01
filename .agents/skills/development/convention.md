# Conventions

## Ownership

Plugin descriptors are JS and transform logic is Go; JS transform functions are not public contract. First-party plugin options live in a `*.config.*` file found by an upward walk from the entry. Shipped packages accept only `configFile` beyond host entry keys.

In `packages/ttsc/src`, a file exports one symbol named after it, right after the imports. Helpers of one concern become one namespace.

The first 512 characters of `@ttsc/graph`'s MCP instruction say what the tool is, when to use it and why its facts hold. Measure any change to its logic, instruction or schema with the [graph benchmark](../benchmark/graph.md).

`@ttsc/evidence` semantics live in the website's Evidence guides and its invariants in the `packages/evidence/native` tests; change both together. Never make a graph pass by excluding, retargeting or deleting an author's citation. Never add a rule that judges whether a reason is sincere.

Update the matching guide under `website/src/content/docs/` in the same change.

Tests, fixtures, CI, wiring, dependencies and generated baselines are specification. Change them only on request or for a product reason, and say so.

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

## Comments

Write doc comments under the [writing rules](../prompting/documentation.md). A maintained declaration's doc comment answers its [contracts](../contracts/SKILL.md).

Comment non-obvious logic with why it takes that approach. Record the assumptions, invariants and cost bounds future changes must preserve, citing the issue that set each one, such as `samchon/ttsc#1246`.
