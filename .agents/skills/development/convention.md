# Conventions

## Product

Plugin descriptors are JS and transform logic is Go; JS transform functions are not public contract. First-party plugin options live in a `*.config.*` file found by an upward walk from the entry. Shipped packages accept only `configFile` beyond host entry keys.

Tests, fixtures, CI, wiring, dependencies and generated baselines are specification. Change them only on request or for a product reason, and say so.

## Layout

- Follow the dependency order. `packages/ttsc` imports no other package of this repository. `lint`, `banner`, `strip`, `paths`, `graph`, `unplugin`, `vscode` and `wasm` build on it, `evidence` on `lint`, `metro` on `unplugin` and `playground` on `wasm`. `factory` stands alone.
- Import other packages only at public entry points. Promote helpers needed by higher layers to the lower package's public API instead of copying them.
- Export one symbol per TypeScript source file, named after it, right after the imports. Helpers of one concern become one namespace.
- Give each folder and each Go package one responsibility. Keep what no other module may import in an `internal/` folder.

## Declarations

- Name object types. Give each object variant in a union a literal discriminant.
- Write each signature once.
- Place default parameters last and merge duplicate imports from one module.

## Results and errors

- Report missed limits and refused inputs with the values that decided them.
- Propagate upstream errors and warnings whenever an operation composes or caches another.
- Distinguish an absent input from an unreadable one. Never swallow a failure or treat it as an empty answer.
- Report all independent static errors at each offending input's source in deterministic order. Skip only checks with failed prerequisites.

## Documents

Update the matching guide under `website/src/content/docs/` in the same change.

A package README gives what the package is, when to use it, installation, the smallest working setup and a link to its guide. Everything else belongs in the guide.

## Comments

Follow the [writing rules](../prompting/documentation.md) in public and private declarations alike. A maintained declaration's doc comment answers its [contracts](../contracts/SKILL.md).

Open with one short line. After a blank line, detail only what the name, type and signature leave unsaid, such as units, clocks, ownership, the derivation of a constant or tolerance, effects and failures.

Comment non-obvious logic with why it takes that approach. Record the assumptions, invariants and cost bounds future changes must preserve, with the issue that set each one. Record a decided exclusion, with its reopening condition, at the closest declaration.
