---
name: typescript-go-sync
description: Keeps the compiler-target shims synchronized with TypeScript-Go.
---

# TypeScript-Go sync

The shims are the only compiler surface plugins use, one tree per compiler target. A missing re-export of an unmodified upstream API is a ttsc bug.

## Targets

TypeScript 7.0 uses the generator's default flags.

- Shims: `packages/ttsc/shim/<name>`
- Modules: `github.com/microsoft/typescript-go/shim/<name>`
- Compiler: `github.com/microsoft/typescript-go`
- Audit baseline: `tools/shim_audit/baseline.json`

TypeScript 7.1:

- Bridges: `packages/ttsc/targets/7.1/bridge/<name>`
- Bridge modules: `github.com/microsoft/TypeScript/tsc/shim/<name>`
- Facades: `targets/7.1/facade/<name>`, at the 7.0 module paths
- Compiler: `github.com/microsoft/TypeScript/tsc`
- Generator flags:
  - `-shim ./targets/7.1/bridge`
  - `-internal github.com/microsoft/TypeScript/tsc/internal/`
- Audit baseline: `baseline-7.1.json`

Go imports a module's `internal/` tree only from paths under that module. 7.1 code that reaches the compiler therefore lives in the bridges, and the facades only alias them. Run Go commands in the 7.1 modules with `GOWORK=off`.

## Adding an API

Find the symbol under the target's compiler module in `$(go env GOMODCACHE)`.

If the generator derives it, run the generator in `packages/ttsc` with the target's flags. Never edit generated files; `-check` reports drift.

```bash
go run '-modfile=tools/gen_shims/go.mod' ./tools/gen_shims/main.go
```

Otherwise list the symbol in the directory's `extra-shim.json`, or write it in a file marked `// gen_shims:hand-maintained`. Declare an unexported symbol with a bodiless `//go:linkname` and `import _ "unsafe"`.

After a 7.1 bridge changes, regenerate its facades with `pnpm --filter ttsc shim:facade`.

## Bumping a compiler

1. Set the same compiler `require` in every shim, bridge and pinning consumer.
2. Refresh sums through the real module or workspace resolution.
3. Run the generator with `GOWORK=off`.
4. Run `pnpm --filter ttsc shim:audit -fix`.
5. Regenerate the 7.1 facades.
6. Fix hand-maintained files and `extra-shim.json` for upstream changes.

Never add a permanent absolute `replace`. When `go work sync` leaves a module stale, set its requirements with `go mod edit -require` and run `go mod download`.

For 7.1, set `tests/test-e2e/fixtures/ttsc/compiler-target-probe/typescript-7.1.json` to the `typescript` nightly whose `gitHead` is the new commit. The installation and 7.1 E2E lanes install it.

Upstream changes include renames, signature changes and export flips. Keep previously exported enum families, and document public migrations in the [AST and Checker guide](../../../website/src/content/docs/development/concepts/tsgo.mdx).

## Audit

CI runs `pnpm --filter ttsc shim:audit` on every target, which checks each bodiless `go:linkname` against its target's signature. CI also runs the Go suites per target with `pnpm run test:go` and `pnpm run test:go:7.1`, and an E2E lane on the pinned 7.1 nightly.

Accept a new gap into a baseline with `-write-baseline` only on purpose. Give every `producer_exemptions` entry a rationale.

The audit proves only that code compiles. For each new graph-walk operation, add a runtime probe in `packages/lint/linthost/` that walks a Checker loaded through `loadProgram`.

## Consumer validation

Only a downstream plugin passing against a shim change proves it. Build and pack with your platform package, install the tarballs into `../typia` or another consumer, and run a test that uses the API:

```bash
pnpm --filter ttsc --filter @ttsc/unplugin --filter ./packages/ttsc-linux-x64 -r --workspace-concurrency=1 build
pnpm --filter ttsc --filter @ttsc/unplugin --filter ./packages/ttsc-linux-x64 exec pnpm pack --out "../../experimental/tarballs/%s.tgz"
```
