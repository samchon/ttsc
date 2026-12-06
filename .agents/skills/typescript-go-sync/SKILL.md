---
name: typescript-go-sync
description: Keeps the compiler-target shims synchronized with TypeScript-Go.
---

# TypeScript-Go sync

The shims are the only compiler surface plugins use, one tree per compiler target. A missing re-export of an unmodified upstream API is a ttsc bug.

## Targets

| Target | Shims                 | Audit baseline      |
| ------ | --------------------- | ------------------- |
| 7.0    | `shim/`               | `baseline.json`     |
| 7.1    | `targets/7.1/bridge/` | `baseline-7.1.json` |

Shims are under `packages/ttsc`, and baselines under its `tools/shim_audit/`. 7.0 compiles against `github.com/microsoft/typescript-go`, and 7.1 against `github.com/microsoft/TypeScript/tsc`.

Only the 7.1 bridges may reach the compiler's `internal/` packages. The facades in `targets/7.1/facade/` alias the bridges at the 7.0 module paths. Run Go commands in the 7.1 modules with `GOWORK=off`.

## Generating

Run the generator in `packages/ttsc`, adding `-shim ./targets/7.1/bridge -internal github.com/microsoft/TypeScript/tsc/internal/` for 7.1. Never edit its output; `-check` reports drift.

```bash
go run '-modfile=tools/gen_shims/go.mod' ./tools/gen_shims/main.go
```

List a symbol the generator does not derive in the directory's `extra-shim.json`, or write it in a file marked `// gen_shims:hand-maintained`. Declare an unexported symbol with a bodiless `//go:linkname` and `import _ "unsafe"`. After a bridge changes, run `pnpm --filter ttsc shim:facade`.

## Bumping a compiler

1. Set the same compiler `require` in every shim, bridge and pinning consumer.
2. Refresh the sums through module or workspace resolution.
3. Run the generator with `GOWORK=off`.
4. Run `pnpm --filter ttsc shim:audit -fix`.
5. Regenerate the 7.1 facades.
6. Fix hand-maintained files and `extra-shim.json` for upstream changes.
7. Document public migrations in the [AST and Checker guide](../../../website/src/content/docs/development/concepts/tsgo.mdx).

Never add a permanent absolute `replace`. When `go work sync` leaves a module stale, set its requirements with `go mod edit -require` and run `go mod download`. Keep previously exported enum families. For 7.1, set `tests/test-e2e/fixtures/ttsc/compiler-target-probe/typescript-7.1.json` to the `typescript` nightly whose `gitHead` is the new commit.

## Verifying

CI runs `pnpm --filter ttsc shim:audit` on both targets, the Go suites through `pnpm run test:go` and `pnpm run test:go:7.1`, and the `linux-x64-typescript-7.1` boundary cell, which installs the pinned 7.1 nightly through the packed SDK. Accept a new gap with `-write-baseline` only on purpose, and give every `producer_exemptions` entry a rationale.

The audit proves only that code compiles. For each new graph-walk operation, add a runtime probe in `packages/lint/linthost/` that walks a Checker loaded through `loadProgram`.

Only a downstream plugin passing against a shim change proves it. Build and pack with your platform package, install the tarballs into `../typia` or another consumer, and run a test that uses the API:

```bash
pnpm --filter ttsc --filter @ttsc/unplugin --filter ./packages/ttsc-linux-x64 -r --workspace-concurrency=1 build
pnpm --filter ttsc --filter @ttsc/unplugin --filter ./packages/ttsc-linux-x64 exec pnpm pack --out "../../experimental/tarballs/%s.tgz"
```
