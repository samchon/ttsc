import path from "node:path";

import type { ResolvedTtscUnpluginOptions } from "../options/ResolvedTtscUnpluginOptions";
import { TtscPrecompilation } from "./TtscPrecompilation";
import type { TtscTransformResult } from "./TtscTransformResult";
import { createAliasPaths } from "./alias/createAliasPaths";
import { TERMINAL_TRANSFORM_GENERATIONS } from "./cache/TERMINAL_TRANSFORM_GENERATIONS";
import { TRANSFORM_CACHE_CASE_POLICIES } from "./cache/TRANSFORM_CACHE_CASE_POLICIES";
import { TRANSFORM_CACHE_DEPENDENCY_WITNESSES } from "./cache/TRANSFORM_CACHE_DEPENDENCY_WITNESSES";
import { TRANSFORM_CACHE_MEMBERSHIP_POLICIES } from "./cache/TRANSFORM_CACHE_MEMBERSHIP_POLICIES";
import { TRANSFORM_RESULT_FILESYSTEM } from "./cache/TRANSFORM_RESULT_FILESYSTEM";
import { TransformOutputSpill } from "./cache/TransformOutputSpill";
import type { TtscCachedProjectTransform } from "./cache/TtscCachedProjectTransform";
import type { TtscTransformCache } from "./cache/TtscTransformCache";
import { TtscTransformPredecessors } from "./cache/TtscTransformPredecessors";
import { awaitOrEvict } from "./cache/awaitOrEvict";
import { createTransformCacheKey } from "./cache/createTransformCacheKey";
import { disposeCachedTransform } from "./cache/disposeCachedTransform";
import { evictGeneration } from "./cache/evictGeneration";
import { replaysTerminalGeneration } from "./cache/replaysTerminalGeneration";
import { selectCachedGenerationAction } from "./cache/selectCachedGenerationAction";
import { transformCacheEpoch } from "./cache/transformCacheEpoch";
import { transformCacheTrustsNotifications } from "./cache/transformCacheTrustsNotifications";
import { transformFilesystem } from "./cache/transformFilesystem";
import { withdrawGenerationNotifications } from "./cache/withdrawGenerationNotifications";
import { deliverCachedTransform } from "./deliverCachedTransform";
import { TtscPassVerdictError } from "./errors/TtscPassVerdictError";
import { TtscSharedPayloadError } from "./errors/TtscSharedPayloadError";
import { TtscUnstableGenerationError } from "./errors/TtscUnstableGenerationError";
import { transformProject } from "./generation/transformProject";
import { preparePluginBuildEnvironments } from "./inputs/preparePluginBuildEnvironments";
import { TRANSFORM_CACHE_SESSIONS } from "./session/TRANSFORM_CACHE_SESSIONS";
import { settleProjectMutationEvents } from "./tracker/settleProjectMutationEvents";
import { TtscProjectRouting } from "./tsconfig/TtscProjectRouting";
import { resolveCompilerEnvironment } from "./tsconfig/resolveCompilerEnvironment";
import { resolveProjectSelection } from "./tsconfig/resolveProjectSelection";
import { isDeclarationFile } from "./utils/isDeclarationFile";
import { isHostWrapperQuery } from "./utils/isHostWrapperQuery";
import { pluginsAreDisabled } from "./utils/pluginsAreDisabled";
import { stripQuery } from "./utils/stripQuery";
import { TtscGenerationProof } from "./validation/TtscGenerationProof";
import { generationEnvironmentMatches } from "./validation/generationEnvironmentMatches";
import type { TtscTransformHooks } from "./watch/TtscTransformHooks";
import type { TtscWatchSelection } from "./watch/TtscWatchSelection";
import { WATCH_PROJECT_GENERATION } from "./watch/WATCH_PROJECT_GENERATION";
import { notifyRejectedGenerationInputs } from "./watch/notifyRejectedGenerationInputs";
import { prepareProjectRecordDirectories } from "./watch/prepareProjectRecordDirectories";
import { recordedDependencyWitnesses } from "./watch/recordedDependencyWitnesses";

/** Exact captures still available to join before they settle. */
const PENDING_CAPTURES = new WeakSet<Promise<TtscCachedProjectTransform>>();

/**
 * Apply the ttsc plugin transform to a single source file.
 *
 * The function is intentionally project-scoped: it compiles the entire tsconfig
 * project in one shot and extracts the result for `id`. Subsequent calls for
 * sibling files reuse the admitted generation while its source, dependencies
 * and project membership remain current. Qualified native observations or
 * content comparisons establish that permission; a matching cache key alone
 * does not.
 *
 * Output admitted only for its fresh delivery also requires an explicitly
 * nonwatching host and a supported host-cache withdrawal callback. Unknown or
 * watching lifecycles cannot observe the missing input closure safely.
 *
 * Returns `undefined` when no transform is needed (declaration files, virtual
 * modules, disabled plugins, or source unchanged after transform). Resetting
 * the cache during capture ends pending deliveries with AbortError. A later
 * request can use the same cache in a new session.
 *
 * Its place in the adapter's invalidation model, and the units beside it, are
 * mapped in the maintainer page
 * `website/src/content/docs/development/reference/unplugin-invalidation.mdx`.
 *
 * @param id - Bundler module id (may carry a query string or virtual prefix),
 *   or, with `hooks.exactPath`, a bare filesystem path that keeps every `?` and
 *   `#` as part of its name.
 * @param source - Current file content supplied by the bundler.
 * @param options - Resolved plugin options.
 * @param aliases - Raw Vite alias configuration (object or array).
 * @param cache - Optional project cache. Callers with a real `buildStart`
 *   boundary declare it through `beginTtscTransformBuild`; other hosts retain
 *   persistent validation.
 * @param hooks - Optional adapter callbacks; see {@link TtscTransformHooks}.
 *   Dependency notifications fire on cache hits too; watch registrations are
 *   per build, not per compilation.
 * @evidence contracts/common.md#principled-implementation Project selection and generation-qualified admission preserve compiler disk authority; preparation shares selection, keys, capture and input proofs with delivery, while host effects and first-delivery permission remain exclusive to actual delivery. An unregistered caller can join an exact pending capture without granting reuse of settled workspace-restricted output. Fresh-only success requires an explicit nonwatching lifecycle, coherent project declaration and supported host-cache withdrawal.
 * @evidence contracts/common.md#clear-and-simple-design One coordinator mode shares project selection, admission, compilation and output selection between preparation and delivery; dedicated owners retain proof and lifetime internals, and delivery alone performs host notification.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Wrapper modules cannot poison source baselines. Preparation skips handoff rather than postcompile proof, and superseded preparation stops without reviving withdrawn generations. Incomplete local results share only explicitly nonwatching first deliveries in their exact pass; unknown/watching lifecycles or unsupported withdrawal reject and evict without invented persistent records or dependency closure.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs and argument tags explain project scope, no-transform outcomes, cache epochs and per-build notifications; coordinator prose identifies delivery-only effects and postpreparation admission, with maintained invalidation reference context.
 * @evidence contracts/performance.md#efficient-algorithms A pass pays each ancestor, config and storage reading once; every delivery still pays alias/option/path-text work for its key. Each iteration may prepare toolchains, settle notifications and replay source/project/external/universal proofs; reuse avoids compilation rather than those checks or output/map/notification/record work. Misses pay native compilation and input populations. Proven first deliveries skip redundant environment preparation and share synchronous proof queries; repeated delivery establishes fresh authority. Startup schedules explicit entries concurrently and skips delivery output/map/registration work. Supersession can repeat the outer loop without a retry or time bound.
 * @evidence contracts/performance.md#reuse-equivalent-work Config/options/plugins/aliases key the ordinary project Promise shared by preparation, simultaneous loads and sibling entries; completed generations, pass-qualified terminal verdicts and in-flight work remain reusable only under current source and dependency proof. A compiler-failure verdict from an earlier pass returns its generation to that admission proof instead of forcing a recompile.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Optional cache state retains generation promises and per-key dependency/case facts without a key cap. Large complete output is spilled when private storage is available. Native tasks belong to compiler/capture owners. Fresh-only delivery releases capture resources while retaining an admitted local pass result. Superseded preparation preserves the new owner. Eviction attempts independent disposal of tracked resources, including any spilled output.
 * @evidence contracts/portability.md#os-neutral-implementation Preparation and delivery use the same native project selection, path identity and cache-owned filesystem boundaries, with exact startup entry paths. Generation proof supplies case and watcher policy rather than OS-name assumptions.
 */
export function transformTtsc(
  id: string,
  source: string,
  options: ResolvedTtscUnpluginOptions,
  aliases?: unknown,
  cache?: TtscTransformCache,
  hooks?: TtscTransformHooks,
): Promise<TtscTransformResult | undefined> {
  return runTransformTtsc(id, source, options, aliases, cache, hooks, false);
}

/**
 * Coordinate capture and actual delivery through the same project cache.
 * Preparation stops before handoff: it cannot mark a module served, publish a
 * host record, acknowledge volatility or emit module diagnostics. A prepared
 * generation must still pass ordinary admission when the host requests it.
 */
async function runTransformTtsc(
  id: string,
  source: string,
  options: ResolvedTtscUnpluginOptions,
  aliases: unknown,
  cache: TtscTransformCache | undefined,
  hooks: TtscTransformHooks | undefined,
  preparing: boolean,
): Promise<TtscTransformResult | undefined> {
  const filesystem = transformFilesystem(cache);
  const exact = hooks?.exactPath === true;
  const clean = exact ? id : stripQuery(id);
  if (clean.includes("\0")) {
    return undefined;
  }
  // A wrapper the host generates around the file, such as `?raw`, is not the
  // file's program: substituting the compiled program would change what the
  // import yields, and its text would poison the generation's baseline
  // (samchon/ttsc#1394).
  if (!exact && isHostWrapperQuery(id)) {
    return undefined;
  }
  const file = path.resolve(clean);
  if (isDeclarationFile(file)) {
    return undefined;
  }
  if (pluginsAreDisabled(options.plugins)) {
    return undefined;
  }

  const sessionEnd = cache && TtscTransformPredecessors.sessionEnd(cache);
  // A pass reads what routes its modules once (samchon/ttsc#2428).
  const routing = TtscProjectRouting.open(cache, filesystem, file, !preparing);
  // Acquire host-owned storage before any generation observes directory inputs.
  // Writing the delivered record must not create a new member of that proof.
  prepareProjectRecordDirectories(hooks?.project, routing.prepared);

  const selection =
    hooks?.projectSelection === undefined
      ? resolveProjectSelection(file, options.project, filesystem, routing)
      : { tsconfig: path.resolve(hooks.projectSelection), consulted: [] };
  const tsconfig = selection.tsconfig;
  const selectedProjectRoot = path.resolve(
    options.projectRoot ?? path.dirname(tsconfig),
  );
  // Reported config reads and failed discovery candidates are watch inputs:
  // editing a solution's
  // `references`, or the `include` of a project searched before the selected
  // one, can move the file (samchon/ttsc#1397). Each notification hands them
  // beside its own inputs, under the same spelling, so a config both name is
  // registered once. Their state is taken here, in the turn that routed by it:
  // read after the compile, it would hide an edit made meanwhile.
  const watchSelection: TtscWatchSelection = {
    consulted: selection.consulted,
    filesystem,
    ...(hooks?.project === undefined &&
    hooks?.addWatchFile === undefined &&
    hooks?.addWatchFiles === undefined
      ? {}
      : {
          inputs: routing.observe([
            ...new Set([...selection.consulted, tsconfig]),
          ]),
        }),
    tsconfig,
  };
  const aliasPaths = createAliasPaths(aliases, hooks?.notice);
  if (!preparing && cache !== undefined) {
    sessionEnd?.throwIfAborted();
    TtscPrecompilation.start(cache, options, aliasPaths, (entry, text) => {
      sessionEnd?.throwIfAborted();
      return runTransformTtsc(
        entry,
        text,
        options,
        aliases,
        cache,
        { ...hooks, exactPath: true, projectSelection: undefined },
        true,
      );
    });
  }
  const compilerEnvironment = resolveCompilerEnvironment(
    options.runExternalCode,
  );
  const key = createTransformCacheKey({
    aliasPaths,
    compilerEnvironment,
    compilerOptions: options.compilerOptions,
    filesystem,
    identities: routing.identities,
    plugins: options.plugins,
    projectRoot: selectedProjectRoot,
    tsconfig,
  });

  for (;;) {
    // A withdrawn generation can be replaced within its session. A delivery
    // of an ended session must never start its successor's work (#3462).
    sessionEnd?.throwIfAborted();
    // Read once per iteration, before the cache is consulted, so a delivery
    // belongs to the pass that was current when it started examining the
    // generation. A pass opened while this one awaits an in-flight compile is
    // picked up by the next iteration, which is the one that runs when the
    // entry it awaited turns out to have been superseded.
    const epoch = transformCacheEpoch(cache);
    let transformed = cache?.get(key);
    if (transformed !== undefined) {
      const terminal = TERMINAL_TRANSFORM_GENERATIONS.get(transformed);
      if (terminal !== undefined) {
        if (terminal instanceof TtscUnstableGenerationError) {
          await preparePluginBuildEnvironments(
            terminal.validation.cached.result,
            filesystem,
            undefined,
            terminal.validation.cached.projectRoot,
          );
          if (cache?.get(key) !== transformed) {
            if (preparing) return undefined;
            continue;
          }
        }
        // A terminal verdict is an answer about one observed environment, not an
        // invitation for every later module to repeat the whole compile.
        if (
          replaysTerminalGeneration(terminal, epoch, {
            compilerEnvironment,
            currentFile: file,
            currentSource: source,
            filesystem,
          })
        ) {
          if (!preparing)
            notifyRejectedGenerationInputs(
              hooks,
              terminal,
              file,
              watchSelection,
            );
          throw terminal;
        }
        if (
          terminal instanceof TtscPassVerdictError &&
          terminal.resultType === "failure" &&
          terminal.epoch !== epoch
        ) {
          // A new pass can still prove the failed generation below. Within
          // its own pass the verdict failed an environment check already.
          TERMINAL_TRANSFORM_GENERATIONS.delete(transformed);
        } else {
          evictGeneration(cache, key, transformed);
          if (cache?.get(key) !== undefined) {
            continue;
          }
          transformed = undefined;
        }
      }
    }
    if (transformed !== undefined) {
      const joinedCapture = PENDING_CAPTURES.has(transformed);
      const cached = await awaitOrEvict(cache, key, transformed).catch(
        (rejection: unknown) => {
          sessionEnd?.throwIfAborted();
          // A joined rejection bypassed terminal replay while still pending.
          // Its producer may have compiled under different plugin inputs.
          if (rejection instanceof TtscUnstableGenerationError) {
            const { result, compilerArguments } = rejection.validation.cached;
            if (
              result.type !== "exception" &&
              !generationEnvironmentMatches(
                result,
                compilerArguments?.wholeEnvironment,
                compilerEnvironment,
              )
            )
              return undefined;
          }
          if (!preparing)
            notifyRejectedGenerationInputs(
              hooks,
              rejection,
              file,
              watchSelection,
            );
          throw rejection;
        },
      );
      if (cached === undefined) {
        if (preparing && cache?.get(key) !== transformed) return undefined;
        evictGeneration(cache, key, transformed);
        continue;
      }
      TRANSFORM_RESULT_FILESYSTEM.set(cached.result, filesystem);
      // While this caller awaited the old Promise, another caller may have
      // invalidated it and installed a newer authoritative generation.
      if (cache?.get(key) !== transformed) {
        if (preparing) return undefined;
        continue;
      }
      // A generation captured while native notifications were trusted keeps
      // their watchers. Once the host or the environment declares polling,
      // their silence proves nothing, so the generation gives them up and is
      // proven from its recorded state from here on (samchon/ttsc#1542).
      if (!transformCacheTrustsNotifications(cache)) {
        withdrawGenerationNotifications(cached);
      }
      const frontier =
        epoch === undefined
          ? await settleProjectMutationEvents(cached)
          : undefined;
      if (epoch === undefined && cache?.get(key) !== transformed) {
        if (preparing) return undefined;
        continue;
      }
      const grouped =
        hooks?.[WATCH_PROJECT_GENERATION] !== undefined ||
        hooks?.watchGeneration !== undefined;
      let proof =
        grouped && epoch === undefined
          ? TtscGenerationProof.currentWatch(cached, file)
          : undefined;
      if (proof === undefined) {
        await TtscGenerationProof.prepare(cached, file, epoch);
        if (cache?.get(key) !== transformed) {
          if (preparing) return undefined;
          continue;
        }
        proof = TtscGenerationProof.create(cached, file, epoch, grouped);
      }
      if (frontier !== undefined) proof = { ...proof, frontier };
      // No await between this observation and synchronous admission.
      const action = selectCachedGenerationAction({
        proof,
        cache,
        cached,
        epoch,
        joinedCapture,
        file,
        generation: transformed,
        key,
        source,
        environment: compilerEnvironment,
        reportDivergence: !preparing,
        notice: hooks?.notice,
      });
      if (action === "retry") {
        continue;
      }
      if (action === "serve") {
        if (preparing) return undefined;
        try {
          return deliverCachedTransform({
            cache,
            cached,
            generation: transformed,
            key,
            epoch,
            file,
            source,
            hooks,
            selection: watchSelection,
          });
        } catch (error) {
          // The evicted publication is refused from here on, so the next
          // iteration obtains another generation (samchon/ttsc#2313).
          if (error instanceof TtscSharedPayloadError) continue;
          throw error;
        }
      }
      transformed = undefined;
    }

    if (transformed === undefined) {
      // A pass boundary does not end a watch. Only a host declaring one build
      // does without a lease from its first compile on (samchon/ttsc#2168).
      const hold =
        cache !== undefined &&
        (epoch === undefined || hooks?.watching !== false);
      sessionEnd?.throwIfAborted();
      const lease = hold
        ? TtscTransformPredecessors.owner(cache, key)
        : undefined;
      // A pooled worker compiles through its session (samchon/ttsc#1390), and a
      // watching session of one process keeps its compiles for the next one
      // (samchon/ttsc#2666).
      const pooled =
        cache === undefined ? undefined : TRANSFORM_CACHE_SESSIONS.get(cache);
      transformed = transformProject({
        aliasPaths,
        compilerOptions: options.compilerOptions,
        compilerEnvironment,
        runExternalCode: options.runExternalCode,
        compilerMembership:
          cache === undefined
            ? undefined
            : TRANSFORM_CACHE_MEMBERSHIP_POLICIES.get(cache)?.get(key),
        projectRoot: selectedProjectRoot,
        currentFile: file,
        currentSource: source,
        reportDivergence: !preparing,
        notice: hooks?.notice,
        // Stamp the pass this compile was started for, not the one it happens
        // to finish in: a boundary crossed mid-compile leaves the generation
        // belonging to the earlier pass, so the next pass re-proves it.
        deliveryEpoch: epoch,
        filesystem,
        plugins: options.plugins,
        // One bounded recursive project observer witnesses content restored
        // during the compile itself. Build-scoped adapters close it with the
        // attempt; persistent adapters can retain qualified notification proof
        // to avoid repeated walks, without eliminating other delivery checks.
        retainProjectMembership: cache !== undefined && epoch === undefined,
        // Under declared polling, silence from a native watcher proves nothing.
        retainNotifications: transformCacheTrustsNotifications(cache),
        session: pooled ?? (cache === undefined ? undefined : hooks?.store),
        sessionEnd,
        publishInBackground: pooled === undefined,
        trackProjectMembership: cache !== undefined,
        tsconfig,
        useCaseSensitiveFileNames:
          cache === undefined
            ? undefined
            : TRANSFORM_CACHE_CASE_POLICIES.get(cache)?.get(key),
        // The resident host answers the project's next compile with what
        // differs from its last accepted one (samchon/ttsc#2162).
        predecessor: TtscTransformPredecessors.get(cache, key),
        lease,
        // A cache without a list of its own takes the names the project's
        // record carries from an earlier process (samchon/ttsc#1743).
        witnessedDependencies:
          cache === undefined
            ? undefined
            : (TRANSFORM_CACHE_DEPENDENCY_WITNESSES.get(cache)?.get(key) ??
              recordedDependencyWitnesses(hooks?.project, tsconfig)),
      });
      if (cache !== undefined) {
        // A supplied filesystem can reset the session synchronously during
        // setup, before withdrawal can see this promise in the cache.
        if (sessionEnd?.aborted) {
          void transformed.then(disposeCachedTransform, () => undefined);
          sessionEnd.throwIfAborted();
        }
        const pending: Promise<TtscCachedProjectTransform> = transformed.then(
          async (cached) => {
            if (sessionEnd?.aborted) return cached;
            await TransformOutputSpill.retain(
              cached,
              () => cache.get(key) === pending,
            );
            return cached;
          },
        );
        transformed = pending;
        PENDING_CAPTURES.add(pending);
        const settled = (): void => {
          PENDING_CAPTURES.delete(pending);
        };
        void pending.then(settled, settled);
        cache.set(key, pending);
      }
    }
    const generation = transformed;
    const cached = await awaitOrEvict(cache, key, generation).catch(
      (rejection: unknown) => {
        sessionEnd?.throwIfAborted();
        if (!preparing)
          notifyRejectedGenerationInputs(
            hooks,
            rejection,
            file,
            watchSelection,
          );
        throw rejection;
      },
    );
    if (cache !== undefined && cache.get(key) !== generation) {
      if (preparing) return undefined;
      continue;
    }
    if (cache !== undefined) {
      let witnesses = TRANSFORM_CACHE_DEPENDENCY_WITNESSES.get(cache);
      if (witnesses === undefined) {
        witnesses = new Map();
        TRANSFORM_CACHE_DEPENDENCY_WITNESSES.set(cache, witnesses);
      }
      witnesses.set(key, cached.externalDependencyInputs ?? []);
      TtscTransformPredecessors.record(cache, key, cached);
      const membership = cached.compilerMembership;
      if (membership !== undefined) {
        let policies = TRANSFORM_CACHE_MEMBERSHIP_POLICIES.get(cache);
        if (policies === undefined) {
          policies = new Map();
          TRANSFORM_CACHE_MEMBERSHIP_POLICIES.set(cache, policies);
        }
        policies.set(key, membership);
      }
      const reported = cached.membershipPolicy.useCaseSensitiveFileNames;
      if (reported !== undefined) {
        let policies = TRANSFORM_CACHE_CASE_POLICIES.get(cache);
        if (policies === undefined) {
          policies = new Map();
          TRANSFORM_CACHE_CASE_POLICIES.set(cache, policies);
        }
        policies.set(key, reported);
      }
    }
    if (preparing) return undefined;
    try {
      return deliverCachedTransform({
        cache,
        cached,
        generation,
        key,
        epoch,
        file,
        source,
        hooks,
        selection: watchSelection,
      });
    } catch (error) {
      if (error instanceof TtscSharedPayloadError) continue;
      throw error;
    }
  }
}
