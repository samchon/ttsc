import fs from "node:fs";
import path from "node:path";

import { captureProcessOutput } from "../compiler/internal/captureProcessOutput";
import { SidecarEnvironment } from "../compiler/internal/sharedHost/SidecarEnvironment";
import type { PluginContentIdentities } from "../plugin/internal/source/PluginContentIdentities";
import { PluginLoadAnswers } from "../plugin/internal/source/PluginLoadAnswers";
import { runSynchronously } from "../system/process/runSynchronously";
import type { IJavaScriptRuntimeCapabilities } from "./IJavaScriptRuntimeCapabilities";
import { TrustedNodeOptions } from "./TrustedNodeOptions";
import { TtsxNodeOptions } from "./TtsxNodeOptions";
import { isSpawnSyncFdExhaustion } from "./isSpawnSyncFdExhaustion";
import { realPath } from "./pathIdentity/realPath";
import { runtimeExecutableIdentity } from "./runtimeExecutableIdentity";

/**
 * Probe an interpreter instead of inferring its identity from the host.
 *
 * Successful absolute candidates can be reused only while their actual bytes,
 * lexical link and physical target agree. Untrusted preloaded, relative and
 * wrapper candidates are probed anew because those inputs can select mutable
 * behavior. `NODE_OPTIONS` that load no code enter the key verbatim. Trusted
 * `--require`/`-r` preloads (`TrustedNodeOptions`) enter it by the observed
 * `require.cache` `module.children` graph's content digests, startup options
 * and the child lookup context. The child must report the same graph before the
 * probe can publish an answer. The caller vouches for stability during
 * execution and for inputs outside that graph. Cache-ineligible candidates do
 * not acquire executable proofs used only by cache lookup and publication.
 *
 * With a record store, the executable identity is proven from metadata and a
 * probe answer recorded for that identity is reused by a later process (#1723);
 * a recorded answer must still name an executable this runtime is.
 *
 * @param runtime The interpreter to probe.
 * @param env Caller environment merged over this process's.
 * @param cwd Working directory of the probe.
 * @param identities Optional record store of the caller's plugin cache.
 * @param onProof Receives whether the returned answer qualifies for reuse by
 *   the surrounding runtime resolution.
 * @param additionalProjectRoots Consumer roots excluded from probe scratch.
 * @throws {CommandDeadlineError} The runtime did not answer within 30 seconds,
 *   which says nothing about its features.
 * @evidence contracts/common.md#principled-implementation A child reports its own feature availability and executable; byte-aware before/after identity and same-executable proof authorize reuse only for a stable absolute runtime whose NODE_OPTIONS name no preload or only trusted `--require` preloads keyed by their observed module-graph digests, in process or through an answer recorded under that identity.
 * @evidence contracts/common.md#clear-and-simple-design One probe owner coordinates identity, spawning and parsing; the shared fingerprint helper owns file-content proof and the low-descriptor helper owns the POSIX launch distinction.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Feature availability comes from the actual interpreter rather than its name; descriptor fallback handles a supported kernel constraint, failures produce unsupported capabilities, not fabricated success, and a runtime that did not answer in time is an error rather than one without features.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain measured capabilities, reuse restrictions and freshness, with comments separating platform launch and cache permission from tags.
 * @evidence contracts/portability.md#os-neutral-implementation Shared environment merge and lookup apply native name identity to caller precedence and NODE_OPTIONS preload authority, including Windows aliases; Node spawn receives an executable and argv without shell syntax, and only POSIX descriptor exhaustion uses the isolated broker.
 * @evidence contracts/performance.md#efficient-algorithms Environment merge/name handling first decides cache eligibility. Eligible hits prove the executable from a record (three stats and one small read) or read B executable bytes; eligible misses acquire before/after identities around the actual probe. Ineligible calls retain the fresh child without reading executable bytes solely for the forbidden cache. Probe spawning/parsing, a possible descriptor-exhaustion retry and capture-file reads add text/environment/native lookup costs and transient output storage; this adapter sets no explicit byte quota.
 * @evidence contracts/performance.md#reuse-equivalent-work Stable absolute candidates that report their own executable share measured capability results, including false feature flags, within the process and across processes through the record store keyed by the full identity; changed executable bytes, link/target identity, preload options or wrapper identity require another probe, while failed probes without executable identity are not reused.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The synchronous probe owns child completion and fallback captures; finally attempts capture close/removal, whose helper suppresses cleanup failures, so native/file release is unconfirmed on failure. Capability entries retain absolute spellings and path/identity text with no eviction quota; failed identity validation can remove an entry. Returned capability copies transfer to callers.
 */
export function javascriptRuntimeCapabilities(
  runtime: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  identities?: PluginContentIdentities.Store,
  onProof?: (proved: boolean) => void,
  additionalProjectRoots?: readonly string[],
): IJavaScriptRuntimeCapabilities {
  // Inside a ttsx run this is the user's NODE_OPTIONS, not ttsx's preloads,
  // which would refuse the cache and run in the probe (#1740).
  const effectiveEnv = TtsxNodeOptions.forHelpers(
    SidecarEnvironment.merge(process.env, env),
  );
  const cacheKey = runtimeCapabilityCacheKey(
    runtime,
    effectiveEnv,
    cwd,
    identities,
  );
  const beforeIdentity =
    cacheKey === undefined
      ? undefined
      : runtimeExecutableIdentity(runtime, identities);
  if (cacheKey !== undefined && beforeIdentity !== undefined) {
    const cached = runtimeCapabilityCache.get(cacheKey);
    if (cached?.identity === beforeIdentity) {
      onProof?.(true);
      return { ...cached.capabilities };
    }
    runtimeCapabilityCache.delete(cacheKey);
    // WARNING (#1723): a launch is a new process, so the memo above is empty
    // on every CLI run. The same proven executable answers the same probe; the
    // record store carries that answer across processes.
    const recorded = recordedCapabilities(
      PluginLoadAnswers.read(identities, RUNTIME_CAPABILITIES, [
        cacheKey,
        beforeIdentity,
      ]),
      runtime,
    );
    if (recorded !== undefined) {
      rememberCapability(cacheKey, {
        capabilities: { ...recorded },
        identity: beforeIdentity,
      });
      onProof?.(true);
      return recorded;
    }
  }
  const observePreloads = cacheKey?.includes("\0") === true;
  const preloadProbe = observePreloads
    ? `try {
        answer.preloadGraph = Object.keys(require.cache).sort();
      } catch {}`
    : "";
  const args = [
    "-e",
    `const Module = require("node:module"); const answer = { bun: typeof globalThis.Bun === "object", executable: process.execPath, registerHooks: typeof Module.registerHooks === "function" }; ${preloadProbe} process.stdout.write(JSON.stringify(answer));`,
  ];
  const result = askRuntime(runtime, args, {
    additionalProjectRoots,
    cwd,
    env: effectiveEnv,
  });
  let capabilities: IJavaScriptRuntimeCapabilities = {
    bun: false,
    registerHooks: false,
  };
  let observedPreloadGraph: readonly unknown[] | undefined;
  if (result.status === 0) {
    try {
      const parsed = JSON.parse(
        result.stdout,
      ) as Partial<IJavaScriptRuntimeCapabilities> & { preloadGraph?: unknown };
      if (Array.isArray(parsed.preloadGraph))
        // Named as `TrustedPreloadGraph` names the modules it is compared with.
        observedPreloadGraph = [
          ...new Set(
            parsed.preloadGraph.map((file: unknown) =>
              typeof file === "string" ? realPath(file) : file,
            ),
          ),
        ].sort();
      capabilities = {
        bun: parsed.bun === true,
        ...(typeof parsed.executable === "string" &&
        path.isAbsolute(parsed.executable)
          ? { executable: path.resolve(parsed.executable) }
          : {}),
        registerHooks: parsed.registerHooks === true,
      };
    } catch {
      // An incompatible executable is not a Node runtime candidate.
    }
  }
  // Cache successful absolute candidates only when the child reports that same
  // executable and both its lexical link and physical target retain the same
  // filesystem and actual content identity. Relative/bare commands and wrappers can resolve
  // differently by cwd/PATH/environment, failed probes without an executable
  // identity can become valid later, and NODE_OPTIONS can load mutable user
  // code, so none of those states are memoized. A successful probe can report
  // false for either feature and still be reused under the executable proof.
  // This removes a process spawn from the common path without
  // authorizing a replaced or redirected runtime in a long-lived host.
  const afterCacheKey =
    cacheKey === undefined ||
    (observePreloads && observedPreloadGraph === undefined)
      ? undefined
      : runtimeCapabilityCacheKey(
          runtime,
          effectiveEnv,
          cwd,
          identities,
          observedPreloadGraph,
        );
  const afterIdentity =
    cacheKey === undefined
      ? undefined
      : runtimeExecutableIdentity(runtime, identities);
  const proved =
    cacheKey !== undefined &&
    afterCacheKey === cacheKey &&
    capabilities.executable !== undefined &&
    beforeIdentity !== undefined &&
    beforeIdentity === afterIdentity &&
    sameRuntimeExecutable(runtime, capabilities.executable);
  if (proved) {
    rememberCapability(cacheKey, {
      capabilities: { ...capabilities },
      identity: afterIdentity,
    });
    PluginLoadAnswers.write(
      identities,
      RUNTIME_CAPABILITIES,
      [cacheKey, afterIdentity],
      capabilities,
    );
  }
  onProof?.(proved);
  return capabilities;
}

/**
 * Run the probe and read what it printed. A POSIX system that refuses the pipes
 * for want of a low descriptor is asked once more, with files that another
 * process opens.
 */
function askRuntime(
  runtime: string,
  args: readonly string[],
  place: {
    additionalProjectRoots: readonly string[] | undefined;
    cwd: string;
    env: NodeJS.ProcessEnv;
  },
): { status: number | null; stdout: string } {
  const options = {
    ...place,
    deadlineMs: 30_000,
    origin: "runtime-capability-probe",
    windowsHide: true,
  };
  const piped = runSynchronously(runtime, args, {
    ...options,
    encoding: "utf8",
    output: "pipes",
  });
  if (process.platform === "win32" || !isSpawnSyncFdExhaustion(piped.error))
    return piped;
  const capture = captureProcessOutput(
    process.env,
    undefined,
    place.cwd,
    place.additionalProjectRoots,
  );
  try {
    const { status } = runSynchronously(runtime, args, {
      ...options,
      output: capture,
      refused: true,
    });
    return { status, stdout: capture.read("stdout", "utf8") as string };
  } finally {
    capture.dispose();
  }
}

/** Answer family of measured runtime capabilities (`PluginLoadAnswers`). */
const RUNTIME_CAPABILITIES = "javascript-runtime-capabilities";

/**
 * A recorded probe answer in the shape the probe produces, still naming an
 * executable this runtime is, or `undefined`.
 */
function recordedCapabilities(
  value: unknown,
  runtime: string,
): IJavaScriptRuntimeCapabilities | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const recorded = value as Partial<IJavaScriptRuntimeCapabilities>;
  if (
    typeof recorded.bun !== "boolean" ||
    typeof recorded.registerHooks !== "boolean" ||
    typeof recorded.executable !== "string" ||
    !path.isAbsolute(recorded.executable) ||
    !sameRuntimeExecutable(runtime, recorded.executable)
  )
    return undefined;
  return {
    bun: recorded.bun,
    executable: recorded.executable,
    registerHooks: recorded.registerHooks,
  };
}

type RuntimeCapabilityCacheEntry = {
  capabilities: IJavaScriptRuntimeCapabilities;
  identity: string;
};

const runtimeCapabilityCache = new Map<string, RuntimeCapabilityCacheEntry>();
const MAX_RUNTIME_CAPABILITY_CACHE = 64;

function rememberCapability(
  key: string,
  entry: RuntimeCapabilityCacheEntry,
): void {
  if (
    !runtimeCapabilityCache.has(key) &&
    runtimeCapabilityCache.size >= MAX_RUNTIME_CAPABILITY_CACHE
  ) {
    const oldest = runtimeCapabilityCache.keys().next().value;
    if (oldest !== undefined) runtimeCapabilityCache.delete(oldest);
  }
  runtimeCapabilityCache.set(key, entry);
}

/** True when a probe ran the candidate itself rather than a mutable wrapper. */
function sameRuntimeExecutable(candidate: string, executable: string): boolean {
  try {
    const candidateStats = fs.statSync(candidate, { bigint: true });
    const executableStats = fs.statSync(executable, { bigint: true });
    return (
      (candidateStats.ino !== 0n &&
        candidateStats.dev === executableStats.dev &&
        candidateStats.ino === executableStats.ino) ||
      fs.realpathSync.native(candidate) === fs.realpathSync.native(executable)
    );
  } catch {
    return false;
  }
}

/**
 * Stable cache key for an absolute runtime whose `NODE_OPTIONS` pass
 * `TrustedNodeOptions`. Non-empty options follow a NUL, and the probe then
 * reports the startup modules it found.
 */
function runtimeCapabilityCacheKey(
  runtime: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  identities: PluginContentIdentities.Store | undefined,
  expectedPreloadGraph?: readonly unknown[],
): string | undefined {
  if (!path.isAbsolute(runtime)) return undefined;
  const preloadKey = TrustedNodeOptions.key({
    cwd,
    env,
    runtime,
    identities,
    expectedPreloadGraph,
  });
  if (preloadKey === null) return undefined;
  const resolved = path.resolve(runtime);
  return preloadKey === "" ? resolved : `${resolved}\0${preloadKey}`;
}
