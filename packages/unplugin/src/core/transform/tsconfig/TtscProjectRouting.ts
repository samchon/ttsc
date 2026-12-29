import type { FilesystemPathIdentityContext } from "ttsc/path-identity";

import type { TtscProjectDiscoveryFilesystem } from "../../discovery/TtscProjectDiscoveryFilesystem";
import type { ResolvedTtscUnpluginOptions } from "../../options/ResolvedTtscUnpluginOptions";
import { isFile } from "../../tsconfig/isFile";
import { readProjectSelectionEntry } from "../../tsconfig/readProjectSelectionEntry";
import { createAliasPaths } from "../alias/createAliasPaths";
import type { TtscTransformCache } from "../cache/TtscTransformCache";
import { createTransformCacheKey } from "../cache/createTransformCacheKey";
import { transformCacheEpoch } from "../cache/transformCacheEpoch";
import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { createHostPathIdentityContext } from "../filesystem/createHostPathIdentityContext";
import type { TtscWatchInput } from "../watch/TtscWatchInput";
import { selectionInputs } from "../watch/selectionInputs";
import { compilerEnvironmentIdentity } from "./compilerEnvironmentIdentity";

/**
 * The readings that route modules to their project: which ancestor holds a
 * `tsconfig.json`, what each searched config selects, and the state of every
 * config consulted on the way (samchon/ttsc#2428).
 *
 * Each question is answered from the disk once, when it is first asked, and the
 * answer stays for the lifetime of the object. A build pass shares one object
 * among the first deliveries of its modules, so `N` modules cost one reading. A
 * host without passes and a repeated delivery take an object of their own.
 *
 * The state of a consulted config is taken in the turn that routes by it. A
 * config edited while the project compiles therefore keeps the state the module
 * was routed by, and the host's record reports the edit.
 *
 * @evidence contracts/common.md#principled-implementation A pass settles first deliveries against the state it started from, and routing follows the same rule; a file asked for again, another epoch and an undeclared pass read the disk again.
 * @evidence contracts/common.md#clear-and-simple-design One object answers every routing question, and the namespace decides only which object a delivery takes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The state handed to the host is the one routing used, so a skipped reading never hides an edit.
 * @evidence contracts/common.md#meaningful-documentation The prose states the lifetime, the sharing rule and why the state is taken early.
 * @evidence contracts/portability.md#os-neutral-implementation Paths keep their native spelling, and identity comes from the supplied filesystem view.
 * @evidence contracts/performance.md#efficient-algorithms Each distinct candidate, config and path is observed once; a later question is one map lookup.
 * @evidence contracts/performance.md#reuse-equivalent-work Readings are shared inside one declared pass only, where their inputs are held to be the pass's own.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A cache keeps one object, replaced by its next pass and dropped by its reset; no handle is held.
 */
export interface TtscProjectRouting {
  /**
   * Translated bundler aliases, reused while alias input and reporter match.
   *
   * @evidence contracts/common.md#principled-implementation Reuses translated alias paths only when both the alias input reference and notice reporter are identical under Object.is.
   * @evidence contracts/common.md#clear-and-simple-design Single pass-scoped helper wraps createAliasPaths without altering alias translation rules.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A changed alias object or reporter immediately recomputes through createAliasPaths.
   * @evidence contracts/common.md#meaningful-documentation Summary states reuse boundary and ownership.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Signature only; createAliasPaths owns path handling.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Signature only; create owns the O(1) hit check.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Signature only; create holds the pass-local memo.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Signature only; the routing object owns its last-entry cache.
   */
  readonly aliasPaths: (
    aliases: unknown,
    notice?: (text: string) => void,
  ) => Record<string, string[]>;

  /**
   * Generation cache key, reused for identical project and config inputs in one
   * pass.
   *
   * @evidence contracts/common.md#principled-implementation Reuses a generation key only when tsconfig, projectRoot, compilerEnvironment identity, aliasPaths, compilerOptions, and plugins all match.
   * @evidence contracts/common.md#clear-and-simple-design Single pass-scoped helper wraps createTransformCacheKey without duplicating key serialization.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Any differing project, option, alias, plugin, or compiler-environment input computes a fresh key.
   * @evidence contracts/common.md#meaningful-documentation Summary states per-pass key reuse scope.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Signature only; createTransformCacheKey owns path identity normalization.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Signature only; create owns the map lookup.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Signature only; create holds the pass-local map.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Signature only; the routing object releases the map when the pass ends.
   */
  readonly cacheKey: (props: {
    aliasPaths: Record<string, string[]>;
    compilerEnvironment: NodeJS.ProcessEnv;
    compilerOptions: Record<string, unknown>;
    plugins?: ResolvedTtscUnpluginOptions["plugins"];
    projectRoot: string;
    tsconfig: string;
  }) => string;

  /** The filesystem view that searches the ancestors for a config. */
  readonly discovery: TtscProjectDiscoveryFilesystem;

  /** Path identities of the configs, the project root and the cache key. */
  readonly identities: FilesystemPathIdentityContext;

  /** Whether a referenced config is a regular file. */
  readonly isFile: typeof isFile;

  /** The record storage prepared so far (`prepareProjectRecordDirectories`). */
  readonly prepared: Set<string>;

  /** What a config selects and references. */
  readonly readEntry: typeof readProjectSelectionEntry;

  /**
   * The state of each config, one input per given path.
   *
   * @evidence contracts/common.md#principled-implementation Each answer is the state routing consulted, not a later reading of the config.
   * @evidence contracts/common.md#clear-and-simple-design One question maps the given paths to their inputs in order.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A config that cannot be read keeps an input saying so.
   * @evidence contracts/common.md#meaningful-documentation The summary states the order and count of the result.
   * @evidence contracts/portability.md#os-neutral-implementation Paths keep the spelling they were asked with.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Only the signature is declared here; `create` owns the cost.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Only the signature is declared here; `create` keeps the answers.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only the signature is declared here; the routing object owns the answers.
   */
  readonly observe: (configs: readonly string[]) => TtscWatchInput[];
}

export namespace TtscProjectRouting {
  /** The routing each cache's current pass shares. */
  const PASSES = new WeakMap<
    TtscTransformCache,
    {
      epoch: number;
      requested: Set<string>;
      routing: TtscProjectRouting;
    }
  >();

  /**
   * The routing of one request: the pass's own for the first delivery of a file
   * and for work that prepares the pass, a new one otherwise.
   *
   * @param file The requested module, as the host spelled it.
   * @param delivering False while preparing a compile ahead of its request,
   *   which leaves the file's first delivery to come.
   * @evidence contracts/common.md#principled-implementation Only a declared epoch and a file not yet delivered in it qualify for shared readings.
   * @evidence contracts/common.md#clear-and-simple-design One pass record per cache holds the epoch, the delivered files and the readings.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unknown pass is never treated as a shared one.
   * @evidence contracts/common.md#meaningful-documentation The summary and the parameters state who shares and who reads again.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Files are compared by the host's spelling; another spelling only reads again under its own entry.
   * @evidence contracts/performance.md#efficient-algorithms One epoch comparison and one set lookup.
   * @evidence contracts/performance.md#reuse-equivalent-work The first deliveries of a pass share its readings.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A new pass replaces the previous record of its cache.
   */
  export function open(
    cache: TtscTransformCache | undefined,
    filesystem: TtscTransformFilesystemOperations,
    file: string,
    delivering: boolean,
  ): TtscProjectRouting {
    const epoch = transformCacheEpoch(cache);
    if (cache === undefined || epoch === undefined) return create(filesystem);
    let pass = PASSES.get(cache);
    if (pass === undefined || pass.epoch !== epoch) {
      pass = { epoch, requested: new Set(), routing: create(filesystem) };
      PASSES.set(cache, pass);
    }
    if (!delivering) return pass.routing;
    if (pass.requested.has(file)) return create(filesystem);
    pass.requested.add(file);
    return pass.routing;
  }

  /**
   * Routing that has read nothing yet.
   *
   * @param filesystem The view that answers candidates, states and identities.
   * @param readers The config readers, which a caller can observe.
   * @evidence contracts/common.md#principled-implementation Every answer is kept with its question, failed ones included, so one routing decision and its evidence agree.
   * @evidence contracts/common.md#clear-and-simple-design Three small maps wrap the existing readers without repeating their rules.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed stat stays "not a file"; nothing is assumed present.
   * @evidence contracts/common.md#meaningful-documentation The summary states the initial state, and the parameters name the readers.
   * @evidence contracts/portability.md#os-neutral-implementation The supplied view keeps its own platform and case policy.
   * @evidence contracts/performance.md#efficient-algorithms Each question costs one reading and later one lookup.
   * @evidence contracts/performance.md#reuse-equivalent-work Answers are shared for the lifetime its owner gives the object.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The maps grow with the distinct configs and candidates asked for, and belong to the returned object.
   */
  export function create(
    filesystem: TtscTransformFilesystemOperations,
    readers: Pick<TtscProjectRouting, "isFile" | "readEntry"> = {
      isFile,
      readEntry: readProjectSelectionEntry,
    },
  ): TtscProjectRouting {
    const identities = createHostPathIdentityContext(filesystem);
    const candidate = memoize((location: string) => {
      try {
        return filesystem.stat(location).isFile();
      } catch {
        return false;
      }
    });
    const observed = memoize(
      (config: string) =>
        selectionInputs([config], filesystem, (input) => input, identities)[0]!,
    );
    let cachedAliasInput:
      | {
          aliases: unknown;
          notice: ((text: string) => void) | undefined;
          result: Record<string, string[]>;
        }
      | undefined;
    const cachedKeys = new Map<
      string,
      {
        aliasPaths: Record<string, string[]>;
        compilerOptions: Record<string, unknown>;
        key: string;
        plugins: ResolvedTtscUnpluginOptions["plugins"];
      }
    >();
    return {
      aliasPaths: (aliases, notice) => {
        if (
          cachedAliasInput !== undefined &&
          Object.is(cachedAliasInput.aliases, aliases) &&
          Object.is(cachedAliasInput.notice, notice)
        )
          return cachedAliasInput.result;
        const result = createAliasPaths(aliases, notice);
        cachedAliasInput = { aliases, notice, result };
        return result;
      },
      cacheKey: ({
        aliasPaths,
        compilerEnvironment,
        compilerOptions,
        plugins,
        projectRoot,
        tsconfig,
      }) => {
        const lookup = `${tsconfig}\0${projectRoot}\0${compilerEnvironmentIdentity(compilerEnvironment)}`;
        const existing = cachedKeys.get(lookup);
        if (
          existing !== undefined &&
          existing.aliasPaths === aliasPaths &&
          existing.compilerOptions === compilerOptions &&
          existing.plugins === plugins
        )
          return existing.key;
        const key = createTransformCacheKey({
          aliasPaths,
          compilerEnvironment,
          compilerOptions,
          filesystem,
          identities,
          plugins,
          projectRoot,
          tsconfig,
        });
        cachedKeys.set(lookup, { aliasPaths, compilerOptions, key, plugins });
        return key;
      },
      discovery: {
        ...filesystem,
        stat: (location) => ({ isFile: () => candidate(location) }),
      },
      identities,
      isFile: memoize(readers.isFile),
      observe: (configs) => configs.map(observed),
      prepared: new Set(),
      readEntry: memoize(readers.readEntry),
    };
  }

  /**
   * Forget the pass of a cache whose session ended. Its next pass counts from
   * the first epoch again, so the old record would pass for a current one.
   *
   * @evidence contracts/common.md#principled-implementation Epochs restart with the session, so the record keyed by one must end with it.
   * @evidence contracts/common.md#clear-and-simple-design One deletion.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The next session reads for itself.
   * @evidence contracts/common.md#meaningful-documentation The summary states why the record cannot stay.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path is involved.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One map deletion.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Release shares no work.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The readings and the file set become unreachable.
   */
  export function release(cache: TtscTransformCache): void {
    PASSES.delete(cache);
  }

  /** Answer each distinct path once. */
  function memoize<T>(read: (location: string) => T): (location: string) => T {
    const answers = new Map<string, { value: T }>();
    return (location) => {
      let answer = answers.get(location);
      if (answer === undefined) {
        answer = { value: read(location) };
        answers.set(location, answer);
      }
      return answer.value;
    };
  }
}
