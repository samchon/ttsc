import path from "node:path";

import { type ProjectInputPathIdentity } from "../../../internal/pathIdentity/ProjectInputPathIdentity";
import { type ProjectInputPathIdentityContext } from "../../../internal/pathIdentity/ProjectInputPathIdentityContext";
import { createProjectInputPathIdentityContext } from "../../../internal/pathIdentity/createProjectInputPathIdentityContext";
import { foldReloadDirectoryEntries } from "./foldReloadDirectoryEntries";
import { literalGlobRoot } from "./literalGlobRoot";
import { reloadDirectoryEntryCounts } from "./reloadDirectoryEntryCounts";

/**
 * Classify an exact execution-selection input ahead of ordinary project data.
 *
 * `changedInputs` carries fingerprint or membership deltas, so a filename-less
 * event can still select the cold lane. A named exact event selects the cold
 * lane only after the surrounding change detector admits the event; unchanged
 * bytes remain quiet before this classifier is observed.
 *
 * A directory can name the entries that count in it. Any other entry there
 * changes no selection, so neither its event nor its digest is one (#2146).
 *
 * @param identities The decision's identity transaction; absence creates a
 *   native one for this classification alone.
 * @evidence contracts/common.md#principled-implementation Exact selection files and immediate resolution-directory entries choose execution reload; a strictly nested declared glob can explain its own ancestor's membership delta without exempting unrelated selection changes.
 * @evidence contracts/common.md#clear-and-simple-design Exact-file membership, immediate-entry membership and causal explanations have distinct helpers under one classification operation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A data exemption must explain the same directory's observed delta, not cancel every reload because some unrelated data event occurred.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain caller admission, immediate-directory scope and strict glob exemptions with their reasons, following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation One filesystem identity transaction resolves both declared aliases and changed native paths, using actual case and link identity.
 * @evidence contracts/performance.md#efficient-algorithms Setup resolves F reload files, D reload directories and G literal glob roots into call-local collections. Named events and C deltas scan directory/glob predicates; an unexplained directory delta can additionally scan A supplied causes and G exemptions for matching directory entries. Duplicate declarations remain present. Costs include native identity/ancestor/case queries and path/key text, not only predicate counts; classification itself does not hash file contents and no population/text bound is imposed here.
 * @evidence contracts/performance.md#reuse-equivalent-work One transaction caches equivalent native identity/case resolutions for every helper in the same decision; a later event starts a fresh transaction so link retargets are observed.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Identity caches and predicate collections are local to one decision, without a resident historical cache or native handle.
 */
export function projectInputReloadEventShouldNotify(
  input: {
    causedBy?: readonly string[];
    changed?: string;
    changedInputs: readonly string[];
    reloadDirectories?: readonly string[];
    reloadDirectoryEntries?: Readonly<Record<string, readonly string[]>>;
    reloadFiles: readonly string[];
    globs?: readonly string[];
  },
  identities: ProjectInputPathIdentityContext = createProjectInputPathIdentityContext(),
): boolean {
  const reloadFiles = new Set(
    input.reloadFiles.map((location) => identities.resolve(location).key),
  );
  const reloadDirectories = (input.reloadDirectories ?? []).map((location) => ({
    ...identities.resolve(location),
    entries: foldReloadDirectoryEntries(
      input.reloadDirectoryEntries?.[location],
    ),
  }));
  // Territory a declared glob is rooted at, judged against the resolution
  // directory that would otherwise claim it. A project root is published as a
  // resolution directory because the config lives there, so the directory a
  // glob is rooted at reads as a new immediate entry the moment it appears --
  // and appearing is what a declared population does. The data lane already
  // reports it, with program invalidation when the membership moved, which is
  // the cold-Program-same-process transition that belongs to data.
  //
  // Data can only carve out strictly below a resolution directory. A glob
  // rooted on that directory, or above it -- `literalGlobRoot` answers with the
  // volume root when a wildcard follows that resolved root directly -- would
  // otherwise exempt
  // everything the directory exists to classify, and the selection lane would
  // retire in silence. Its role predates any glob drawn around it.
  //
  // Only glob roots, either way. A declared file sitting directly in a
  // resolution directory is still a selection surface: its own bytes are what a
  // project rule reads to decide, once per execution.
  const globRoots = (input.globs ?? []).map((glob) =>
    identities.resolve(literalGlobRoot(glob)),
  );
  const exemptedFrom = (
    directory: ProjectInputPathIdentity,
    location: string,
  ): boolean =>
    globRoots.some(
      (globRoot) =>
        globRoot.key !== directory.key &&
        identities.isWithin(directory.path, globRoot.path) &&
        identities.isWithin(globRoot.path, location),
    );
  // A reload directory is a non-recursive surface: its digest covers its
  // immediate entries' names, kinds, and link targets, so it moves only when the
  // directory itself moves or when an entry it holds directly does. Matching the
  // whole subtree instead makes a resolution ancestor -- the lint config graph
  // publishes every node_modules level it searched, up to the filesystem root --
  // read every edit beneath it as a selection change, which restarts the sidecar
  // on each keystroke and ends warm reuse for any project inside one.
  const holdsAsImmediateEntry = (location: string): boolean => {
    const parent = identities.resolve(path.dirname(location)).key;
    return reloadDirectories.some(
      (directory) =>
        directory.key === parent &&
        reloadDirectoryEntryCounts(directory.entries, location) &&
        exemptedFrom(directory, location) === false,
    );
  };
  const namesDirectory = (location: string): boolean => {
    const key = identities.resolve(location).key;
    return reloadDirectories.some((directory) => directory.key === key);
  };
  // A digest delta on the directory itself is the only signal there is when the
  // entry that appeared is not a declared match, so it cannot simply be dropped
  // -- but it also cannot say what appeared. The event being classified in the
  // same pass can: when it names data, the delta it caused is that data's, and
  // when it names anything else, or nothing at all, the safe reading is that
  // resolution moved. A missed reselection is a wrong answer; a spare restart is
  // a slow one.
  const explains = (directory: (typeof reloadDirectories)[number]): boolean => {
    const causes =
      input.causedBy ?? (input.changed === undefined ? [] : [input.changed]);
    // Only an immediate entry can move this directory's digest, so only an
    // immediate entry can account for the delta. Asking whether the event was
    // data somewhere else answers a different directory's question, and one
    // exemption would then cancel every other directory's evidence.
    return causes.some((location) => {
      const parent = identities.resolve(path.dirname(location)).key;
      return (
        parent === directory.key &&
        reloadDirectoryEntryCounts(directory.entries, location) &&
        exemptedFrom(directory, location)
      );
    });
  };
  const isReloadDirectoryEvent = (location: string): boolean =>
    namesDirectory(location) || holdsAsImmediateEntry(location);
  const isReloadDirectoryDelta = (location: string): boolean => {
    if (holdsAsImmediateEntry(location)) return true;
    const key = identities.resolve(location).key;
    return reloadDirectories.some(
      (directory) => directory.key === key && explains(directory) === false,
    );
  };
  return (
    (input.changed !== undefined &&
      (reloadFiles.has(identities.resolve(input.changed).key) ||
        isReloadDirectoryEvent(input.changed))) ||
    input.changedInputs.some(
      (location) =>
        reloadFiles.has(identities.resolve(location).key) ||
        isReloadDirectoryDelta(location),
    )
  );
}
