import path from "node:path";
import { CallbackScope } from "ttsc/internal/callback-scope";
import {
  createCaseSensitivityObservations,
  createFilesystemPathIdentityContext,
} from "ttsc/path-identity";
import {
  PluginBuildEnvironmentWitness,
  pluginSourceCovers,
} from "ttsc/plugin-source";

import { ClockProbe } from "../transform/clock/ClockProbe";
import { refreshProcessClockReference } from "../transform/clock/refreshProcessClockReference";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscProjectSpellings } from "../transform/filesystem/TtscProjectSpellings";
import { normalizeHostInputName } from "../transform/filesystem/normalizeHostInputName";
import { pathIsWithin } from "../transform/filesystem/pathIsWithin";
import { relativeToProject } from "../transform/filesystem/relativeToProject";
import { inputMetadataEvidence } from "../transform/inputs/inputMetadataEvidence";
import { pluginSourceHolds } from "../transform/inputs/pluginSourceHolds";
import { validateGraphInputObservation } from "../transform/inputs/validateGraphInputObservation";
import { isProjectWalkDirectory } from "../transform/project/isProjectWalkDirectory";
import { projectMembershipMatches } from "../transform/project/projectMembershipMatches";
import { watchLocationIdentity } from "../transform/tracker/watchLocationIdentity";
import { RECOVERY_TREE_DIGEST } from "../transform/watch/RECOVERY_TREE_DIGEST";
import type { TtscWatchInput } from "../transform/watch/TtscWatchInput";
import type { TtscWorkspaceWatchEvidence } from "../transform/watch/TtscWorkspaceWatchEvidence";
import { captureRecoveryTreeDigest } from "../transform/watch/captureRecoveryTreeDigest";
import { captureWatchInputBaseline } from "../transform/watch/captureWatchInputBaseline";
import { captureWatchInputBaselines } from "../transform/watch/captureWatchInputBaselines";
import { watchInputEvidenceHolds } from "../transform/watch/watchInputEvidenceHolds";
import type { ITtscProjectMembershipPolicy } from "../tsconfig/ITtscProjectMembershipPolicy";
import type { InputCondition } from "./InputCondition";
import type { InputEntry } from "./InputEntry";
import type { InputObserver } from "./InputObserver";
import type { InputObserverChange } from "./InputObserverChange";
import type { InputObserverOperations } from "./InputObserverOperations";
import type { LinkedPath } from "./LinkedPath";
import type { WatchScope } from "./WatchScope";
import { createFoundChanges } from "./createFoundChanges";
import { createOwnWriteFilter } from "./createOwnWriteFilter";
import { createPendingInputs } from "./createPendingInputs";
import { inputAlias } from "./inputAlias";
import { linkedComponents } from "./linkedComponents";
import { nearestExistingDirectory } from "./nearestExistingDirectory";
import { openWatchPoller } from "./openWatchPoller";
import { projectSpelling } from "./projectSpelling";
import { realpath } from "./realpath";
import { selectRecursiveWatch } from "./selectRecursiveWatch";
import { someSet } from "./someSet";
import { ttscWriteDirectories } from "./ttscWriteDirectories";
import { wallClockMovedBack } from "./wallClockMovedBack";

/**
 * The adapter's observer of compiler inputs, keyed by owner: each owner
 * registers the inputs one delivery depended on, and hears which owners' inputs
 * changed.
 *
 * Two owners use it. The Vite dev server's owners are its importers
 * (`createViteServeInputWatch`), which it reloads or invalidates through Vite's
 * own graph; a watching build's bridge's owners are project records
 * (`openHostWatchBridge`), which it moves. Neither sees the other's shape: the
 * observer reports through `onChanged` alone (samchon/ttsc#1485).
 *
 * One recursive scope observes the project root, pinned once the observer
 * opens, and at most 16 external scopes the inputs outside it, each closed when
 * its last input leaves. Every native scope retains authority only while its
 * physical root still matches its configured spelling. A healthy external scope
 * admits newly registered descendants while its root identity and physical
 * containment still hold; the scope cap is checked only when no existing scope
 * covers them. Ordinary files use events after their initial subscription is
 * observed; one shared poll verifies each occupied scope's location, not each
 * file. Missing spellings and directory predicates use the recursive observer
 * for their nearest available scope. Inputs a native scope cannot safely cover
 * share one bounded fallback poll; linked files also share topology checks
 * because retargeting a junction need not emit events on its old descendants.
 * An event can introduce a link above a still-missing input or replace the
 * input itself with an alias. The wave renews coverage before checking the
 * condition so the new target can report a later change. Every event is
 * re-checked against the input's recorded condition before an owner hears it,
 * so an event that changed nothing the compile observed is silent. Native event
 * names can have aliases missing from lexical indexes. Each settled event batch
 * therefore rechecks all registered conditions of the reporting scope;
 * directory admission still limits native watch coverage. A recheck compares
 * each input's metadata signature first and reads content only when the
 * signature moved or cannot stand for the bytes, so polling or rechecking
 * unchanged inputs costs metadata alone (samchon/ttsc#1965).
 *
 * Large event waves yield between bounded entry slices so native IPC and host
 * requests can advance. Each slice reads current facts with its own fresh
 * contexts; only callback results retain the registration they belong to.
 *
 * A wave and a poll have no caller that could take an error (#3831). An input
 * whose comparison fails there counts as changed: its owners are told once, and
 * its conditions end until they register again. A registration that then meets
 * the same error throws it to its caller. An error outside of a comparison does
 * this to every input, because nothing says what was still observed.
 *
 * A project's root-file membership is one entry for the project root
 * (samchon/ttsc#1419). Its scope admits every directory the project walk
 * enters, and an event in its scope schedules a current policy-aware walk. Its
 * owners are reported as invalidated rather than reloaded, since most new files
 * change no other module.
 *
 * A plugin's Go source directory is one entry too (samchon/ttsc#1487). Its
 * scope admits every directory below it but those the plugin build passes over
 * (`pluginSourceCovers`), any event below it marks it, and its check proves the
 * state the plugin build keyed the binary on, its files and the environment a
 * build there runs in (`pluginSourceHolds`, samchon/ttsc#1493), trusting its
 * files' metadata only against a clock reference the check mints first
 * (`refreshProcessClockReference`). Its owners are reloaded, since the plugin's
 * output can change for every module.
 *
 * @param onChanged Told, once per settled batch of events, which owners' inputs
 *   changed: `reload` for a changed input, and `invalidate` for a membership
 *   change alone.
 * @param operations Watch/poll and identity-case capabilities. These do not
 *   replace the native filesystem used to read input conditions or paths.
 * @evidence contracts/common.md#principled-implementation
 *   Owned registration maps and callbacks separate compiler-input conditions
 *   from Vite importer or build-record policy.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One observer indexes input conditions and owners, while callback consumers
 *   decide reload versus record signaling. Shared native scopes and one poller
 *   cover capability boundaries without duplicating each owner's watcher tree.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   The public filesystem identity helper and injected native watch seams
 *   provide the implementation boundary; the observer does not patch either
 *   consumer's methods.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   Native JSDoc explains the two owner kinds, why membership and plugin trees
 *   need observation, and why links or uncovered scopes need polling. Separate
 *   paragraphs give purpose and reasons under the documentation skill;
 *   InputObserver documents the returned lifecycle contract.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Filesystem identity comes from ttsc/path-identity and directory
 *   capabilities. Each parent can authorize ASCII folding of its child alone.
 *   Unknown policy preserves spelling and requires polling at the input.
 *   Folded event names select candidates for proof without granting coverage.
 *   The host chooses its watcher and supplies native paths. A supplied
 *   platform selects the identity grammar and the default case probe.
 *   Native failures and uncovered link topology motivate the shared polling
 *   boundary, whose behavior remains owned by the observer.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Identity maps index entries and their owners. An event marks its scope
 *   without visiting inputs, and one settled wave collects each marked scope's
 *   inputs once before rechecking their conditions. This
 *   input-proportional validation is needed because lexical names cannot exclude
 *   native aliases; unrelated scopes are not selected. Registration also builds
 *   ancestor aliases/contributions and serializes nonmembership evidence. Native
 *   identity queries, owner/condition fanout, membership walks, predicate lists
 *   and plugin-tree proofs retain path/content/entry costs. Exact admission
 *   uses at most two map lookups. Other spellings check only candidates with
 *   the same lowercase path. Admission can also scan live membership and tree
 *   conditions. One prune per changed scope avoids repeated retirement scans.
 *   Each poll visits at most one rotation of each population
 *   and at most 64 entries and 64 links. This bounds probes. Dependent fanout,
 *   native read bytes and proof duration vary. An input whose separable
 *   signature still holds costs one metadata read; content capture follows
 *   only a moved or unproven signature. Each event slice walks the reporting
 *   scopes' ancestors and resolves distinct links. A leaf without current
 *   metadata needs a link check. Only changed topology renews coverage.
 *   Native event waves also bound entries per turn, retaining their fixed
 *   population and owner-result maps until completion or disposal. Poll scope
 *   and link fanout beyond the immediate slice joins that yielding queue.
 *   Named-event history uses one candidate per path without native
 *   namespace queries. Each replacement validates at most 17 native
 *   roots once before binding inputs; each poll and native callback validates
 *   its current locations afresh. An external registration scans the bounded scope
 *   population for exact lexical ancestors, validating their current identity
 *   and physical containment before sharing native coverage. A different
 *   spelling of a scope also requires the same native directory identity.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Owners with the same resolved lexical input and recorded condition key
 *   share one entry/condition; event aliases help route native spellings but do
 *   not merge every physical alias into one entry. Scopes and linked topology
 *   probes are shared across contributors. Recursive external coverage is
 *   shared only for exact lexical descendants still physically below a healthy
 *   observer's unchanged root; failed or replaced roots confer no coverage.
 *   Pinned roots follow the same identity rule. Same-root reattachment rebuilds
 *   failed coverage while retaining owner conditions; until then one shared
 *   fallback poll checks uncovered inputs.
 *   A moved link renews its dependent subscriptions before the next proof,
 *   in the same bounded slices as condition checks. A spelling can hold
 *   several conditions for one owner. Replacement releases
 *   every key that owner dropped. Replacing an input with a sibling retains
 *   the parent's case answer. Renames and unnamed events clear these answers
 *   without changing the exact spellings each input contributes. Reattachment
 *   rebuilds coverage with fresh observations.
 *   Siblings under one scope share an ancestor walk per slice. A content or
 *   plugin-tree check or a clock rollback needs one clock reference. A new
 *   condition, retargeted link, failed scope or reattachment clears the
 *   entry's signature.
 *   Ordinary checks share namespace facts only within each fresh synchronous
 *   phase, never between phases or turns. Delayed reports retain registration
 *   identity, so a replaced or forgotten owner cannot receive an old effect.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Last-owner removal and dispose attempt watch/poll cleanup, suppressing close
 *   failures; a thrown backend close is not certified as released. Conditions
 *   remove their directory contributions when they leave; root or polling
 *   policy changes and lost project-root authority rebuild scopes on attachment
 *   without retaining old admission history. Reattachment replaces the pending
 *   population but preserves changes already found for live registrations.
 *   Failed scopes relinquish callback authority before attempting close,
 *   even when close throws. Retired poll callbacks cannot act on a later
 *   observer lifetime.
 *   Conditions and owners still require input-proportional memory, and a capped
 *   scope count does not bound the number of admitted descendant subscriptions
 *   or input/path/evidence bytes. Change history clears above 100,000 keys;
 *   directory policies last at most until the last contributing alias leaves.
 *   Registration shares a temporary identity context through the current batch.
 *   Named events add no directories to the retained observations.
 *   Dispose clears registrations/timers but retains the opened root and permits
 *   later delivery to reacquire scopes. A registration that fails is withdrawn
 *   and leaves the owner's earlier one in force. A consumer that throws
 *   out of a report is told once more, together with every other owner whose
 *   registration is still in force, and its second error ends the process.
 */
export function createInputObserver(
  onChanged: (change: InputObserverChange) => void,
  operations: Partial<InputObserverOperations> = {},
  /** Include exact changed input spellings when owners group importers. */
  includeReloadInputs = false,
): InputObserver {
  const entries = new Map<string, InputEntry>();
  // Most spellings have one condition. A project root can carry both a
  // directory observation and membership in the same delivery (#3253).
  const ownerInputs = new Map<string, Map<string, string | Set<string>>>();
  const ownerRegistrations = new Map<string, object>();
  const pending = createPendingInputs();
  const ownWriteFilter = createOwnWriteFilter(() => entries.values());
  // Entries holding a project's root-file membership (samchon/ttsc#1419).
  const memberships = new Set<InputEntry>();
  // Entries holding a plugin's Go source directory, whose state any file
  // below it can move (samchon/ttsc#1487).
  const trees = new Set<InputEntry>();
  const polled = new Set<InputEntry>();
  const links = new Map<string, LinkedPath>();
  const retargeted = new Set<InputEntry>();
  const scopes = new Map<string, WatchScope>();
  const scopesToPrune = new Set<WatchScope>();
  const componentLinks = new Map<string, boolean | null>();
  const changes = new Map<string, number>();
  // Whether the observer has opened: an owner registered before it is not
  // observed, since no root anchors its project scope yet.
  let opened = false;
  let projectRoot!: string;
  // The project root in both of its spellings: the owner names it as it was
  // configured, while an input a resolver arrives at is spelled physically,
  // and the project scope hears both under the name it was opened on.
  let project!: TtscProjectSpellings;
  // The directories ttsc itself writes into for the project, none of which
  // holds an input (`ttscWriteDirectories`, samchon/ttsc#1952).
  let ownWrites: ReturnType<typeof ttscWriteDirectories> = {
    directories: [],
    complete: true,
  };
  // Whether the owner declared polling, which leaves native notifications
  // unproven on its filesystem, so every entry goes to the bounded poll
  // (samchon/ttsc#1395).
  let polling = false;
  let changeSequence = 0;
  let historyFloor = 0;
  let linkIterator: MapIterator<[string, LinkedPath]> | undefined;
  let pollIterator: SetIterator<InputEntry> | undefined;
  let poller: { close(): void } | undefined;
  // Withdraws the pending turn of a wave, and stands until the wave has ended.
  let withdrawFlush: (() => void) | undefined;
  let wave: { entries: InputEntry[]; offset: number } | undefined;
  const waveFound = createFoundChanges(ownerRegistrations, includeReloadInputs);
  const callbacks = new CallbackScope(() => {
    withdrawFlush = undefined;
    wave = undefined;
    assumeChanged([...entries.values()], waveFound.add);
    updatePoller();
    report(waveFound);
  });

  const open = operations.watch ?? selectRecursiveWatch();
  const openPoller = operations.poll ?? openWatchPoller;
  const platform = operations.platform ?? process.platform;
  const contentFilesystem =
    operations.filesystem ?? DEFAULT_FILESYSTEM_OPERATIONS;
  const clockMoved = operations.clockMoved ?? wallClockMovedBack();
  // Keep only the policies of live directories between registrations (#3402).
  // Register the new aliases before withdrawing the old ones so a sibling
  // replacement never pays for a second Windows case query (#1443).
  const directoryOwners = new Map<string, number>();
  const directoryFacts = new Map<
    string,
    { key?: string; sensitive: boolean | undefined }
  >();
  const createCaseIdentities = () => {
    const probe =
      operations.caseSensitive ??
      createCaseSensitivityObservations({ platform });
    return createFilesystemPathIdentityContext({
      caseSensitive(directory) {
        const known = directoryFacts.get(directory);
        if (known !== undefined) return known.sensitive;
        // A wave has nobody to throw to. An unanswered policy is unknown,
        // and an input of unknown policy is polled.
        let sensitive: boolean | undefined;
        try {
          sensitive = probe(directory);
        } catch {
          sensitive = undefined;
        }
        // A prefix above the scope root needs no admission key of its own.
        if (directoryOwners.has(directory))
          directoryFacts.set(directory, { sensitive });
        return sensitive;
      },
      platform,
      throwOnRealpathError: false,
    });
  };
  let caseIdentities: ReturnType<typeof createCaseIdentities> | undefined;

  /** Drop path facts after topology or ownership changes make them stale. */
  const resetPathIdentityMemos = (): void => {
    caseIdentities = undefined;
    directoryFacts.clear();
  };

  // Share the directory prefix and its child policy across sibling inputs.
  // Admission outside registration cannot retain an unrelated directory.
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

  // A child's case policy cannot fold a sensitive ancestor (#3401).
  const watchPathKey = (file: string): string => {
    const parent = path.dirname(file);
    const { key, sensitive } = factsFor(parent);
    const name = normalizeHostInputName(
      path.basename(file),
      sensitive !== false,
    );
    return `${key}\0${name}`;
  };

  // Lowercasing only selects candidates. Compare both spellings under the
  // current parent policies, even if one predates a rename (#3421).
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

  /** The policies of an entry's membership conditions. */
  const membershipPolicies = (
    entry: InputEntry,
  ): ITtscProjectMembershipPolicy[] => {
    const policies: ITtscProjectMembershipPolicy[] = [];
    for (const condition of entry.conditions.values()) {
      const state = condition.evidence?.state;
      if (state?.codec === "membership") policies.push(state.policy);
    }
    return policies;
  };

  /**
   * A path below a membership's or a plugin source's root, under the root's own
   * name, or `undefined` when the root does not contain it. The root is matched
   * under both of its spellings: a backend that reports physical paths names a
   * root reached through a link by its target, while the policy and the walk
   * spell it as the host named it (samchon/ttsc#1461).
   */
  const namedBelow = (entry: InputEntry, file: string): string | undefined => {
    const below = relativeToProject(file, {
      physical: entry.physical ?? entry.file,
      spelling: entry.file,
    });
    return below === undefined ? undefined : path.join(entry.file, below);
  };

  /** Whether a membership in `scope` needs a directory-level watch there. */
  const admitsMembership = (scope: WatchScope, directory: string): boolean => {
    for (const entry of memberships) {
      const named = namedBelow(entry, directory);
      if (!entry.scopes.has(scope) || named === undefined) continue;
      if (
        membershipPolicies(entry).some((policy) =>
          isProjectWalkDirectory(named, policy),
        )
      ) {
        return true;
      }
    }
    return false;
  };

  /**
   * Whether a plugin source in `scope` needs a directory-level watch there:
   * every directory below it but those the plugin build passes over.
   */
  const admitsTree = (scope: WatchScope, directory: string): boolean => {
    for (const entry of trees) {
      const named = namedBelow(entry, directory);
      if (!entry.scopes.has(scope) || named === undefined) continue;
      if (pluginSourceCovers(entry.file, named, "directory")) return true;
    }
    return false;
  };

  const closeScope = (scope: WatchScope): void => {
    if (scopes.get(scope.root) === scope) scopes.delete(scope.root);
    const watcher = scope.watcher;
    scope.watcher = undefined;
    try {
      watcher?.close();
    } catch {
      // The generation no longer trusts this scope, so cleanup is best effort.
    }
    scopesToPrune.delete(scope);
    pending.release(scope);
  };

  /** Reconcile widened tree admission after a condition loses its last owner. */
  const refreshConditionCoverage = (entry: InputEntry): void => {
    let membership = false;
    let tree = false;
    let unresolvedTree = false;
    for (const condition of entry.conditions.values()) {
      const state = condition.evidence?.state;
      membership ||= state?.codec === "membership";
      const rawWorkspace = condition.workspace?.recursive === true;
      tree ||=
        state?.codec === "tree" ||
        condition.recoveryTree !== undefined ||
        rawWorkspace;
      unresolvedTree ||=
        condition.recoveryTree === null ||
        rawWorkspace ||
        condition.workspace?.poll === true;
    }
    if (!membership) memberships.delete(entry);
    if (!tree) trees.delete(entry);
    if (!entry.fallback && !unresolvedTree) {
      polled.delete(entry);
      if (polled.size === 0) pollIterator = undefined;
    }
    for (const scope of entry.scopes) scopesToPrune.add(scope);
  };

  const recordChange = (eventType: string, file: string): void => {
    const absolute = path.resolve(file);
    const parent = path.dirname(absolute);
    if (eventType === "rename") {
      resetPathIdentityMemos();
      componentLinks.clear();
    }
    changeSequence += 1;
    componentLinks.delete(absolute);
    // A candidate can request an extra proof, never authorize a shared scope.
    changes.set(absolute.toLowerCase(), changeSequence);
    changes.set(parent.toLowerCase(), changeSequence);
    if (changes.size > (operations.historyLimit ?? MAX_CHANGE_HISTORY)) {
      changes.clear();
      historyFloor = changeSequence;
    }
  };

  const remove = (entry: InputEntry, renewing = false): void => {
    entries.delete(entry.file);
    ownWriteFilter.inputsChanged();
    pending.remove(entry);
    retargeted.delete(entry);
    memberships.delete(entry);
    trees.delete(entry);
    polled.delete(entry);
    for (const alias of entry.aliases) {
      const directory = path.dirname(alias);
      const remaining = directoryOwners.get(directory)! - 1;
      if (remaining === 0) {
        directoryOwners.delete(directory);
        directoryFacts.delete(directory);
      } else directoryOwners.set(directory, remaining);
    }
    entry.aliases.clear();
    for (const scope of entry.scopes) {
      for (const directory of entry.scopeDirectories.get(scope) ?? []) {
        const key = directory.toLowerCase();
        const candidates = scope.directories.get(key)!;
        if (typeof candidates === "string") {
          scope.directories.delete(key);
          continue;
        }
        const contributors = candidates.get(directory)! - 1;
        if (contributors === 0) candidates.delete(directory);
        else candidates.set(directory, contributors);
        if (candidates.size === 0) scope.directories.delete(key);
      }
      scope.entries.delete(entry);
      // A renewed external spelling still needs the same lexical parent.
      // Release its former target first so the scope limit admits a new one.
      if (
        scope.entries.size === 0 &&
        !scope.pinned &&
        !(renewing && scope.root === entry.externalRoot && !scope.failed)
      )
        closeScope(scope);
      else scopesToPrune.add(scope);
    }
    entry.scopeDirectories.clear();
    entry.scopes.clear();
    for (const file of entry.links) {
      const link = links.get(file);
      link?.inputs.delete(entry);
      if (link?.inputs.size === 0) links.delete(file);
    }
    entry.links.clear();
    // Component resolution is only an observation-time optimization. Entries
    // can introduce arbitrary missing ancestors, so discard the shared memo
    // when one leaves rather than retaining its path components indefinitely.
    componentLinks.clear();
    if (links.size === 0) linkIterator = undefined;
    if (polled.size === 0) pollIterator = undefined;
  };

  const releaseCondition = (
    entry: InputEntry,
    owner: string,
    key: string,
  ): boolean => {
    const condition = entry.conditions.get(key);
    if (!condition?.owners.delete(owner) || condition.owners.size !== 0)
      return false;
    return entry.conditions.delete(key);
  };

  const withdraw = (
    owner: string,
    previous: Map<string, string | Set<string>>,
    current?: Map<string, string | Set<string>>,
  ): void => {
    for (const [registration, keys] of previous) {
      const kept = current?.get(registration);
      if (kept === keys) continue;
      const suffix = registration.indexOf("\0");
      const entry = entries.get(
        suffix < 0 ? registration : registration.slice(0, suffix),
      );
      if (entry === undefined) continue;
      let removed = false;
      if (typeof keys === "string") {
        if (kept instanceof Set && kept.has(keys)) continue;
        removed = releaseCondition(entry, owner, keys);
      } else {
        for (const key of keys) {
          if (kept === key || (kept instanceof Set && kept.has(key))) continue;
          if (releaseCondition(entry, owner, key)) removed = true;
        }
      }
      if (entry.conditions.size === 0) remove(entry);
      else if (removed) refreshConditionCoverage(entry);
    }
  };

  /**
   * Tell the consumer what was found, if anything was. What it did not take
   * stays found, for the report that follows an error.
   */
  const report = (found: ReturnType<typeof createFoundChanges>): void => {
    const taken = found.take();
    if (taken === undefined) return;
    try {
      onChanged(taken.change);
    } catch (error) {
      waveFound.add(taken.change, taken.found);
      throw error;
    }
  };

  /**
   * Compare entries with the disk, tell the changed ones, and end their
   * conditions. What was found before an error is told as well, since nothing
   * finds it again.
   *
   * @param renews Whether an entry whose last component became an alias gets
   *   new coverage first.
   */
  const check = (
    selected: Iterable<InputEntry>,
    tell: (change: InputObserverChange) => void = onChanged,
    renews = false,
  ): void => {
    const current = [...selected].filter(
      (entry) => entries.get(entry.file) === entry,
    );
    const contentEntries = new Set(
      current.filter((entry) =>
        [...entry.conditions.values()].some(provesContent),
      ),
    );
    // A stamp stands for bytes only against a reference minted since any
    // rollback, and before the content it is recorded with was read. The
    // observer holds no generation, so it mints in the probe directory this
    // process keeps. A recorded signature stands on an earlier reference while
    // the clock has not moved back, so an idle poll writes nothing.
    let referenceMinted = false;
    let contentMinted = false;
    const mintContentReference = (): void => {
      contentMinted = true;
      refreshProcessClockReference(projectRoot, contentFilesystem);
      referenceMinted = true;
    };
    // Asked only when the answer is used, because asking consumes it.
    if (contentEntries.size !== 0 && clockMoved()) mintContentReference();
    // An entry whose separable signature still equals the one recorded when
    // its content last held needs no read (samchon/ttsc#1965). A poll tick or
    // an event recheck of unchanged inputs then costs metadata alone.
    const metadata = new Map<
      InputEntry,
      ReturnType<typeof inputMetadataEvidence>
    >();
    const quiet = new Set<InputEntry>();
    const observeMetadata = (): void => {
      for (const entry of contentEntries) {
        if (quiet.has(entry)) continue;
        const evidence = inputMetadataEvidence(entry.file, contentFilesystem);
        metadata.set(entry, evidence);
        if (
          entry.signature !== undefined &&
          evidence?.separable === true &&
          evidence.signature === entry.signature
        )
          quiet.add(entry);
      }
    };
    observeMetadata();
    // A file can acquire a hard link on a change event. A leaf can also
    // become a symlink without changing a recorded predicate (#3350).
    if (renews) {
      for (const entry of current) {
        if (quiet.has(entry) || retargeted.has(entry)) continue;
        const alias = metadata.get(entry)?.notificationAuthoritative
          ? undefined
          : inputAlias(entry.file);
        if (alias !== entry.alias) retargeted.add(entry);
      }
    }
    // A missing file can stay missing across a retarget. Only the new target
    // can report its creation (#3251). Release the old scopes before claiming
    // new ones, outside the link poll's cursor (#3254). A stamp taken before
    // the new subscription cannot certify a subsequent read.
    if (retargeted.size !== 0) {
      const moved = current.filter((entry) => retargeted.has(entry));
      if (moved.length !== 0) {
        for (const entry of moved) {
          quiet.delete(entry);
          metadata.delete(entry);
          remove(entry, true);
        }
        resetPathIdentityMemos();
        // If one cannot be reattached, the ones behind it stay due.
        for (const entry of moved) {
          entries.set(entry.file, entry);
          retargeted.add(entry);
        }
        for (const entry of moved) {
          reattach(entry);
          retargeted.delete(entry);
        }
      }
    }
    // Every other entry is read below, so its stamp needs a newer reference.
    if (quiet.size !== contentEntries.size && !contentMinted) {
      mintContentReference();
      observeMetadata();
    }
    const unquietFiles: string[] = [];
    for (const entry of contentEntries) {
      if (!quiet.has(entry)) unquietFiles.push(entry.file);
    }
    const baselines = captureWatchInputBaselines(
      unquietFiles,
      contentFilesystem,
    );
    const reloaded = new Set<string>();
    const invalidated = new Set<string>();
    const reloadInputs = includeReloadInputs
      ? new Map<string, Set<string>>()
      : undefined;
    try {
      for (const entry of current) {
        const baseline = baselines.get(entry.file);
        let removedCondition = false;
        let contentHeld = true;
        let recoveryDigest: string | null | undefined;
        for (const [key, condition] of entry.conditions) {
          const state = condition.evidence?.state;
          let changed: boolean;
          if (state?.codec === "membership") {
            if (
              projectMembershipMatches(entry.file, state, contentFilesystem)
            ) {
              continue;
            }
            for (const owner of condition.owners) invalidated.add(owner);
            entry.conditions.delete(key);
            removedCondition = true;
            continue;
          }
          if (condition.workspace !== undefined) {
            changed = !PluginBuildEnvironmentWitness.holds(
              condition.workspace.entries,
            );
          } else if (state?.codec === "tree") {
            if (!referenceMinted) {
              refreshProcessClockReference(projectRoot, contentFilesystem);
              referenceMinted = true;
            }
            changed = !pluginSourceHolds(
              entry.file,
              state.digest,
              contentFilesystem,
              undefined,
              projectRoot,
            );
          } else if (condition.recoveryTree !== undefined) {
            if (recoveryDigest === undefined)
              recoveryDigest = captureRecoveryTreeDigest(
                entry.file,
                contentFilesystem,
              );
            changed = recoveryDigest !== condition.recoveryTree;
          } else if (state?.codec === "predicates") {
            changed =
              validateGraphInputObservation(
                entry.file,
                state.observation,
                contentFilesystem,
              ).length !== 0;
          } else {
            changed =
              !quiet.has(entry) &&
              (baseline === undefined ||
                (condition.evidence?.state !== undefined
                  ? !watchInputEvidenceHolds(
                      entry.file,
                      condition.evidence,
                      baseline,
                      contentFilesystem,
                    )
                  : JSON.stringify(condition.baseline) !==
                    JSON.stringify(baseline)));
            if (changed) contentHeld = false;
          }
          if (!changed) continue;
          for (const owner of condition.owners) {
            reloaded.add(owner);
            if (reloadInputs === undefined) continue;
            const files = reloadInputs.get(owner);
            if (files === undefined)
              reloadInputs.set(owner, new Set([entry.file]));
            else files.add(entry.file);
          }
          entry.conditions.delete(key);
          removedCondition = true;
        }
        if (contentEntries.has(entry) && !quiet.has(entry)) {
          // Recorded only when every content condition held around a read
          // nothing raced: the stamp read before the capture is read again.
          const before = metadata.get(entry);
          entry.signature =
            contentHeld &&
            before?.separable === true &&
            inputMetadataEvidence(entry.file, contentFilesystem)?.signature ===
              before.signature
              ? before.signature
              : undefined;
        }
        if (entry.conditions.size === 0) {
          remove(entry);
        } else if (removedCondition) {
          refreshConditionCoverage(entry);
        }
      }
    } finally {
      updatePoller();
      for (const owner of reloaded) invalidated.delete(owner);
      if (reloaded.size !== 0 || invalidated.size !== 0) {
        tell({
          invalidate: invalidated,
          reload: reloaded,
          ...(reloadInputs === undefined ? {} : { reloadInputs }),
        });
      }
    }
  };

  /** Tell the owners of inputs that nothing can compare, and let them go. */
  const assumeChanged = (
    lost: Iterable<InputEntry>,
    tell: (change: InputObserverChange) => void,
  ): void => {
    for (const entry of lost) {
      const reload = new Set<string>();
      const invalidate = new Set<string>();
      for (const condition of entry.conditions.values())
        for (const owner of condition.owners)
          if (condition.evidence?.state?.codec === "membership")
            invalidate.add(owner);
          else reload.add(owner);
      remove(entry);
      tell({
        invalidate,
        reload,
        reloadInputs: new Map(
          [...reload].map((owner) => [owner, new Set([entry.file])]),
        ),
      });
    }
  };

  /**
   * Check entries in a callback, which has no caller to take an error.
   *
   * After an error each entry is checked by itself, so one that cannot be
   * compared does not keep the others from being heard.
   */
  const compare = (
    selected: readonly InputEntry[],
    tell: (change: InputObserverChange) => void,
    renews = false,
  ): void => {
    try {
      return check(selected, tell, renews);
    } catch {
      // Which entry failed is found below.
    }
    for (const entry of selected) {
      try {
        check([entry], tell, renews);
      } catch {
        assumeChanged([entry], tell);
      }
    }
    updatePoller();
  };

  // Whether an event names one of ttsc's own writes (`createOwnWriteFilter`).
  const passesOver = (file: string): boolean => {
    // A cache unresolvable at open, its root then missing, is named once an
    // event shows the root exists.
    if (!ownWrites.complete) ownWrites = ttscWriteDirectories(projectRoot);
    return ownWriteFilter.passesOver(ownWrites.directories, file);
  };

  const enqueue = (
    scope: WatchScope,
    eventType: string,
    file: string,
  ): void => {
    if (ClockProbe.isPath(file) || passesOver(path.resolve(file))) return;
    recordChange(eventType, path.resolve(file));
    scope.lastEventAt = changeSequence;
    // Native event names can be aliases absent from the lexical indexes, even
    // after the named entry has been deleted. Owe a recheck to this watch's
    // inputs; only changed conditions report an owner, and one settled batch
    // answers repeated events without widening the native subscription tree.
    pending.mark(scope);
    scheduleFlush();
  };

  const bindAlias = (entry: InputEntry, alias: string): void => {
    if (entry.aliases.has(alias)) return;
    entry.aliases.add(alias);
    const directory = path.dirname(alias);
    directoryOwners.set(directory, (directoryOwners.get(directory) ?? 0) + 1);
  };

  const bindRenameAncestors = (entry: InputEntry, file: string): void => {
    let current = path.dirname(path.resolve(file));
    for (;;) {
      bindAlias(entry, current);
      const parent = path.dirname(current);
      if (parent === current) return;
      current = parent;
    }
  };

  const ensureScope = (
    root: string,
    external: boolean,
    pinned = false,
  ): WatchScope | undefined => {
    root = path.resolve(root);
    let scope = scopes.get(root);
    if (external && scope === undefined) {
      const key = watchPathKey(root);
      for (const candidate of scopes.values()) {
        if (
          !candidate.failed &&
          candidate.identity !== undefined &&
          candidate.root.length === root.length &&
          watchPathKey(candidate.root) === key &&
          watchLocationIdentity(root, contentFilesystem) ===
            candidate.identity &&
          scopeLocationHolds(candidate)
        ) {
          scope = candidate;
          break;
        }
      }
    }
    if (external && scope === undefined) {
      // A recursive observer can admit more descendants without another
      // native handle. Require exact lexical descent as well as current
      // physical descent: an unknown case policy or an escaping junction
      // cannot lend a different directory the old observer's authority.
      let physicalRoot: string | undefined;
      for (const candidate of scopes.values()) {
        if (
          candidate.pinned ||
          candidate.failed ||
          candidate.watcher === undefined ||
          !root.startsWith(`${candidate.root}${path.sep}`)
        )
          continue;
        if (
          candidate.identity === undefined ||
          watchLocationIdentity(candidate.root, contentFilesystem) !==
            candidate.identity
        ) {
          failScope(candidate);
          continue;
        }
        const physicalScope = realpath(candidate.root);
        physicalRoot ??= realpath(root);
        if (
          physicalScope !== undefined &&
          physicalRoot !== undefined &&
          (physicalRoot === physicalScope ||
            physicalRoot.startsWith(`${physicalScope}${path.sep}`))
        ) {
          if (
            watchLocationIdentity(candidate.root, contentFilesystem) !==
            candidate.identity
          ) {
            failScope(candidate);
            continue;
          }
          scope = candidate;
          break;
        }
      }
    }
    if (scope === undefined) {
      if (external) {
        let externalCount = 0;
        for (const candidate of scopes.values()) {
          if (!candidate.pinned && ++externalCount >= MAX_EXTERNAL_WATCH_SCOPES)
            return undefined;
        }
      }
      // Opening a scope is itself an observation boundary. Advance the same
      // sequence returned by begin() so an external scope first discovered
      // after compilation cannot claim it was already live at that token when
      // no filesystem event happened in between.
      changeSequence += 1;
      scope = {
        directories: new Map(),
        entries: new Set(),
        failed: false,
        identity: watchLocationIdentity(root, contentFilesystem),
        pinned,
        root,
        lastEventAt: 0,
        startedAt: changeSequence,
      };
      scopes.set(root, scope);
      try {
        const owned = scope;
        scope.watcher = open(
          root,
          (eventType, file) => {
            if (scopes.get(root) !== owned || owned.failed) return;
            if (!scopeLocationHolds(owned)) {
              failScope(owned);
              updatePoller();
              return;
            }
            if (file === null) {
              resetPathIdentityMemos();
              componentLinks.clear();
              changeSequence += 1;
              owned.lastEventAt = changeSequence;
              historyFloor = changeSequence;
              changes.clear();
              pending.mark(owned);
              scheduleFlush();
              return;
            }
            enqueue(
              owned,
              eventType,
              path.isAbsolute(file) ? file : path.resolve(root, file),
            );
          },
          () => {
            if (scopes.get(root) !== owned || owned.failed) return;
            failScope(owned);
            updatePoller();
          },
          (directory) =>
            admitsDirectory(owned, directory) ||
            admitsMembership(owned, directory) ||
            admitsTree(owned, directory),
          // Only the project's own scope may be proven through a probe below
          // its tool cache; an external one is not the adapter's to write in.
          external ? undefined : root,
        );
        if (scope.failed || !scopeLocationHolds(scope)) {
          // An injected or platform watcher may report failure synchronously
          // during construction, before its handle can be assigned above.
          if (scope.failed) {
            const watcher = scope.watcher;
            scope.watcher = undefined;
            try {
              watcher?.close();
            } catch {}
          } else failScope(scope);
        }
      } catch {
        scope.failed = true;
      }
    } else if (pinned) {
      scope.pinned = true;
    }
    return scope;
  };

  const bindScope = (
    root: string,
    entry: InputEntry,
    external: boolean,
    file: string,
  ): boolean => {
    if (polling) return false;
    // An ancestor of the project root belongs to the machine, not to the
    // project: TypeScript-Go probes `node_modules` in every ancestor, so a
    // missing probe there would otherwise open a recursive observer on a home
    // or `AppData` directory (samchon/ttsc#1411). The root of another volume,
    // which a link can name, holds a whole machine's files too (#3829). Such an
    // entry is polled instead; the project root itself is the pinned scope's.
    if (
      external &&
      (path.dirname(root) === root ||
        pathIsWithin(project.spelling, root) ||
        pathIsWithin(project.physical, root))
    ) {
      return false;
    }
    const scope = ensureScope(root, external, !external);
    if (scope === undefined) return false;
    if (external && file === entry.file) entry.externalRoot = scope.root;
    if (external && scope.root !== root) {
      // A backend tracks names under the spelling it opened. Keep the
      // registration's spelling for link checks and future reattachment.
      if (!root.startsWith(`${scope.root}${path.sep}`)) {
        if (file === entry.file) entry.externalRoot = root;
        file = path.resolve(scope.root, path.relative(root, file));
      }
      // Admission is new even though the ancestor handle predates the
      // compilation. Replay this entry's condition over that subscription
      // window; later deliveries can share the established coverage.
      changeSequence += 1;
      entry.admittedAt = changeSequence;
    }
    scope.entries.add(entry);
    entry.scopes.add(scope);
    let contributed = entry.scopeDirectories.get(scope);
    if (contributed === undefined) {
      contributed = new Set();
      entry.scopeDirectories.set(scope, contributed);
    }
    // A directory-level backend hears only the directories it watches
    // (samchon/ttsc#1389): those leading to what its scope covers, and the
    // covered path itself, whose own entries decide a listing predicate and
    // whatever appears below a missing one. The path is watched only while it
    // is a directory, so a file input costs nothing.
    for (
      let directory = path.resolve(file);
      directory !== scope.root && pathIsWithin(directory, scope.root);
      directory = path.dirname(directory)
    ) {
      if (contributed.has(directory)) break;
      contributed.add(directory);
      const key = directory.toLowerCase();
      let candidates = scope.directories.get(key);
      if (candidates === undefined) {
        scope.directories.set(key, directory);
        continue;
      }
      if (typeof candidates === "string") {
        candidates = new Map([[candidates, 1]]);
        scope.directories.set(key, candidates);
      }
      candidates.set(directory, (candidates.get(directory) ?? 0) + 1);
    }
    scope.watcher?.track?.(file);
    return !scope.failed;
  };

  /** Hand a scope that can no longer observe its root to the bounded poll. */
  function failScope(scope: WatchScope): void {
    scope.failed = true;
    const watcher = scope.watcher;
    scope.watcher = undefined;
    resetPathIdentityMemos();
    changeSequence += 1;
    scope.lastEventAt = changeSequence;
    historyFloor = changeSequence;
    changes.clear();
    try {
      watcher?.close();
    } catch {
      // The fallback owns validation now; a failed native handle is no
      // longer useful, and cleanup must not replace that recovery.
    }
    for (const entry of scope.entries) {
      entry.signature = undefined;
      requirePolling(entry);
    }
    pending.mark(scope);
    scheduleFlush();
  }

  /** Native authority requires a readable, unchanged physical directory. */
  function scopeLocationHolds(scope: WatchScope): boolean {
    return (
      scope.identity !== undefined &&
      watchLocationIdentity(scope.root, contentFilesystem) === scope.identity
    );
  }

  /** Occupied native scopes whose locations need verification. */
  function verifiableScopes(): WatchScope[] {
    const result: WatchScope[] = [];
    for (const scope of scopes.values()) {
      if (!scope.failed && scope.entries.size !== 0) result.push(scope);
    }
    return result;
  }

  function requirePolling(entry: InputEntry): void {
    entry.fallback = true;
    if (polled.size === 0) pollIterator = undefined;
    polled.add(entry);
  }

  /**
   * The inputs reached through a link whose target moved since it was recorded.
   * A retarget can reach the same inode through another path, as pnpm's
   * content-addressed store makes likely between two versions of a package. It
   * leaves the signature equal while the real path moved, so it is cleared.
   */
  const retargetedInputs = (
    file: string,
    link: LinkedPath,
  ): Iterable<InputEntry> => {
    const target = realpath(file);
    if (target === link.target) return [];
    link.target = target;
    for (const entry of link.inputs) {
      entry.signature = undefined;
      if (!polling) retargeted.add(entry);
    }
    return link.inputs;
  };

  // The compiler can spell an input under either root of a linked project.
  const componentRoot = (entry: InputEntry): string => {
    if (entry.externalRoot !== undefined) return entry.externalRoot;
    return project.spelling !== project.physical &&
      !pathIsWithin(entry.file, project.spelling)
      ? project.physical
      : project.spelling;
  };

  const scheduleFlush = (): void => {
    if (pending.empty() || withdrawFlush !== undefined) return;
    withdrawFlush = callbacks.later("a wave of watch events", flush, 0);
  };

  /** One turn of a wave. */
  const flush = (): void => {
    // Freeze this wave, leaving events arriving between turns in pending for
    // the next wave. No path observation or identity context crosses a yield.
    wave ??= { entries: pending.take(), offset: 0 };
    const chunk = wave.entries.slice(
      wave.offset,
      wave.offset + MAX_EVENT_PROBES_PER_TURN,
    );
    wave.offset += chunk.length;
    const linked = new Set<string>();
    const components = new Map<string, boolean | null>();
    const siblings = new Map<string, string[] | undefined>();
    for (const entry of chunk) {
      if (entries.get(entry.file) !== entry) continue;
      for (const file of entry.links) linked.add(file);
      // A Linux subscription replays its opening window as a change,
      // even if a rename introduced a new link (#3316, #3350).
      const root = componentRoot(entry);
      const key = root + "\0" + path.dirname(entry.file);
      if (!siblings.has(key)) {
        const files = linkedComponents(entry.file, root, components);
        siblings.set(key, files);
      }
      const current = siblings.get(key);
      if (current === undefined) {
        requirePolling(entry);
        continue;
      }
      const count = entry.links.size - Number(entry.links.has(entry.file));
      if (
        current.length !== count ||
        current.some((file) => !entry.links.has(file))
      )
        retargeted.add(entry);
    }
    for (const file of linked) {
      for (const entry of retargetedInputs(file, links.get(file)!))
        if (!chunk.includes(entry)) pending.add(entry);
    }
    compare(chunk, waveFound.add, true);
    if (wave.offset < wave.entries.length) {
      withdrawFlush = callbacks.later("a wave of watch events", flush, 0);
      return;
    }
    withdrawFlush = undefined;
    wave = undefined;
    report(waveFound);
    scheduleFlush();
  };

  function updatePoller(): void {
    // One native retirement pass per affected scope at the atomic boundary,
    // rather than scanning all subscriptions once per removed input.
    for (const scope of scopesToPrune) {
      try {
        scope.watcher?.prune?.();
      } catch {
        failScope(scope);
      }
    }
    scopesToPrune.clear();
    caseIdentities = undefined;
    const needed =
      links.size !== 0 || polled.size !== 0 || verifiableScopes().length !== 0;
    if (!needed) {
      const ownedPoller = poller;
      poller = undefined;
      try {
        ownedPoller?.close();
      } catch {
        // Relinquish this handle without blocking unrelated registrations.
      }
      return;
    }
    if (poller !== undefined) return;
    let active = true;
    const ownedPoller = openPoller(() => {
      if (active) callbacks.run("a poll of watch inputs", pollInputs);
    });
    poller = {
      close() {
        active = false;
        ownedPoller.close();
      },
    };
  }

  /** One tick of the shared poll. */
  function pollInputs(): void {
    const selected = new Set<InputEntry>();
    // One metadata call per occupied observer, at most 17 locations: a
    // root replaced since it opened is watched no longer, so its entries are
    // checked now and polled from then on.
    for (const scope of verifiableScopes()) {
      if (!scopeLocationHolds(scope)) {
        failScope(scope);
        for (const entry of scope.entries) selected.add(entry);
      }
    }
    // A cursor may wrap once, but never revisit a member this tick (#3254).
    const inputs = Math.min(MAX_FALLBACK_PROBES_PER_TICK, polled.size);
    for (let count = 0; count < inputs; count += 1) {
      pollIterator ??= polled.values();
      let next = pollIterator.next();
      if (next.done) {
        pollIterator = polled.values();
        next = pollIterator.next();
      }
      selected.add(next.value as InputEntry);
    }
    // Files reached through one linked directory share one topology check.
    // Content edits remain event-driven; retargeting a junction does not
    // reliably emit an event on its previously watched descendants. Reconcile
    // a fixed-size slice as a safety net; ordinary retargets arrive at once
    // through the project-root observer. Probe counts are bounded, but a
    // retarget can fan out to all dependent entries, and native/query/content
    // work for selected inputs is not a constant CPU or byte bound.
    const targets = Math.min(MAX_LINK_PROBES_PER_TICK, links.size);
    for (let count = 0; count < targets; count += 1) {
      linkIterator ??= links.entries();
      let next = linkIterator.next();
      if (next.done) {
        linkIterator = links.entries();
        next = linkIterator.next();
      }
      const [file, link] = next.value as [string, LinkedPath];
      for (const entry of retargetedInputs(file, link)) selected.add(entry);
    }
    const probes = [...selected];
    // Preserve the poll's immediate bounded slice. A replaced scope or one
    // retargeted link can fan out beyond that slice; only its remainder must
    // yield through the same current-state event queue.
    const found = createFoundChanges(ownerRegistrations, includeReloadInputs);
    compare(probes.slice(0, MAX_FALLBACK_PROBES_PER_TICK), found.add);
    report(found);
    for (const entry of probes.slice(MAX_FALLBACK_PROBES_PER_TICK))
      pending.add(entry);
    scheduleFlush();
  }

  // The entry under the project root's own name, when the project contains
  // it: the scope's events name the root as it was opened, so an input spelled
  // under the physical root is heard under that name, and the scope's
  // directory-level backend admits the directories leading to it.
  const namedInProject = (file: string): string | undefined =>
    projectSpelling(file, project, watchPathKey);

  const observe = (entry: InputEntry): void => {
    caseIdentities ??= createCaseIdentities();
    bindAlias(entry, entry.file);
    bindRenameAncestors(entry, entry.file);
    if (factsFor(path.dirname(entry.file)).sensitive === undefined)
      requirePolling(entry);
    const root = projectRoot;
    const named = namedInProject(entry.file);
    if (named !== undefined) {
      bindAlias(entry, named);
      bindRenameAncestors(entry, named);
      if (!bindScope(root, entry, false, named)) requirePolling(entry);
    } else {
      // Keep hearing the name that introduced a link. Moving the lexical
      // watch down to that link would lose its parent's next rename.
      const external =
        entry.externalRoot ?? nearestExistingDirectory(entry.file);
      if (
        external === undefined ||
        !bindScope(external, entry, true, entry.file)
      )
        requirePolling(entry);
    }

    const target = realpath(entry.file);
    entry.alias = inputAlias(entry.file);
    if (
      entry.alias === "poll" ||
      (entry.alias === "symbolic" && target === undefined)
    )
      requirePolling(entry);
    if (target !== undefined) {
      if (target !== entry.file) entry.physical = target;
      bindAlias(entry, target);
      bindRenameAncestors(entry, target);
      if (
        entry.alias === "symbolic" ||
        (target !== entry.file &&
          watchPathKey(entry.file) !== watchPathKey(target))
      ) {
        let link = links.get(entry.file);
        if (link === undefined) {
          link = { target, inputs: new Set() };
          if (links.size === 0) linkIterator = undefined;
          links.set(entry.file, link);
        }
        link.inputs.add(entry);
        entry.links.add(entry.file);
        const namedTarget = namedInProject(target);
        if (namedTarget !== undefined) {
          // The project scope hears the target; a directory-level backend
          // needs its spelling as well.
          bindAlias(entry, namedTarget);
          bindRenameAncestors(entry, namedTarget);
          if (!bindScope(root, entry, false, namedTarget))
            requirePolling(entry);
        } else {
          const targetRoot = nearestExistingDirectory(target);
          if (
            targetRoot === undefined ||
            !bindScope(targetRoot, entry, true, target)
          )
            requirePolling(entry);
        }
      }
    }
    const directories = linkedComponents(
      entry.file,
      componentRoot(entry),
      componentLinks,
    );
    if (directories === undefined) return requirePolling(entry);
    for (const linkedFile of directories) {
      bindAlias(entry, linkedFile);
      let link = links.get(linkedFile);
      if (link === undefined) {
        link = { target: realpath(linkedFile), inputs: new Set() };
        if (links.size === 0) linkIterator = undefined;
        links.set(linkedFile, link);
      }
      link.inputs.add(entry);
      entry.links.add(linkedFile);
      if (link.target === undefined) {
        requirePolling(entry);
        continue;
      }
      // A backend that resolves the link reports the entry under the link's
      // target, a spelling no other alias covers while the entry is missing.
      const targetFile = path.join(
        link.target,
        path.relative(linkedFile, entry.file),
      );
      if (target === undefined) entry.physical = targetFile;
      bindAlias(entry, targetFile);
      bindRenameAncestors(entry, targetFile);
      const namedTargetFile = namedInProject(targetFile);
      if (namedTargetFile !== undefined) {
        bindAlias(entry, namedTargetFile);
        bindRenameAncestors(entry, namedTargetFile);
      }
      if (
        !bindScope(
          namedTargetFile === undefined ? link.target : root,
          entry,
          namedTargetFile === undefined,
          namedTargetFile ?? targetFile,
        )
      )
        requirePolling(entry);
    }
  };

  // Restore coverage on both first registration and a fresh scope (#3251).
  // Return whether a new condition needs an immediate proof even when no
  // event arrived during the compile.
  const cover = (entry: InputEntry, condition: InputCondition): boolean => {
    const state = condition.evidence?.state;
    const { recoveryTree, workspace } = condition;
    if (workspace?.poll === true) polled.add(entry);
    if (state?.codec === "membership") memberships.add(entry);
    else if (
      state?.codec === "tree" ||
      recoveryTree !== undefined ||
      workspace?.recursive === true
    ) {
      trees.add(entry);
      // A dangling directory link can become usable without a lexical event.
      if (recoveryTree === null || workspace?.recursive === true)
        polled.add(entry);
    } else return workspace !== undefined;
    entry.physical ??= realpath(entry.file) ?? entry.file;
    for (const scope of entry.scopes) {
      if (workspace === undefined) scope.watcher?.track?.(entry.file, true);
      if (
        workspace !== undefined ||
        (recoveryTree !== undefined && entry.physical !== entry.file)
      )
        scope.watcher?.track?.(entry.physical, true);
    }
    return true;
  };

  const reattach = (entry: InputEntry): void => {
    entry.fallback = false;
    entry.physical = undefined;
    entry.signature = undefined;
    entries.set(entry.file, entry);
    observe(entry);
    for (const condition of entry.conditions.values()) cover(entry, condition);
  };

  return {
    open(root, declaredPolling) {
      const nextRoot = path.resolve(root);
      const currentRoot = [...scopes.values()].find((scope) => scope.pinned);
      const lostRoot =
        !polling &&
        currentRoot !== undefined &&
        (currentRoot.failed || !scopeLocationHolds(currentRoot));
      const reanchor =
        opened &&
        (projectRoot !== nextRoot || polling !== declaredPolling || lostRoot);
      const retained = reanchor ? [...entries.values()] : [];
      if (reanchor) {
        // Conditions and owner registrations survive a host restart, while
        // their old native scopes and lexical indexes belong to the old root.
        for (const entry of retained) remove(entry);
        for (const scope of [...scopes.values()]) closeScope(scope);
        pending.clear();
        // Replace the wave's population, not its report. Earlier slices may
        // already have consumed conditions that no recheck can recover.
        wave = undefined;
        changes.clear();
        resetPathIdentityMemos();
        changeSequence += 1;
        historyFloor = changeSequence;
      }
      opened = true;
      projectRoot = nextRoot;
      ownWrites = ttscWriteDirectories(projectRoot);
      project = {
        physical: realpath(projectRoot) ?? projectRoot,
        spelling: projectRoot,
      };
      polling = declaredPolling;
      if (!polling) ensureScope(projectRoot, false, true);
      for (const entry of retained) {
        entry.externalRoot = undefined;
        reattach(entry);
      }
      ownWriteFilter.inputsChanged();
      updatePoller();
      // A reattachment can replace physical coverage without producing a
      // native event. Prove retained conditions after the new watch opens.
      if (retained.length !== 0) {
        if (lostRoot && withdrawFlush === undefined) check(retained);
        else {
          for (const entry of retained) pending.add(entry);
          scheduleFlush();
        }
      }
    },
    begin() {
      return changeSequence;
    },
    async dispose() {
      entries.clear();
      memberships.clear();
      trees.clear();
      ownerInputs.clear();
      ownerRegistrations.clear();
      ownWriteFilter.inputsChanged();
      pending.clear();
      polled.clear();
      links.clear();
      retargeted.clear();
      directoryOwners.clear();
      componentLinks.clear();
      changes.clear();
      linkIterator = undefined;
      pollIterator = undefined;
      wave = undefined;
      waveFound.take();
      withdrawFlush?.();
      withdrawFlush = undefined;
      const ownedPoller = poller;
      poller = undefined;
      try {
        ownedPoller?.close();
      } catch {
        // An injected poll handle cannot prevent independent scope cleanup.
      }
      for (const scope of [...scopes.values()]) closeScope(scope);
      scopesToPrune.clear();
      resetPathIdentityMemos();
      // Stays open on the root it opened on: an owner can keep delivering after
      // a disposal, as overlapping Vite restart containers do, and its inputs
      // are observed again as they register.
    },
    forget(owner) {
      owner = path.resolve(owner);
      const previous = ownerInputs.get(owner);
      if (previous === undefined) return;
      ownerInputs.delete(owner);
      ownerRegistrations.delete(owner);
      withdraw(owner, previous);
      updatePoller();
    },
    replace(owner, inputs, failed = false, startedAt) {
      if (!opened) return;
      // Validate once per location at this synchronous registration boundary,
      // never once per compiler input bound below. No observation survives
      // into a later registration or event turn.
      for (const scope of scopes.values())
        if (!scope.failed && !scopeLocationHolds(scope)) failScope(scope);
      owner = path.resolve(owner);
      const previous = ownerInputs.get(owner);
      if (failed && previous !== undefined) {
        // An exception can omit the dependency whose deletion caused it.
        // Keep the last successful spellings until a successful delivery can
        // replace them, observing their current failed state for recovery.
        const reported = new Set(
          inputs.map((input) => path.resolve(input.file)),
        );
        inputs = [
          ...inputs,
          ...[...previous.keys()]
            .filter((file) => !file.includes("\0") && !reported.has(file))
            .map((file) => ({ file })),
        ];
      }
      const current = new Map<string, string | Set<string>>();
      const added = new Set<InputEntry>();
      const touched = new Set<InputEntry>();
      // Memberships and plugin sources new to this replacement, checked at
      // once: a root file can have appeared, or a source file changed, after
      // the reading the state was taken from.
      const recorded = new Set<InputEntry>();
      const register = (
        input: TtscWatchInput,
        recoveryTree?: string | null,
        workspace?: TtscWorkspaceWatchEvidence,
      ) => {
        const file = path.resolve(input.file);
        const evidence =
          recoveryTree === undefined && workspace === undefined
            ? input.evidence
            : undefined;
        const state = evidence?.state;
        // A membership is keyed by its digest alone, which covers its policy:
        // its directory list only grows the registration, and serializing it
        // for every module would cost the most on the largest projects.
        const key =
          recoveryTree !== undefined
            ? `recovery\0${recoveryTree}`
            : workspace !== undefined
              ? `workspace\0${JSON.stringify(workspace)}`
              : state?.codec === "membership"
                ? `membership\0${state.digest}`
                : JSON.stringify(evidence ?? null);
        const registration =
          recoveryTree !== undefined
            ? `${file}\0`
            : workspace !== undefined
              ? `${file}\0workspace`
              : file;
        const known = current.get(registration);
        if (known === undefined) current.set(registration, key);
        else if (typeof known === "string") {
          if (known === key) return;
          current.set(registration, new Set([known, key]));
        } else {
          if (known.has(key)) return;
          known.add(key);
        }
        let entry = entries.get(file);
        if (entry === undefined) {
          entry = {
            admittedAt: 0,
            aliases: new Set(),
            file,
            conditions: new Map(),
            fallback: false,
            links: new Set(),
            scopes: new Set(),
            scopeDirectories: new Map(),
          };
          entries.set(file, entry);
          added.add(entry);
          observe(entry);
        }
        touched.add(entry);
        let condition = entry.conditions.get(key);
        if (condition === undefined) {
          condition = {
            evidence,
            baseline:
              evidence?.state === undefined &&
              recoveryTree === undefined &&
              workspace === undefined
                ? captureWatchInputBaseline(file, contentFilesystem)
                : undefined,
            recoveryTree,
            workspace,
            owners: new Set(),
          };
          entry.conditions.set(key, condition);
          // A new recorded state was not part of the proof the signature holds.
          entry.signature = undefined;
          // The entry is new, or gains its physical spelling below.
          ownWriteFilter.inputsChanged();
          if (cover(entry, condition)) recorded.add(entry);
        }
        condition.owners.add(owner);
      };
      try {
        for (const input of inputs) {
          const recoveryTree = RECOVERY_TREE_DIGEST.get(input);
          if (input.evidence?.workspace !== undefined) {
            const { workspace, ...evidence } = input.evidence;
            if (evidence.state !== undefined)
              register({ file: input.file, evidence });
            register(input, undefined, workspace);
          } else if (
            recoveryTree === undefined ||
            input.evidence !== undefined
          ) {
            register(input);
          }
          if (recoveryTree !== undefined) register(input, recoveryTree);
        }
      } catch (error) {
        // The owner's list still names the earlier inputs. An input it does not
        // name would outlive the owner and report it after `forget` (#3832).
        withdraw(owner, current, previous);
        updatePoller();
        throw error;
      }
      if (previous !== undefined) withdraw(owner, previous, current);
      if (current.size === 0) {
        ownerInputs.delete(owner);
        ownerRegistrations.delete(owner);
      } else {
        ownerInputs.set(owner, current);
        ownerRegistrations.set(owner, {});
      }
      // Registration and removal can each touch thousands of compiler inputs.
      // Decide the one shared poller's state once per atomic replacement,
      // rather than rescanning the whole graph once per input.
      updatePoller();
      // Watchers are live before this proof. It closes the compile-to-subscribe
      // race without manufacturing one native subscription per input.
      if (touched.size !== 0) {
        if (startedAt === undefined || startedAt < historyFloor) {
          check(touched);
        } else {
          const raced: InputEntry[] = [];
          for (const entry of touched) {
            if (
              entry.fallback ||
              entry.admittedAt > startedAt ||
              recorded.has(entry)
            ) {
              raced.push(entry);
              continue;
            }
            const observedAfterCompile =
              added.has(entry) &&
              someSet(
                entry.aliases,
                (alias) => (changes.get(alias.toLowerCase()) ?? 0) > startedAt,
              );
            if (
              someSet(
                entry.scopes,
                (scope) =>
                  scope.failed ||
                  scope.startedAt > startedAt ||
                  scope.lastEventAt > startedAt ||
                  observedAfterCompile,
              )
            ) {
              raced.push(entry);
            }
          }
          if (raced.length !== 0) check(raced);
        }
      }
    },
  };
}

const MAX_EXTERNAL_WATCH_SCOPES = 16;

const MAX_CHANGE_HISTORY = 100_000;

/** Whether a condition is proven by the input's captured content baseline. */
function provesContent(condition: InputCondition): boolean {
  const codec = condition.evidence?.state?.codec;
  return (
    codec !== "membership" &&
    codec !== "tree" &&
    condition.workspace === undefined &&
    condition.recoveryTree === undefined &&
    codec !== "predicates"
  );
}

const MAX_FALLBACK_PROBES_PER_TICK = 64;

const MAX_EVENT_PROBES_PER_TURN = 64;

const MAX_LINK_PROBES_PER_TICK = 64;
