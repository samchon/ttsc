import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nativeRealpath } from "ttsc/path-identity";
import { ConfigJsonText } from "ttsc/tsconfig";

import { fallbackToolDirectoryLocation } from "../bridge/fallbackToolDirectoryLocation";
import { hostToolDirectory } from "../bridge/hostToolDirectory";
import { refreshProjectRecordFiles } from "../bridge/refreshProjectRecordFiles";
import type { TtscUnpluginOptions } from "../options/TtscUnpluginOptions";
import { TYPESCRIPT_TURBOPACK_RULE_GLOBS } from "../source/TYPESCRIPT_TURBOPACK_RULE_GLOBS";
import { openTtscTransformSession } from "../transform/session/openTtscTransformSession";
import { captureCompilerArguments } from "../transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../transform/tsconfig/resolveCompilerEnvironment";
import type { TtscTurbopackLoaderOptions } from "../turbopack/TtscTurbopackLoaderOptions";
import { unplugin } from "../unplugin";
import type { NextLikeConfig } from "./NextLikeConfig";
import { TURBOPACK_PROJECT_WIDE_GLOB_COVERAGE } from "./TURBOPACK_PROJECT_WIDE_GLOB_COVERAGE";
import type { TurbopackLikeConfig } from "./TurbopackLikeConfig";
import type { WebpackLikeConfig } from "./WebpackLikeConfig";

/** The standalone loader entry Turbopack accepts through `turbopack.rules`. */
const TURBOPACK_LOADER = "@ttsc/unplugin/turbopack";

/**
 * The globs the loader is wired for.
 *
 * The same exact set the manual wiring in the README uses. A wider glob would
 * be harmless, since `isTransformTarget` declines everything else that reaches
 * the loader, but it would also route files through a worker for nothing.
 */
const TURBOPACK_RULE_GLOBS = TYPESCRIPT_TURBOPACK_RULE_GLOBS;

/**
 * Wrap a Next.js config object so that ttsc runs under whichever bundler
 * Next.js uses.
 *
 * The webpack plugin is injected through the `webpack` hook, and the Turbopack
 * loader is wired through `turbopack.rules`, with the same options reaching
 * both. Covering only webpack meant that a project on Turbopack, which is the
 * default bundler in current Next majors, silently got no transform at all: the
 * build succeeded and every plugin-driven construct in it, a typia
 * `assert<T>()` above all, survived untransformed into a runtime failure
 * (samchon/ttsc#1310).
 *
 * Both halves are additive. An existing `webpack` hook is preserved and called
 * after the plugin is injected, with its returned object forwarded. Own
 * enumerable Turbopack settings/rules are copied and nested caller values
 * remain shared unless a source rule needs augmentation. Optional session
 * storage lets workers adopt an equivalent proven publication; rejection or
 * unavailable storage can require independent compilation.
 *
 * @param nextConfig - The caller's existing Next.js config (spread into the
 *   returned object unchanged, except for `webpack` and `turbopack`).
 * @param options - Ttsc plugin options forwarded to both bundlers.
 * @evidence contracts/common.md#principled-implementation
 *   The wrapper preserves caller settings and webpack-hook results while adding
 *   both supported bundler integrations. Turbopack rule helpers preserve loader
 *   ordering and conditions; only unconditional project-wide ownership suppresses
 *   an additional ttsc rule, with resolved paths checked against package manifests.
 * @evidence contracts/common.md#clear-and-simple-design
 *   The entry owns configuration/session orchestration; separate helpers own rule
 *   shapes, coverage and loader identity instead of duplicating bundler policy.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Exact protocol glob/loader conventions implement host semantics. Resolved-loader
 *   verification uses physical file ownership rather than basename guesses;
 *   configuration hooks are preserved and no foreign runtime method is patched.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs explain additive integration and shared sessions. Helpers
 *   document conditional rules, coverage limits and first-loader ordering, with
 *   prose/tag separation following documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Native joins, realpath and stat validate absolute loader ownership; file URLs
 *   are decoded through Node's URL API. Host-local or accepted user fallback
 *   directories carry records rather than a universal temporary-directory path.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Four exact source globs inspect R caller rules and their L loader entries;
 *   project-wide coverage uses an indexed measured set. A per-invocation map
 *   avoids repeated manifest/realpath checks of the same loader string.
 *   Own setting/option keys and loader arrays are copied; cold ownership reads
 *   retain path/manifest byte costs. Session setup includes native state/legacy
 *   scans and reclamation; record refresh includes parsing/current proof/IO.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Loader ownership verdicts share one configuration snapshot and expire after
 *   this call so later atomic installs or link retargets are observed. The process
 *   session lets forked workers share generation identity with validation on adoption.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   The ownership memo is call-local, but returned rule copies and webpack
 *   closure/options live with the host config. The inherited store deliberately
 *   persists across processes under its pruning owner; this wrapper adds no
 *   count/byte bound or independent close. Plugin/cache owners acquire later
 *   watchers/processes; no guaranteed complete storage reclamation is asserted.
 */
export function next(
  nextConfig: NextLikeConfig = {},
  options?: TtscUnpluginOptions,
): NextLikeConfig {
  return wrapNextConfig(nextConfig, options, {
    cwd: process.cwd,
    fallbackDirectory: fallbackToolDirectoryLocation,
    notice: (text) => void process.stderr.write(text),
    openSession: openTtscTransformSession,
  });
}

/**
 * Wrap a Next.js config on the given system. `next` documents the result and
 * supplies this process's own system, which its signature does not mention.
 *
 * A stale record that cannot be moved leaves Turbopack's cache valid. This runs
 * for `next start` as well, which reads no such cache and may run where nothing
 * can be written, so it does not fail here. The loader's options change
 * instead, and Turbopack runs every module whose rule this wrapper wrote. The
 * webpack plugin proves the records again and stops its own build.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The caller names the three effects outside the project: the workers' session,
 *   the user's fallback records and the text shown to the user.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One function orders warning, session, record proof and config assembly;
 *   rule shapes and coverage stay with their helpers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   The system is an explicit parameter, so no caller has to replace a global or
 *   the process environment.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native prose names the public owner of the behavior and why the parameter is
 *   not part of it.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Native directory owners supply both record locations.
 * @evidence contracts/performance.md#efficient-algorithms
 *   One warning test, one session opening and at most two record refreshes
 *   precede the copy of the caller's settings and rules.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Both refreshes share one compiler-argument identity.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Only the returned config and its webpack closure retain the arguments; the
 *   session's owner keeps its store.
 */
export function wrapNextConfig(
  nextConfig: NextLikeConfig,
  options: TtscUnpluginOptions | undefined,
  system: {
    /** The directory Next was started in. */
    cwd: () => string;
    /** Names where a root's records live when its own directory refuses them. */
    fallbackDirectory: (root: string) => string | undefined;
    /** Receives the warning about an ignored webpack hook. */
    notice: (text: string) => void;
    /** Opens the compile store the pooled workers share. */
    openSession: () => unknown;
  },
): NextLikeConfig {
  warnAboutSuppressedWebpackConfig(nextConfig, system.notice);
  // Turbopack forks its loader workers from this process after the config is
  // read, so they inherit the session and compile each generation once
  // between them (samchon/ttsc#1390).
  system.openSession();
  // Before either compiler validates a module against the cache below
  // `.next`: a project whose state moved while nothing ran is heard through
  // its record, which only a proof here can move.
  const compilerArguments = captureCompilerArguments(
    resolveCompilerEnvironment(options?.runExternalCode),
  ).identity;
  let refusedRecords: string | undefined;
  try {
    refreshProjectRecordFiles(
      hostToolDirectory(system.cwd()),
      undefined,
      undefined,
      compilerArguments,
      false,
      true,
    );
  } catch {
    refusedRecords = crypto.randomUUID();
  }
  // And where webpack's records live when that directory cannot be written
  // (samchon/ttsc#1480); Turbopack's loader proves its own.
  const fallback = system.fallbackDirectory(system.cwd());
  if (fallback !== undefined)
    refreshProjectRecordFiles(
      fallback,
      undefined,
      undefined,
      compilerArguments,
      true,
    );
  return {
    ...nextConfig,
    turbopack: withTtscTurbopackRules(nextConfig.turbopack, {
      ...options,
      ...(refusedRecords === undefined ? {} : { refusedRecords }),
    }),
    webpack(config: WebpackLikeConfig, webpackOptions: unknown) {
      config.plugins = Array.isArray(config.plugins) ? config.plugins : [];
      // Prepend so ttsc runs before any user-added plugins.
      config.plugins.unshift(unplugin.webpack(options));
      if (typeof nextConfig.webpack === "function") {
        return nextConfig.webpack(config, webpackOptions);
      }
      return config;
    },
  };
}

/**
 * Say what Next.js can no longer say once this wrapper defines `turbopack`.
 *
 * Next stops the build when a config carries a `webpack` hook and no
 * `turbopack` block, because the webpack hook is then silently ignored. Read
 * from Next 16.3.2's own `dist/lib/turbopack-warning.js`, it is
 * `log.error(...)` followed by `process.exit(1)` — a refusal, not a warning —
 * and it is gated on `process.env.TURBOPACK === "auto"`, which
 * `dist/lib/bundler.js` sets only when no bundler flag was passed. Next's
 * comment there gives the reason: an explicit `--turbopack` means the user
 * chose it and is assumed to have configured it. So the check fires on a plain
 * `next build` or `next dev`, which is how Next 16 is normally run.
 *
 * `hasTurboConfig` is read from the raw exported config, which is this
 * wrapper's return value, and this wrapper always defines `turbopack`. The
 * check therefore can never fire again for anyone who uses `withTtsc`, and a
 * caller's own webpack customisation would be dropped on a Turbopack build with
 * nothing said. Wiring ttsc for Turbopack is worth exactly one line, not the
 * loss of the refusal Next already gave.
 *
 * Verifying that gate is what this docstring exists for: measured with an
 * explicit `--turbopack`, the check is silent, and a reading that stopped there
 * would conclude Next says nothing and delete a true statement.
 *
 * Only for a caller who wrote a `webpack` hook and no `turbopack` block. A
 * caller who configured Turbopack has already made that decision, and a caller
 * with neither has no webpack-only configuration to lose.
 */
function warnAboutSuppressedWebpackConfig(
  nextConfig: NextLikeConfig,
  notice: (text: string) => void,
): void {
  if (
    typeof nextConfig.webpack !== "function" ||
    nextConfig.turbopack !== undefined
  ) {
    return;
  }
  notice(
    "@ttsc/unplugin: withTtsc now configures Turbopack as well as webpack, so " +
      "Next.js will no longer stop the build to tell you that your own " +
      "`webpack` hook is ignored on a Turbopack build. Port it to `turbopack`, " +
      "or run the bundler you configured with `next build --webpack` / " +
      "`next dev --webpack`.\n",
  );
}

/**
 * Merge the ttsc loader rules into a caller's Turbopack configuration.
 *
 * Additive in every direction: unrelated Turbopack settings and unrelated rules
 * are carried through untouched, and a glob the caller already configured keeps
 * its own loaders with ttsc placed where the chain runs it first. A caller who
 * already wired this loader by hand is left exactly as they are, so following
 * the README's manual instructions and then adopting the wrapper cannot
 * register it twice.
 */
function withTtscTurbopackRules(
  existing: TurbopackLikeConfig | undefined,
  options: TtscTurbopackLoaderOptions,
): TurbopackLikeConfig {
  const rules: Record<string, unknown> = { ...(existing?.rules ?? {}) };
  // Package ownership is stable only for this configuration snapshot. A later
  // call may observe an atomic install or a directory-link retarget at the same
  // lexical loader path, so no verdict can escape this invocation.
  const resolvedLoaderResults = new Map<string, boolean>();
  for (const glob of TURBOPACK_RULE_GLOBS) {
    const rule = rules[glob];
    if (hasUnconditionalTtscLoader(rule, resolvedLoaderResults)) {
      continue;
    }
    // The caller may have written the same file set under a different glob.
    // Adding ours beside theirs makes every matching module run the loader
    // twice, and the second pass receives the first pass's output, so the
    // guard has to cover the spellings a caller plausibly uses rather than
    // only the four this wrapper writes (samchon/ttsc#1314).
    if (coveredByAnotherRule(rules, glob, resolvedLoaderResults)) {
      continue;
    }
    const entry = {
      loader: TURBOPACK_LOADER,
      options: { ...options },
    };
    // Loader shorthand runs right to left, so ttsc is appended there to see
    // the original source. Rule collections run matching items in order, so
    // ttsc becomes an explicit first rule there for the same reason. That is
    // the same position `enforce: "pre"` gives it on the webpack half.
    //
    // Measured rather than inferred from webpack's `loader-runner`: two
    // loaders on one rule, each marking the source, came back marked in the
    // order that only the last-runs-first chain produces (samchon/ttsc#1319).
    rules[glob] = addUnconditionalTtscLoader(rule, entry);
  }
  return { ...(existing ?? {}), rules };
}

/**
 * Whether some other rule already routes this glob's files through the loader.
 *
 * Deciding glob equivalence in general means implementing Turbopack's matcher,
 * which is not worth it here. What is recognised instead is the spellings a
 * caller plausibly writes for "every file with this extension", since only a
 * glob that means every file can make the wrapper's own rules redundant. That
 * is narrower than every glob with those semantics, and narrow on purpose:
 * anything unrecognised is left alone and the wrapper still adds its rules,
 * while skipping on a scoped glob would leave every module outside that scope
 * untransformed, which is samchon/ttsc#1310 again and the quieter of the two
 * failures. {@link matchesExtension} owns the rule and names what it declines.
 */
function coveredByAnotherRule(
  rules: Record<string, unknown>,
  glob: string,
  resolvedLoaderResults: Map<string, boolean>,
): boolean {
  const extension = glob.slice(glob.lastIndexOf(".") + 1);
  return Object.entries(rules).some(([candidate, rule]) => {
    if (candidate === glob) {
      return false;
    }
    if (!hasUnconditionalTtscLoader(rule, resolvedLoaderResults)) {
      return false;
    }
    return matchesExtension(candidate, extension);
  });
}

/**
 * Whether one glob names this extension across the whole project.
 *
 * Unscoped only. A rule carrying a path segment says nothing about the rest of
 * the project, so treating it as covering everything would leave every module
 * outside it with no ttsc rule at all. That is the silent failure
 * samchon/ttsc#1310 is about, and it is strictly worse than the double
 * registration this guard exists to prevent: a module no loader ever sees fails
 * at runtime, while a module transformed twice costs time.
 *
 * How little a scoped rule covers is worth stating from measurement rather than
 * from the obvious guess, because the guess is wrong. Against Next.js 16.3.2,
 * `src/*.ts` and `src/**` + `/*.ts` match **nothing at all** — not even the
 * `src/` subtree they name — while `./src/*.ts`, `**` + `/src/*.ts` and a bare
 * `nested-probe.ts` all match a file at `src/`. Declining every one of them is
 * therefore even safer than "it only covers its subtree" implies
 * (samchon/ttsc#1319).
 *
 * The answer comes from {@link TURBOPACK_PROJECT_WIDE_GLOB_COVERAGE}, an exact
 * set of measured spellings, and that document explains why it is a set rather
 * than a rule.
 */
function matchesExtension(glob: string, extension: string): boolean {
  return PROJECT_WIDE_GLOBS.get(glob)?.includes(extension) === true;
}

/** {@link TURBOPACK_PROJECT_WIDE_GLOB_COVERAGE}, keyed by glob for lookup. */
const PROJECT_WIDE_GLOBS: ReadonlyMap<string, readonly string[]> = new Map(
  TURBOPACK_PROJECT_WIDE_GLOB_COVERAGE,
);

/**
 * Add one unconditional loader without flattening Next's rule collection.
 *
 * An array is either loader shorthand or a collection whose entries may be
 * complete conditional rule objects, so it must remain an array. A collection
 * executes every matching rule in order; its unconditional ttsc rule therefore
 * comes first so it sees the original source before any caller rule. A
 * conditioned object becomes that same two-item collection because putting ttsc
 * inside the condition would leave the rest of the glob uncovered. An
 * unconditioned object can keep its own shape while gaining the loader,
 * including when it had no loaders.
 */
function addUnconditionalTtscLoader(
  rule: unknown,
  entry: { loader: string; options: TtscTurbopackLoaderOptions },
): unknown {
  if (Array.isArray(rule)) {
    return rule.every(isTurbopackLoaderItem)
      ? [...rule, entry]
      : [{ loaders: [entry] }, ...rule];
  }
  if (typeof rule === "object" && rule !== null) {
    if ((rule as { condition?: unknown }).condition !== undefined) {
      return [{ loaders: [entry] }, rule];
    }
    return {
      ...rule,
      loaders: [...selectTurbopackConfigLoaders(rule), entry],
    };
  }
  return { loaders: [entry] };
}

/** Read the direct loader list from one Turbopack rule configuration item. */
function selectTurbopackConfigLoaders(rule: unknown): unknown[] {
  if (typeof rule !== "object" || rule === null || Array.isArray(rule)) {
    return [];
  }
  const loaders = (rule as { loaders?: unknown }).loaders;
  return Array.isArray(loaders) ? loaders : [];
}

/** Whether a rule collection provides this loader without a condition. */
function hasUnconditionalTtscLoader(
  rule: unknown,
  resolvedLoaderResults: Map<string, boolean>,
): boolean {
  if (Array.isArray(rule)) {
    return rule.some((item) => {
      if (isTurbopackLoaderItem(item)) {
        return referencesTtscLoader(item, resolvedLoaderResults);
      }
      return (
        typeof item === "object" &&
        item !== null &&
        (item as { condition?: unknown }).condition === undefined &&
        selectTurbopackConfigLoaders(item).some((loader) =>
          referencesTtscLoader(loader, resolvedLoaderResults),
        )
      );
    });
  }
  return (
    typeof rule === "object" &&
    rule !== null &&
    (rule as { condition?: unknown }).condition === undefined &&
    selectTurbopackConfigLoaders(rule).some((loader) =>
      referencesTtscLoader(loader, resolvedLoaderResults),
    )
  );
}

/** Whether one collection item is a direct Turbopack loader. */
function isTurbopackLoaderItem(item: unknown): boolean {
  return (
    typeof item === "string" ||
    (typeof item === "object" &&
      item !== null &&
      typeof (item as { loader?: unknown }).loader === "string")
  );
}

/** Whether one Turbopack loader entry is already this package's loader. */
function referencesTtscLoader(
  loader: unknown,
  resolvedLoaderResults: Map<string, boolean>,
): boolean {
  const identity =
    typeof loader === "string"
      ? loader
      : typeof loader === "object" && loader !== null
        ? (loader as { loader?: unknown }).loader
        : undefined;
  return (
    typeof identity === "string" &&
    (identity === TURBOPACK_LOADER ||
      isResolvedTtscLoader(identity, resolvedLoaderResults))
  );
}

/** Whether an absolute path is the Turbopack entry of an @ttsc/unplugin copy. */
function isResolvedTtscLoader(
  identity: string,
  resolvedLoaderResults: Map<string, boolean>,
): boolean {
  const cached = resolvedLoaderResults.get(identity);
  if (cached !== undefined) {
    return cached;
  }
  let file: string;
  try {
    file = /^file:/i.test(identity) ? fileURLToPath(identity) : identity;
  } catch {
    resolvedLoaderResults.set(identity, false);
    return false;
  }
  if (!path.isAbsolute(file)) {
    resolvedLoaderResults.set(identity, false);
    return false;
  }
  let resolvedFile: string;
  try {
    resolvedFile = nativeRealpath(file);
    if (!fs.statSync(resolvedFile).isFile()) {
      resolvedLoaderResults.set(identity, false);
      return false;
    }
  } catch {
    resolvedLoaderResults.set(identity, false);
    return false;
  }
  const packageRoot = path.dirname(path.dirname(resolvedFile));
  const relative = path
    .relative(packageRoot, resolvedFile)
    .replaceAll(path.sep, "/");
  if (relative !== "lib/turbopack.js" && relative !== "lib/turbopack.mjs") {
    resolvedLoaderResults.set(identity, false);
    return false;
  }
  let matches = false;
  try {
    const manifest = ConfigJsonText.parse(
      fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"),
    ) as { name?: unknown };
    matches = manifest.name === "@ttsc/unplugin";
  } catch {
    // An unreadable or malformed owner cannot prove this package's identity.
  }
  resolvedLoaderResults.set(identity, matches);
  return matches;
}
