import path from "node:path";
import {
  createCaseSensitivityObservations,
  createFilesystemPathIdentityContext,
} from "ttsc/path-identity";

import { normalizeHostInputName } from "../transform/filesystem/normalizeHostInputName";
import type { WatchScope } from "./WatchScope";

/**
 * Per-observer directory case-policy and lexical watch-key table.
 *
 * Retains case sensitivity and lexical keys only for currently owned
 * directories (`directoryOwners`), clearing transient registration contexts
 * after each atomic registration boundary and on topology changes so sibling
 * replacements share Windows case probes without retaining stale policies
 * (#1443, #3401, #3402, #3421).
 *
 * @evidence contracts/common.md#principled-implementation Computes per-directory case sensitivity via `createCaseSensitivityObservations` (or injected probe), preserves sensitive ancestors in `watchPathKey`, and refuses to retain facts for unowned directories.
 * @evidence contracts/common.md#clear-and-simple-design Encapsulates `directoryOwners`, `directoryFacts`, and transient identity contexts into one focused helper separate from scope/wave scheduling.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown or throwing case probes return `undefined` so callers route inputs to polling instead of guessing OS case rules.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains ownership-bounded retention and ancestor case preservation.
 * @evidence contracts/portability.md#os-neutral-implementation Evaluates per-directory case policy dynamically under the supplied `platform` without blanket OS lowercasing.
 * @evidence contracts/performance.md#efficient-algorithms O(1) Map lookups for owned directories; shares one identity transaction across a registration batch.
 * @evidence contracts/performance.md#reuse-equivalent-work Reuses directory case sensitivity and lexical keys across sibling inputs in owned directories until topology changes or owners release.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Reference-counts owned directories, deletes `directoryFacts` when owner count hits 0, drops transient contexts at `endRegistration`, and clears all maps on `clear()`.
 */
export function createObserverCasePolicy(props: {
  caseSensitive?: (directory: string) => boolean | undefined;
  platform: NodeJS.Platform;
}): {
  admitsDirectory: (scope: WatchScope, directory: string) => boolean;
  beginRegistration: () => void;
  clear: () => void;
  endRegistration: () => void;
  hasKnownCasePolicy: (directory: string) => boolean;
  own: (directory: string) => void;
  release: (directory: string) => void;
  reset: () => void;
  watchPathKey: (file: string) => string;
} {
  const { caseSensitive: suppliedCaseSensitive, platform } = props;
  const directoryOwners = new Map<string, number>();
  const directoryFacts = new Map<
    string,
    { key?: string; sensitive: boolean | undefined }
  >();
  const createCaseIdentities = () => {
    const probe =
      suppliedCaseSensitive ?? createCaseSensitivityObservations({ platform });
    return createFilesystemPathIdentityContext({
      caseSensitive(directory) {
        const known = directoryFacts.get(directory);
        if (known !== undefined) return known.sensitive;
        let sensitive: boolean | undefined;
        try {
          sensitive = probe(directory);
        } catch {
          sensitive = undefined;
        }
        if (directoryOwners.has(directory))
          directoryFacts.set(directory, { sensitive });
        return sensitive;
      },
      platform,
      throwOnRealpathError: false,
    });
  };
  let caseIdentities: ReturnType<typeof createCaseIdentities> | undefined;

  const factsFor = (directory: string) => {
    const known = directoryFacts.get(directory);
    if (known?.key !== undefined) return known;
    const identities = caseIdentities ?? createCaseIdentities();
    const facts = {
      sensitive: identities.caseSensitive(directory),
      key: identities.lexicalKey(directory),
    };
    if (directoryOwners.has(directory)) directoryFacts.set(directory, facts);
    return facts;
  };

  const watchPathKey = (file: string): string => {
    const parent = path.dirname(file);
    const { key, sensitive } = factsFor(parent);
    const name = normalizeHostInputName(
      path.basename(file),
      sensitive !== false,
    );
    return `${key}\0${name}`;
  };

  const admitsDirectory = (scope: WatchScope, directory: string): boolean => {
    const candidates = scope.directories.get(directory.toLowerCase());
    if (candidates === undefined) return false;
    if (typeof candidates === "string")
      return (
        candidates === directory ||
        watchPathKey(candidates) === watchPathKey(directory)
      );
    if (candidates.has(directory)) return true;
    const key = watchPathKey(directory);
    for (const spelling of candidates.keys())
      if (watchPathKey(spelling) === key) return true;
    return false;
  };

  return {
    admitsDirectory,
    beginRegistration: () => {
      caseIdentities ??= createCaseIdentities();
    },
    clear: () => {
      caseIdentities = undefined;
      directoryFacts.clear();
      directoryOwners.clear();
    },
    endRegistration: () => {
      caseIdentities = undefined;
    },
    hasKnownCasePolicy: (directory) =>
      factsFor(directory).sensitive !== undefined,
    own: (directory) => {
      directoryOwners.set(directory, (directoryOwners.get(directory) ?? 0) + 1);
    },
    release: (directory) => {
      const remaining = directoryOwners.get(directory)! - 1;
      if (remaining === 0) {
        directoryOwners.delete(directory);
        directoryFacts.delete(directory);
      } else {
        directoryOwners.set(directory, remaining);
      }
    },
    reset: () => {
      caseIdentities = undefined;
      directoryFacts.clear();
    },
    watchPathKey,
  };
}
