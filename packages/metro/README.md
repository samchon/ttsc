# `@ttsc/metro`

![banner of @ttsc/metro](https://ttsc.dev/og.jpg)

[![GitHub license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/samchon/ttsc/blob/master/LICENSE) [![NPM Version](https://img.shields.io/npm/v/@ttsc/metro.svg)](https://www.npmjs.com/package/@ttsc/metro) [![NPM Downloads](https://img.shields.io/npm/dm/@ttsc/metro.svg)](https://www.npmjs.com/package/@ttsc/metro) [![Build Status](https://github.com/samchon/ttsc/workflows/test/badge.svg)](https://github.com/samchon/ttsc/actions?query=workflow%3Atest) [![Guide Documents](https://img.shields.io/badge/Guide-Documents-forestgreen)](https://ttsc.dev/docs) [![Discord Badge](https://img.shields.io/badge/discord-samchon-d91965?style=flat&labelColor=5866f2&logo=discord&logoColor=white&link=https://discord.gg/E94XhzrUCZ)](https://discord.gg/E94XhzrUCZ)

Metro (React Native / Expo) adapter for `ttsc` plugins.

React Native and Expo bundle with **Metro**, which transpiles each file with Babel (`babel-preset-expo` / `@react-native/metro-babel-transformer`). Babel strips TypeScript types and never runs TypeScript transformers, so neither the `ttsc` CLI nor `@ttsc/unplugin` can reach an RN/Expo build. `@ttsc/metro` wires a Metro custom transformer that runs the `ttsc` plugin pass (typia, nestia, …) on each TypeScript file, then hands the result to your existing Expo/React-Native Babel transformer.

## Setup

Install `ttsc` and TypeScript-Go first. Then install the Metro adapter:

```bash
npm install -D ttsc typescript
npm install -D @ttsc/metro
```

Wrap your Metro config with `withTtsc`.

### Expo

```js
// metro.config.js
const { getDefaultConfig } = require("expo/metro-config");
const { withTtsc } = require("@ttsc/metro");

module.exports = withTtsc(getDefaultConfig(__dirname));
```

### Bare React Native

```js
// metro.config.js
const { getDefaultConfig } = require("@react-native/metro-config");
const { withTtsc } = require("@ttsc/metro");

module.exports = withTtsc(getDefaultConfig(__dirname));
```

`withTtsc` sets `transformer.babelTransformerPath`, routes top-level `transformerPath` through its worker wrapper (delegating to your existing worker, default `metro-transform-worker`, and preserving its cache-key contribution), and wraps `cacheStores` to validate per-module evidence before cache reuse; all other config fields are preserved. It auto-detects the upstream transformer to delegate to (`@expo/metro-config/babel-transformer` for Expo, then `@react-native/metro-babel-transformer`, then the legacy `metro-react-native-babel-transformer`). Those candidates, and a package name passed as `upstreamTransformer`, resolve from your project (`projectRoot`), so a transformer only the app installed is found even when the adapter itself lives outside the app's `node_modules`, as it does under pnpm or a linked workspace.

If your config already set `transformer.babelTransformerPath`, that transformer is **chained rather than replaced**: the `ttsc` pass runs first and then delegates to it, so wrapping a working config keeps what it configured. This is what makes `react-native-svg-transformer`, whose entire installation is that one assignment, keep working after you adopt `@ttsc/metro`. Pass `upstreamTransformer` explicitly to override both that and auto-detection. A config that is wrapped again, for example one from a shared package, keeps the transformer chosen either way. Its other options do not carry over: the last `withTtsc` call decides them.

The value is resolved from your `projectRoot`, exactly as Metro resolves it, so a relative `"./metro-svg.cjs"` and a bare `"react-native-svg-transformer"` both mean what they mean in your project rather than inside this package. A `babelTransformerPath` that names `@ttsc/metro`'s own transformer is never adopted as the upstream in any spelling, including a second copy installed elsewhere in your tree, because delegating this transformer into itself would recurse on every file. An explicit `upstreamTransformer` is taken as written, so it must not name this package.

Auto-detection only skips a candidate whose entry point is genuinely **not available**: the package is not installed, or it is installed but the requested subpath is not exported (Expo/React Native version skew). A candidate that _does_ resolve but fails while loading, whether from a top-level throw, an incompatible runtime ABI, or a missing peer or transitive dependency, surfaces its original error (as the `cause` of a `@ttsc/metro` wrapper) instead of being treated as absent. This stops a broken Expo/React Native install from silently falling through to the wrong transformer, and stops an explicit `upstreamTransformer` failure from being reported as if the module did not exist.

## Configuration

By default `@ttsc/metro` finds the nearest `tsconfig.json` from the file being transformed and runs the plugins configured there: the standard `ttsc` model. If that is the config you want, `withTtsc(getDefaultConfig(__dirname))` is enough.

Options are the second argument and mirror `@ttsc/unplugin`, plus a few Metro-specific knobs:

```js
module.exports = withTtsc(getDefaultConfig(__dirname), {
  project: "tsconfig.build.json",
  plugins: [{ transform: "typia/lib/transform" }],
  exclude: ["__tests__"],
});
```

- `project`: path to the `tsconfig.json` the transformer should read (resolved from `process.cwd()`).
- `compilerOptions`: a temporary overlay layered on the selected project config.
- `plugins`: an explicit `ttsc` plugin list override, or `false` to disable project plugins.
- `upstreamTransformer`: an explicit module path for the Babel transformer to delegate to, when neither the config's own transformer nor auto-detection is what you want.
- `include` / `exclude`: substring patterns matched against the project-relative file path, selecting which files run through the `ttsc` pass (`.ts`/`.tsx`/`.cts`/`.mts` only; declaration files, JavaScript files and anything below a `node_modules` directory always pass straight through).

Options are forwarded from the Metro **config** process to Metro's **worker** processes through the `TTSC_METRO_OPTIONS` environment variable, so they must stay JSON-serialisable (hence substring patterns rather than `RegExp`).

## How it works

For each TypeScript file Metro asks to transform:

1. `@ttsc/metro` runs the `ttsc` plugin pass (reusing `@ttsc/unplugin`'s transform core) → transformed **TypeScript** source.
2. The transformed source is handed to the upstream Expo/React-Native Babel transformer, which strips types, applies the RN transforms, and returns the Babel AST Metro consumes.
3. The pass also returns a source map back to your text, and `@ttsc/metro` moves the returned AST's locations through it, so the map Metro builds from that AST, and every stack trace and breakpoint, points at the lines you wrote rather than at the transformed text.
4. The delivery records its derived inputs and environment reads as per-result evidence; the worker wrapper attaches them to the result and wrapped cache stores validate them before reusing output.

The plugin contract and `tsconfig` discovery match the Unplugin integrations. Metro's worker has no build-start callback, so its shared transform cache validates the complete project snapshot on every hit instead of using a build-scoped first-delivery shortcut.

### Files outside the program

Metro resolves its own module graph, and that graph is not the set of files your `tsconfig` describes. A file Metro delivers that the compiled program does not contain is passed to the upstream transformer untransformed, and reported naming the file and the `tsconfig` it is missing from, once per file per compile in each Metro worker, since a Metro worker has no build boundary to reset the report at:

```
ttsc: /app/scripts/tool.ts is not part of the program described by /app/tsconfig.json,
so it was left untransformed. Add it to that project's "include" if ttsc plugins
should apply to it.
```

This is not a build error. The file is simply not this project's to transform, and the usual cause is a Metro graph reaching past the `tsconfig`'s `include`, such as a source beside `src` rather than inside it or one in a sibling workspace folder. Add it to that project's `include` if `ttsc` plugins should apply to it.

The report matters because passing through is not the same as leaving alone: a file that skips the `ttsc` pass keeps whatever plugin-driven syntax it carries, which fails at runtime rather than at build time. Declaration files, JavaScript files and files below `node_modules` never reach the pass at all, so they are not reported; they are filtered before it, as `include` / `exclude` above describes.

This is the shared core's answer rather than Metro's own, so every `@ttsc/unplugin` adapter gives the identical one. `@ttsc/metro` used to be alone in treating it as non-fatal while every adapter failed the build.

## Cache invalidation

Metro keys its transform cache on each file's own content plus one static transformer key computed once per run, and its babel-transformer contract has no per-file dependency registration. `@ttsc/metro` splits cross-file invalidation into two parts.

- **Static project-wide key.** The static key covers what can affect every module: adapter, compiler and plugin versions; resolved options; the upstream transformer's own key; every effective config source; the routed project walks' root-file membership and identities; and the snapshot epoch. In a workspace with nested or directory-linked `tsconfig.json` projects, each lexical subtree is walked under the nearest config that transformed files use; the project-map traversal follows symlinks and Windows junctions while a physical ancestor set cuts cycles without collapsing independent aliases. The project map itself is hashed so adding or removing a nested or linked project config also changes the key. Worker discovery retains the exact candidate predicates that selected its project instead of reconstructing them after selection. Adding or removing an included root file or editing any config source moves the key and re-transforms every module on the next run, because a new global declaration or config change can affect any file.
- **Per-module result evidence.** Each transform result carries the exact watch inputs derived for that file (plugin-reported dependencies, the reference graph's reach, globals, configs, resolution candidates, universal inputs and plugin source directories, honoring `dependenciesComplete` narrowed lists), the set of root files the project had, their generation evidence (host hash, graph hash and realpath, predicate observation or plugin-tree state), and any recorded environment-variable value digests. The internal worker wrapper installed through `transformerPath` attaches that evidence to the result; `withTtsc` wraps the configured `cacheStores` so every cache read validates those current file, resolution and environment facts before returning a hit. Missing, malformed, stale or volatile evidence returns a cache miss, and a volatile result is never persisted. A module that bypassed the ttsc pass carries empty evidence.

Modules share most of their inputs, so the cost of the evidence follows the number of distinct inputs. A cache store keeps each fact once, in entries of its own beside the module entries. A module entry whose facts were removed or altered is a cache miss. If another process clears the store, a running server writes the facts again with its next results. Cache reads that wait together share one check of each input. A later check reads an input's content again only when its file metadata changed or cannot prove the content.

Editing one source file therefore misses only that file's own cache entry and modules whose evidence records it: an unimported module edit transforms one module, editing a shared type transforms its dependents and itself, and editing a recorded external path no module reaches transforms nothing. Because source contents and recorded inputs are not in the static key, a run that records a newly discovered external input does not force a cold start on the next run, and an input that changes between static-key computation and its transform is still rejected by evidence comparison on the next start. `withTtsc` gives each run a private identity, `getCacheKey` records the projects that identity's key walked, and workers record under `node_modules/.cache/ttsc/metro` only the delivered projects it did not walk. Those records do not grow with the files a project reads. Every recorded project whose config exists is kept, and so are 32 whose config is gone. When more are gone, all of them are dropped and the snapshot takes a new epoch, so a project that returns later cannot reach a result stored before. Cross-file type edits are picked up by `metro bundle` and dev-server starts without `--reset-cache`.

`npx ttsc clean` removes the snapshots, and the `node_modules/.cache/ttsc-metro` folder that earlier versions used. The next start then transforms every module once. It cannot reuse an older result, because a new snapshot carries a new random epoch in the static key.

Snapshot compaction is serialized across Metro config processes. If two builds prepare the same project cache at once, one compacts the shared worker documents and the contender uses a private non-reusable key for that run instead of racing the main snapshot rewrite.

Upstream loading and cache-key errors remain nonfatal during key computation. They disable cross-run reuse through a nonce because the upstream contribution is unknown. An upstream without an optional `getCacheKey` callback still contributes no additional key. Loading failures propagate when Metro actually transforms a file.

Root-file membership and effective config sources remain project-wide: Metro evaluates the transformer key once per run, so adding or removing an included file or editing a config source re-transforms every file on the next run. Per-module source and dependency changes only invalidate modules whose evidence records them. What remains outside the mechanism's reach:

- **Within a running dev server**, Metro re-transforms only files its watcher reports changed. Editing a type in file B updates a dependent file A on A's next transform: save A, or restart the dev server (no `--reset-cache` needed).
- **Files a plugin declares `volatile`** depend on non-file inputs that no fingerprint can represent; their results are marked uncacheable and never persisted, so each run transforms those files again. Other files keep their cached results.
- **If snapshot persistence fails**, a recovery document in `node_modules/.cache/ttsc/metro`, beside the `snapshot` directory, makes every later key non-reusable until the pending observations are compacted under a fresh epoch. If preparation cannot persist even that document, its run token forces a nonce across bundle and process boundaries. A worker whose run token authorized a reusable key fails the transform if neither location accepts its observation, even when the old main snapshot is temporarily unreadable.

## Caveats (v1)

- **Cost model.** The transform core type-checks the whole project. The first worker to need a project state compiles it in the session opened by `withTtsc`. Other workers verify that state against their filesystem before adopting the output. Within a worker, compatible projects can share a checked Program while retaining separate configuration, plugin selection and cache entries. The session store survives Metro restarts. It lives in a per-user temporary directory or under `node_modules/.cache/ttsc/temp` when no system temporary directory lies outside every project. Cache keys include the ttsc, TypeScript-Go and adapter versions.
- **Unobservable plugin inputs fail the build.** `@ttsc/metro` does not tell the shared core whether Metro is watching, so a compile whose plugin input observation is unavailable on the host fails the transform with an error naming that, rather than being cached.
- **A lock left by a stopped build in another container can keep the cache cold for a day.** This happens when containers or machines share the project folder, because neither can ask about the processes of the other. To end it, delete `node_modules/.cache/ttsc/metro/snapshot/snapshot-compaction.lock.v3` while no build runs.
- **Type errors fail the build.** The `ttsc` pass type-checks; a project type error surfaces as a Metro build error, matching the other `ttsc` bundler integrations.

## Sponsors

[![Sponsors](https://raw.githubusercontent.com/samchon/sponsor-images/refs/heads/master/public/circle.svg)](https://github.com/sponsors/samchon)

Thanks for your support.

Your [donation](https://github.com/sponsors/samchon) encourages `ttsc` development.

## References

Inspired by [`@elliots/metro-transformer-typical`](https://github.com/elliots/typical/tree/main/packages/metro-transformer).
