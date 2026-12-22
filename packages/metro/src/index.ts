/**
 * `@ttsc/metro`: Metro (React Native / Expo) adapter for ttsc plugins.
 *
 * Metro bundles with Babel, which strips TypeScript types and never runs ttsc
 * plugins, so neither the `ttsc` CLI nor `@ttsc/unplugin` can reach an RN/Expo
 * build. {@link withTtsc} wires a Metro custom transformer that runs the ttsc
 * plugin pass on each TypeScript file before handing the result to the
 * project's existing Expo/React-Native Babel transformer.
 *
 * @example
 *   Expo project
 *   ```js
 *   // metro.config.js
 *   const { getDefaultConfig } = require("expo/metro-config");
 *   const { withTtsc } = require("@ttsc/metro");
 *
 *   module.exports = withTtsc(getDefaultConfig(__dirname));
 *   ```
 *
 * @example
 *   Bare React Native
 *   ```js
 *   // metro.config.js
 *   const { getDefaultConfig } = require("@react-native/metro-config");
 *   const { withTtsc } = require("@ttsc/metro");
 *
 *   module.exports = withTtsc(getDefaultConfig(__dirname));
 *   ```
 */
import { openTtscTransformSession } from "@ttsc/unplugin/api";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFilesystemPathIdentityContext } from "ttsc/path-identity";
import { ConfigJsonText } from "ttsc/tsconfig";

import type { TtscMetroOptions } from "./core/TtscMetroOptions";
import { wrapCacheStores } from "./core/cacheStores";
import { prepareSnapshot } from "./core/fingerprint";
import { ENV_KEY, serializeOptions } from "./core/options";
import { ORIGINAL_WORKER_TRANSFORMER_KEY } from "./core/transformEvidence";
import { locateProjectUpstreamTransformer } from "./core/upstream";

export type {
  ResolvedTtscMetroOptions,
  TtscMetroOptions,
} from "./core/TtscMetroOptions";

/**
 * Minimal structural type for a Metro config object, avoids a hard dependency
 * on Metro's types while letting {@link withTtsc} preserve the caller's exact
 * config type.
 */
interface MetroConfigLike {
  transformer?: {
    babelTransformerPath?: string;
    [key: string]: unknown;
  };
  transformerPath?: string;
  cacheStores?: unknown;
  [key: string]: unknown;
}

/**
 * Wrap a Metro config so ttsc plugins run on every TypeScript file.
 *
 * Sets `transformer.babelTransformerPath` to this package's transformer, routes
 * top-level `transformerPath` through this package's worker wrapper (retaining
 * the original worker module, default `metro-transform-worker` or a custom one
 * such as Expo's, in `transformer` for delegation) and wraps `cacheStores` so
 * each cached result's per-module evidence is validated before reuse
 * (samchon/ttsc#2138). Publishes the resolved options to Metro's worker
 * processes via the {@link ENV_KEY} environment variable (the workers never see
 * this call, so env is the transport, see `core/options.ts`). Compatible with
 * Expo's `getDefaultConfig()` and bare React Native alike.
 *
 * With no `options`, the transformer auto-discovers `tsconfig.json` and runs
 * the plugins configured there: the standard ttsc model. Pass `options` only to
 * override the project path, plugin list, or include/exclude filters.
 *
 * A `babelTransformerPath` the config already carried is chained rather than
 * replaced: it becomes the upstream this transformer delegates to, so wrapping
 * a working config keeps whatever it configured. `react-native-svg-transformer`
 * is installed by exactly that assignment, and replacing it silently sent every
 * `.svg` to the auto-detected Expo default instead, with the build still
 * succeeding (samchon/ttsc#1321). An explicit `upstreamTransformer` option
 * still wins, since that is the caller saying it outright. The returned config
 * keeps whichever of the two was chosen, so wrapping it again still delegates
 * there (samchon/ttsc#2387). The other options belong to one call, and the last
 * call's options are the published ones.
 *
 * The call also has side effects beyond the returned config, all before Metro
 * forks its workers. It prepares the cache-key snapshot under
 * `<projectRoot>/node_modules/.cache/ttsc-metro` (creating it, merging the
 * previous workers' records into it under a lock, and sweeping stale files),
 * and it opens the shared compile session whose path the workers inherit
 * through the environment. A snapshot that cannot be prepared never fails the
 * call: the run takes a private token that makes its cache key non-reusable.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Metro's supported babelTransformerPath, transformerPath and cacheStores
 *   boundaries install this adapter by cloning the config. Node project
 *   resolution preserves an existing upstream unless explicitly overridden, and
 *   realpath/package ownership filters inherited self-selection; explicit
 *   upstream choices remain caller-owned. The worker wrapper records the
 *   original transformer path for delegation and cache-store wrapping validates
 *   per-result evidence before reuse. Only the owned option/session environment
 *   channels are published before workers start; foreign loaders and methods
 *   are not patched.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   The entry point prepares run ownership and worker transport, then clones
 *   the config's transformer field and wires the worker and cache-store
 *   wrappers. Separate helpers own upstream inheritance, worker resolution,
 *   module identity and store wrapping instead of repeating those policies in
 *   workers.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Decision values come from the documented inputs and product protocol
 *   rather than expected test answers. No compensating path is introduced to
 *   make a known example pass.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node paths, createRequire and fileURLToPath resolve native paths and module
 *   URLs. The shared filesystem-identity resolver handles links and actual
 *   directory case capabilities in the recursion guard, instead of folding
 *   all names by OS. Worker options use JSON environment inheritance.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The native JSDoc explains config preservation, worker/cache-store wrapping,
 *   upstream precedence, JSON worker transport and preparation side effects.
 *   Checked against the documentation skill: separate paragraphs state the
 *   contract and why its nonobvious boundary matters; field comments retain
 *   their own useful facts.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   The compaction lock it takes is released in prepareSnapshot's finally block and the session store is owned by its opener; withTtsc retains no handle itself.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   Constant work per call besides the snapshot preparation that prepareSnapshot owns.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   Runs once per Metro config load; the snapshot and compile session it opens are what the workers share.
 */
export function withTtsc<T extends MetroConfigLike>(
  config: T,
  options: TtscMetroOptions = {},
  /** What the forked workers inherit; this process's own when omitted. */
  host: {
    /** Environment that carries the published options. */
    environment: NodeJS.ProcessEnv;

    /** Opens the compile session the workers share. */
    openSession: () => unknown;
  } = {
    environment: process.env,
    openSession: openTtscTransformSession,
  },
): T {
  // Prepare the reference-graph snapshot backing the transformer's cache-key
  // fingerprint (see `core/fingerprint.ts`). This runs in the single Metro
  // config process before its workers exist. The snapshot owner serializes
  // concurrent config processes while compacting the previous worker records.
  const snapshotRunId = prepareSnapshot(
    typeof config.projectRoot === "string" ? config.projectRoot : undefined,
  );
  const chosenTransformer = chosenTransformerPath(config, options);
  host.environment[ENV_KEY] = serializeOptions(
    selectUpstreamTransformer(config, options, chosenTransformer),
    snapshotRunId,
  );
  // The workers Metro forks next inherit the session, so the pool compiles
  // each generation once between them (samchon/ttsc#1390).
  host.openSession();
  const projectRoot =
    typeof config.projectRoot === "string" && config.projectRoot.length !== 0
      ? config.projectRoot
      : process.cwd();
  const alreadyWrapped = isOwnWorkerTransformer(config.transformerPath);
  const originalTransformerPath = alreadyWrapped
    ? existingOriginalWorkerPath(config)
    : resolveWorkerTransformerPath(config, config.transformerPath);
  const existingTransformerPath = config.transformer?.babelTransformerPath;
  const keepExistingTransformer =
    alreadyWrapped &&
    typeof existingTransformerPath === "string" &&
    existingTransformerPath.length !== 0 &&
    isOwnTransformer(existingTransformerPath);
  return {
    ...config,
    transformerPath: alreadyWrapped
      ? config.transformerPath
      : workerModulePath(),
    transformer: {
      ...config.transformer,
      babelTransformerPath: keepExistingTransformer
        ? existingTransformerPath
        : transformerModulePath(),
      [ORIGINAL_WORKER_TRANSFORMER_KEY]: originalTransformerPath,
      ...(chosenTransformer === undefined
        ? {}
        : { [CHOSEN_TRANSFORMER_KEY]: chosenTransformer }),
    },
    cacheStores: wrapCacheStores(
      config.cacheStores,
      projectRoot,
      options.runExternalCode,
      undefined,
      host.environment,
    ),
  } as T;
}

function existingOriginalWorkerPath(config: MetroConfigLike): string {
  const value = config.transformer?.[ORIGINAL_WORKER_TRANSFORMER_KEY];
  return typeof value === "string" && value.length !== 0
    ? value
    : "metro-transform-worker";
}

function resolveWorkerTransformerPath(
  config: MetroConfigLike,
  declared: string | undefined,
): string {
  const specifier =
    typeof declared === "string" && declared.length !== 0
      ? declared
      : "metro-transform-worker";
  if (isAbsolute(specifier)) return specifier;
  try {
    return projectRequire(config).resolve(specifier);
  } catch {
    // Fall through to the project's Metro installation or the bare spelling.
  }
  try {
    const metroManifest = projectRequire(config).resolve("metro/package.json");
    return createRequire(metroManifest).resolve(specifier);
  } catch {
    return specifier;
  }
}

function isOwnWorkerTransformer(declared: string | undefined): boolean {
  if (typeof declared !== "string" || declared.length === 0) return false;
  const own = workerModulePath();
  const candidate = resolve(declared);
  if (candidate === resolve(own) || sameRealPath(candidate, own)) return true;
  if (!/^worker\.(?:js|mjs|cjs)$/i.test(basename(candidate))) return false;
  try {
    const manifest = join(dirname(dirname(candidate)), "package.json");
    return (
      (
        ConfigJsonText.parse(readFileSync(manifest, "utf8")) as {
          name?: unknown;
        }
      ).name === "@ttsc/metro"
    );
  } catch {
    return false;
  }
}

/**
 * Config field that keeps the transformer a wrap was told to delegate to, for a
 * later wrap. The worker reads its upstream from the options instead.
 */
const CHOSEN_TRANSFORMER_KEY = "__ttscMetroChosenTransformerPath";

/**
 * The transformer the caller chose to delegate to, resolved from the project,
 * or `undefined` when nobody named one and detection decides.
 *
 * An explicit option is the caller's module and wins. An empty one makes no
 * choice. The config's own `babelTransformerPath` follows, unless it is this
 * package's transformer, because delegating to that would recurse. A config
 * that names it was wrapped before, and the earlier wrap kept its choice.
 */
function chosenTransformerPath(
  config: MetroConfigLike,
  options: TtscMetroOptions,
): string | undefined {
  if (
    options.upstreamTransformer !== undefined &&
    options.upstreamTransformer.length !== 0
  )
    return resolveFromProject(options.upstreamTransformer, config);
  const declared = config.transformer?.babelTransformerPath;
  if (typeof declared === "string" && declared.length !== 0) {
    // Resolve before judging. Ownership is a property of the module, not of
    // the string, and every spelling has to become one absolute path before
    // either question can be answered honestly.
    const resolved = resolveFromProject(declared, config);
    if (!isOwnTransformer(resolved)) return resolved;
  }
  const kept = config.transformer?.[CHOSEN_TRANSFORMER_KEY];
  return typeof kept === "string" && kept.length !== 0 ? kept : undefined;
}

/**
 * Publish the upstream to delegate to as the `upstreamTransformer` option.
 *
 * The value `withTtsc` overwrites is precisely the transformer that should run
 * after the ttsc pass, so taking it as the default is what makes the wrapper
 * additive in the one field it sets. Everything else in the config was already
 * spread through untouched, which is what made the loss hard to see
 * (samchon/ttsc#1321).
 */
function selectUpstreamTransformer(
  config: MetroConfigLike,
  options: TtscMetroOptions,
  chosen: string | undefined,
): TtscMetroOptions {
  // Automatic detection belongs here too: the candidates are the app's
  // packages, and only this process knows the project to look in. Nothing
  // found leaves the worker's own probe to report it.
  const upstream =
    chosen ??
    locateProjectUpstreamTransformer((specifier) =>
      projectRequire(config).resolve(specifier),
    );
  return upstream === undefined
    ? options
    : { ...options, upstreamTransformer: upstream };
}

/**
 * Resolve a declared `babelTransformerPath` the way Metro would: from the
 * project.
 *
 * Metro resolves this value against the project, while the worker resolves
 * `upstreamTransformer` with a `require` rooted in this package's own
 * `lib/core`. Those are different places, so passing the caller's spelling
 * through unchanged asks the worker to find the module somewhere it was never
 * meant to be. Resolving here, once, in the config process that still knows the
 * project root, removes the ambiguity for every spelling at once:
 *
 * - A relative `./metro-svg.cjs` becomes the file the caller meant, instead of
 *   one looked for inside `@ttsc/metro` and not found;
 * - A bare `react-native-svg-transformer` becomes its real location, which
 *   matters under pnpm, where this package sits in a virtual store and walking
 *   up from it never reaches the project's own `node_modules`;
 * - An absolute path resolves to itself, unchanged;
 * - And `require.resolve("@ttsc/metro/transformer")` — a caller who wired this
 *   package by hand — becomes a path {@link isOwnTransformer} can recognise,
 *   which no comparison against the bare specifier could.
 *
 * A specifier that cannot be resolved is handed on exactly as written. It may
 * still resolve in the worker, and if it does not, `resolveUpstreamTransformer`
 * names it in an error; inventing a path here would only move the failure
 * somewhere less legible.
 */
function resolveFromProject(declared: string, config: MetroConfigLike): string {
  try {
    return projectRequire(config).resolve(declared);
  } catch {
    return declared;
  }
}

/** A `require` rooted in the Metro project, the owner of its transformers. */
function projectRequire(config: MetroConfigLike): NodeJS.Require {
  const base =
    typeof config.projectRoot === "string" && config.projectRoot.length !== 0
      ? config.projectRoot
      : process.cwd();
  return createRequire(join(resolve(base), "package.json"));
}

/**
 * Whether a `babelTransformerPath` already points at a `@ttsc/metro`
 * transformer — this copy or any other.
 *
 * Adopting one would make this transformer its own upstream. That is not merely
 * redundant: the worker options are process-global, so the adopted copy reads
 * the same `TTSC_METRO_OPTIONS`, finds itself named there, and recurses until
 * the stack ends. Comparing directory strings was not enough, because a second
 * installed copy — a differently hoisted `node_modules`, a shared config
 * package that already wrapped — lives in a different directory and passed the
 * check.
 *
 * So the question asked is "is this module a `@ttsc/metro` transformer", not
 * "is this string our path": the real path settles the same-copy case through
 * symlinks and drive-letter spellings, and the owning `package.json` settles
 * every other copy.
 */
function isOwnTransformer(declared: string): boolean {
  const candidate = resolve(declared);
  if (sameRealPath(candidate, transformerModulePath())) {
    return true;
  }
  if (!/^transformer\.(?:js|mjs|cjs)$/i.test(basename(candidate))) {
    return false;
  }
  try {
    const manifest = join(dirname(dirname(candidate)), "package.json");
    return (
      (
        ConfigJsonText.parse(readFileSync(manifest, "utf8")) as {
          name?: unknown;
        }
      ).name === "@ttsc/metro"
    );
  } catch {
    // No readable manifest beside it, so nothing identifies it as ours.
    return false;
  }
}

/**
 * Whether two paths name the same file on disk.
 *
 * The shared resolver observes physical spelling and directory capabilities
 * within this comparison. Symlinks can identify the same installed file while
 * case-sensitive native names remain distinct.
 */
function sameRealPath(left: string, right: string): boolean {
  const identities = createFilesystemPathIdentityContext({
    throwOnRealpathError: false,
  });
  return identities.resolve(left).key === identities.resolve(right).key;
}

/**
 * Absolute path to the built transformer module Metro will `require`.
 *
 * Always the CommonJS build (`transformer.js`) next to this module: Metro
 * resolves `babelTransformerPath` with `require`, and `metro.config.js` is a
 * CommonJS module. Rollup rewrites `import.meta.url` for both the CJS and ESM
 * builds, so this resolves correctly regardless of how the config loaded this
 * entry.
 */
function transformerModulePath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "transformer.js");
}

/**
 * Absolute path to the built worker transformer wrapper Metro will require.
 *
 * The wrapper attaches per-module evidence to each transform response so the
 * cache-store wrapper can validate reuse per result.
 */
function workerModulePath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "worker.js");
}
