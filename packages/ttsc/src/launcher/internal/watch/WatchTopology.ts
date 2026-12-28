import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { ResidentCheckLookups } from "../../../compiler/internal/ResidentCheckLookups";
import { ReloadDirectoryEntries } from "../../../compiler/internal/build/ReloadDirectoryEntries";
import { SourceImports } from "../../../compiler/internal/input/SourceImports";
import { compilerIncludeDirectories } from "../../../compiler/internal/input/compilerIncludeDirectories";
import { isDeclarationFile } from "../../../compiler/internal/isDeclarationFile";
import { CompilerProjectSelection } from "../../../compiler/internal/project/CompilerProjectSelection";
import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { normalizeCompilerEnumValue } from "../../../flags/normalizeCompilerEnumValue";
import { afterDelay } from "../../../internal/afterDelay";
import { type ProjectInputPathIdentityContext } from "../../../internal/pathIdentity/ProjectInputPathIdentityContext";
import { createCaseSensitivityObservations } from "../../../internal/pathIdentity/createCaseSensitivityObservations";
import { createProjectInputPathIdentityContext } from "../../../internal/pathIdentity/createProjectInputPathIdentityContext";
import { filesystemPathIdentityKey } from "../../../internal/pathIdentity/filesystemPathIdentityKey";
import { isProjectInputPathIdentityWithin } from "../../../internal/pathIdentity/isProjectInputPathIdentityWithin";
import { isNetworkFolder } from "../../../internal/pathIdentity/keepDrive";
import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";
import { realPath } from "../../../internal/pathIdentity/realPath";
import { resolveFilesystemPath } from "../../../internal/pathIdentity/resolveFilesystemPath";
import { resolveProjectInputPath } from "../../../internal/pathIdentity/resolveProjectInputPath";
import { systemTempOutsideProject } from "../../../internal/systemTempOutsideProject";
import { pluginInputAliasEntries } from "../../../plugin/internal/load/pluginInputAliasEntries";
import { PluginBuildEnvironmentWitness } from "../../../plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../plugin/internal/source/PluginContentIdentities";
import { collectPluginSourceDirectories } from "../../../plugin/internal/source/collectPluginSourceDirectories";
import { pluginSourceCovers } from "../../../plugin/internal/source/pluginSourceCovers";
import { prunesPluginSourceDirectory } from "../../../plugin/internal/source/prunesPluginSourceDirectory";
import { resolveSourceBuildCachePaths } from "../../../plugin/internal/source/resolveSourceBuildCachePaths";
import type { ITtscCompilerTransformation } from "../../../structures/ITtscCompilerTransformation";
import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import type { ITtscProjectInputSnapshot } from "../../../structures/internal/ITtscProjectInputSnapshot";
import type { TtscBuildOptions } from "../../../structures/internal/TtscBuildOptions";
import { isMissingPathError } from "../../../system/path/isMissingPathError";
import { attemptEach } from "../../../system/process/attemptEach";
import { resolveSingleFileOutput } from "../resolveSingleFileOutput";
import { CompilerTrackedFilesIndex } from "./CompilerTrackedFilesIndex";
import { DescriptorInputWatch } from "./DescriptorInputWatch";
import { DirectoryReadings } from "./DirectoryReadings";
import type { DirectoryWatcher } from "./DirectoryWatcher";
import { EditedOutsideProgram } from "./EditedOutsideProgram";
import type { FilesystemWatch } from "./FilesystemWatch";
import { FseventsStreams } from "./FseventsStreams";
import { IncludedDirectories } from "./IncludedDirectories";
import { InstalledNames } from "./InstalledNames";
import { LocalEntryTimes } from "./LocalEntryTimes";
import { MemberLinkWatch } from "./MemberLinkWatch";
import { PlaceWatch } from "./PlaceWatch";
import { ProjectInputDeclarationIndex } from "./ProjectInputDeclarationIndex";
import { ProjectInputWatchRules } from "./ProjectInputWatchRules";
import { SilentImportScan } from "./SilentImportScan";
import { StoredNames } from "./StoredNames";
import { UnresolvedImportWatch } from "./UnresolvedImportWatch";
import { WatchFileSnapshot } from "./WatchFileSnapshot";
import { WatchIdle } from "./WatchIdle";
import type { WatchInputChange } from "./WatchInputChange";
import { WatchLinkIndex } from "./WatchLinkIndex";
import { WatchListingOwners } from "./WatchListingOwners";
import type { WatchMembershipAnswer } from "./WatchMembershipAnswer";
import { WatchPaths } from "./WatchPaths";
import { closeWatchers } from "./closeWatchers";
import { collectTopologyDirectories } from "./collectTopologyDirectories";
import { compilerMayReadName } from "./compilerMayReadName";
import { directoryIdentity } from "./directoryIdentity";
import { foldReloadDirectoryEntries } from "./foldReloadDirectoryEntries";
import { hasWatchMemberAliases } from "./hasWatchMemberAliases";
import { inspectCreatedDirectory } from "./inspectCreatedDirectory";
import { listCompilerInputs } from "./listCompilerInputs";
import { listCompilerInputsInWorker } from "./listCompilerInputsInWorker";
import { literalGlobRoot } from "./literalGlobRoot";
import { locateUnresolvedImportsInWorker } from "./locateUnresolvedImportsInWorker";
import { matchesGlobSegment } from "./matchesGlobSegment";
import {
  changedBeforeRead,
  planCompilerDirectoryWatchEvent,
} from "./planCompilerDirectoryWatchEvent";
import { projectInputActiveWatchDirectories } from "./projectInputActiveWatchDirectories";
import { projectInputAvailableWatchDirectory } from "./projectInputAvailableWatchDirectory";
import { projectInputCompilerOutputContains } from "./projectInputCompilerOutputContains";
import { projectInputEventShouldNotify } from "./projectInputEventShouldNotify";
import { projectInputMatchHolders } from "./projectInputMatchHolders";
import { projectInputMembershipInvalidatesProgram } from "./projectInputMembershipInvalidatesProgram";
import { projectInputReloadEventShouldNotify } from "./projectInputReloadEventShouldNotify";
import { projectInputReplacementStrandsWatchers } from "./projectInputReplacementStrandsWatchers";
import { projectInputTopologyMayAffect } from "./projectInputTopologyMayAffect";
import {
  type CreatedDirectory,
  readCreatedDirectory,
} from "./readCreatedDirectory";
import { readReferencedProjects } from "./readReferencedProjects";
import { registeredDirectoriesMayHoldInputs } from "./registeredDirectoriesMayHoldInputs";
import { reloadDirectoryEntryCounts } from "./reloadDirectoryEntryCounts";
import { reloadInputsForFailedTopologyRefresh } from "./reloadInputsForFailedTopologyRefresh";
import { reportedLookups } from "./reportedLookups";
import { retainWatchRetries } from "./retainWatchRetries";
import { secondSourceMembers } from "./secondSourceMembers";
import { syncWatchers } from "./syncWatchers";
import { unresolvedImportPlaces } from "./unresolvedImportPlaces";
import { watchDirectory } from "./watchDirectory";
import { watchFilesystem } from "./watchFilesystem";
import { watchMembershipReadCovers } from "./watchMembershipReadCovers";
import { watchMembershipReadStart } from "./watchMembershipReadStart";

/**
 * Keeps the launcher watch set aligned with the compiler's current program.
 *
 * The default compiler-input reader uses TypeScript-Go's `--listFilesOnly`
 * output for source and declaration membership. An explicit reader supplies the
 * same absolute-path membership and failure contract for each resolved project.
 * Configuration files, project-reference roots, output inference and native
 * filesystem identity remain this topology's responsibility. Response frames
 * are observed once per project refresh at its compiler cwd; that option view
 * serves all project-output queries while the original argv reaches compiler
 * membership. A second observation rejects response changes across membership
 * resolution. Response files join the config reload set; these observations do
 * not pin files or detect a change restored in between.
 *
 * Every member is heard through the watcher of its directory
 * (samchon/ttsc#2268). A watcher can go deaf without an error: at a link, whose
 * target belongs to another directory, or once a different directory stands at
 * its path. Links therefore have watchers of their own, and an event naming a
 * watched directory compares it with the one its watcher was opened on
 * (samchon/ttsc#2230, samchon/ttsc#2233). A backend that may have lost events
 * says so without a name, and the topology compares what it watches with what
 * it last read (`recoverLostNames`).
 *
 * A project rule watches the inputs it declared. A compiler watch stays open
 * beside it for sources that can still join the Program (#3448). After opening
 * watches on an incoming tree, the topology checks the tree once more. A
 * directory found only then gets its watch before its entries are read
 * (#3449).
 *
 * `TTSC_WATCH_DEBUG_INPUTS` reports every directory watch it opens, loses or is
 * refused, every event as the system told it and again when it is decided, what
 * the search after lost names compared and found, the observed population
 * deltas, the reload decision and every compiler listing it starts. These
 * diagnostics reuse the decision's existing inputs; they perform no extra
 * filesystem observations.
 *
 * @evidence contracts/common.md#principled-implementation The compiler-input operation's membership, published rule inputs and actual content fingerprints qualify notifications; its native default obtains the real compiler list. Post-registration reconciliation compares baselines to recover observed handoff changes, not an atomic guarantee against every transient mutation. Explicit operations preserve native defaults without replacing global filesystem or compiler methods. Project-input attribution: Observed member deltas establish attribution; stale selected names cannot override them, while directory names retain supported population causality and unrelated multiple members remain unnamed.
 * @evidence contracts/common.md#clear-and-simple-design Compiler, plugin and project-input watch populations keep their own baselines and callbacks under one topology owner; small classifiers separate membership, selection and handle replacement. Distinct operations own directory subscriptions, file subscriptions, immediate reload-directory reads, compiler membership with its background form, each decision's case-policy observations and tracked-file snapshots; existing callers need no new argument. Project-input attribution: One private reconciliation separates member deltas from immediate resolution-directory digests before choosing a supported event name or an observed single member.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Supported native backends and explicit gap/replacement ownership replace foreign watcher patching; failed observation is reported rather than represented as complete coverage. The constructor manufactures no observations and bypasses no input or content proof; supplied operations retain the existing callback and result contracts. Project-input attribution: Native event names do not manufacture a delta; the current and previous physical membership identify already observed names without filename or fixture exceptions.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain membership authority, plugin fingerprinting, publication races, physical registration and public lifecycle operations following the documentation skill. Parameters identify each supplied operation and native default beside the constructor. Project-input attribution: Native paragraphs explain stale attention, directory causality, accompanying resolution digests and unselected immediate entries.
 * @evidence contracts/portability.md#os-neutral-implementation Native paths use Node APIs and registration uses realpath; compiler/plugin maps preserve lexical aliases and fold only measured insensitive ASCII components. Project inputs use physical identities, while unknown/native Unicode relations remain conservative event candidates rather than identity proof. Registration paths and read options are passed unchanged; compiler-input readers supply absolute membership paths without replacing the topology's native identity policy. Project-input attribution: The supplied filesystem identity transaction establishes selected names and ancestry without an OS-wide case assumption or lexical alias guess.
 *
 * @evidence contracts/performance.md#efficient-algorithms Identity-keyed maps separate membership, baselines and handle registries. Reconciliation delegates config discovery, native compiler listing, filesystem traversal, hashing and backend work. A candidate for selection reuse after membership changes reads the active reload files and compares their owners. Other directory refreshes visit those files even on failure and read bytes when metadata or owners move. A directory refresh uses one reload-file scan. An applied frozen report shares its rooted spellings by identity. Other reports compare ordered names. Stable reported membership and settled includes skip the directory snapshot. Changed-owner and notification lists and a reported-key set hold at most one entry per reload file. Moved owners share one watcher synchronization. The reload-file check starts no additional compiler listing. A watch that lost its names compares metadata on 32 lanes and reads only moved files on four (#2147). It keeps the compared stamps for its report only while diagnostics are asked for. Construction acquires no observation or handle. Attribution shares ancestor keys within a transaction. A scan indexes glob roots by parent once and sorts the counted entries in two disjoint groups only at those parents. Each group retains one digest.
 * @evidence contracts/performance.md#reuse-equivalent-work Current membership, content baselines and live registrations belong to one topology. Compiler-only membership deltas invalidate the Program with execution selection retained. Plugin publication can reuse a matching listing, and a completed build can supply its own Program files, including the root project's first membership. Notifications delivered in one poll iteration share reconciliation in the check phase. Consecutive unrelated project events share one matcher and identity transaction until a scan, callback, compiler event or batch boundary. A resident host's answer about the named paths replaces a listing, and a listing no host can replace runs on another thread (#2145).
 * @evidence contracts/performance.md#bound-retention-and-release-resources The topology owns its current and pending maps and live subscriptions. Each live registration checks its own handle and directory identities after setup. Its listeners retain no pass-wide plans. A change of member directories invalidates the ancestor index immediately. Each resolution replaces the compiler listing. Each failed replacement close queues one report until the next microtask or shutdown. Shutdown attempts every handle without awaiting backend closure. Retained snapshots remain until the facade is released.
 */
export class WatchTopology {
  private analysisOnly = false;
  private closed = false;
  /**
   * What failed or stayed unwatched since the last refresh began. What a
   * missing watch did not tell can be found by comparing (`compareInputs`). A
   * decision that failed leaves something only a refresh repairs, and it
   * outweighs a watch.
   */
  private missed: "decision" | "watch" | undefined = "decision";
  private readonly retirementFailures = new Set<() => void>();
  private readonly idle = new WatchIdle();
  /**
   * Directories a registration newly covered, by key, whose entries the next
   * post-registration reconciliation inspects (#2016).
   */
  private compilerPostRegistrationDirectories = new Map<string, string>();
  /**
   * The directory watchers before the first registration the pending
   * reconciliation covers, or undefined when none of them heard anything: a
   * build's first report replaces a root project nothing listed.
   */
  private compilerPostRegistrationHeard:
    | ReadonlyMap<string, unknown>
    | undefined;
  /**
   * A registration's directories whose inspection waits for the report that
   * re-resolves membership: before it, nothing knows the root project's
   * members, so every source of theirs would look new.
   */
  private awaitedRegistration:
    | {
        directories: Map<string, string>;
        heard: ReadonlyMap<string, unknown> | undefined;
      }
    | undefined;
  private compilerPostRegistrationReconciliationScheduled = false;
  private compilerPostRegistrationSkipUnobservedProjectInputWatchRoots = true;
  private compilerPostRegistrationReuseListings = true;
  /** Tracked files whose own watcher the pending reconciliation covers, by key. */
  private compilerPostRegistrationFiles = new Set<string>();
  /**
   * Whether membership re-resolution after a registration waits for a build's
   * report instead of a listing (#2016). A refresh made just before a build
   * registers its watchers before that build reads the directories, so the
   * build's Program already answers what a listing after registration would.
   * The report answers the root project; every other project keeps its listing
   * unless the registration's inspection found an entry its listing never read,
   * and any refresh that lists settles it too.
   */
  private membershipAwaitsReport = false;
  private directories = new Map<string, string>();
  private directoryWatchers = new Map<string, DirectoryWatcher>();

  /**
   * A live watch owns its directory identity. A plugin entry also needs its
   * parent's identity. No surviving watch keeps its siblings' paths (#3528).
   */
  private readonly watchedDirectories = new WeakMap<
    DirectoryWatcher,
    WatchedDirectory
  >();

  /**
   * The links a directory watcher stops at, and the tracked files that are
   * links, by key. `linkHolders` is the population the index was last trimmed
   * to.
   */
  private readonly links = new WatchLinkIndex(
    (location) => this.pathKey(location),
    (directory) => this.listDirectory(directory),
  );
  private readonly linkedFiles = new Map<string, string>();
  private linkHolders: ReadonlyMap<string, string> | undefined;

  /**
   * What the refresh in progress read of each directory, until its watches are
   * open and everything that asks for the entries is done.
   */
  private readings: DirectoryReadings | undefined;
  private extraInputs: readonly string[] = [];
  private workspaceEntries: {
    anchor: string;
    witness: [string, string];
  }[] = [];
  private workspaceCursor = 0;
  private cancelWorkspacePoll: (() => void) | undefined;

  /**
   * What each plugin input held when last observed, by path key: the digest a
   * plugin build keys it on (`pluginInputState`). A notification about an input
   * whose state did not move is not a plugin change.
   */
  private pluginInputStates = new Map<string, PluginInputState>();

  /**
   * The record store of the latest plugin load that reported the inputs, which
   * proves their states from the plugin cache's records (#1728). Absent before
   * a load reports one, or when it opened none; the states are read then.
   */
  private pluginInputIdentities: PluginContentIdentities.Store | undefined;

  /**
   * The plugin inputs notifications named since the last decision, by path key,
   * each with the locations noted for it (`notePluginNotification`).
   */
  private pendingPluginNotifications = new Map<string, Set<string>>();
  private pluginNotificationsScheduled = false;
  private pluginAliasRetry:
    | { aliases: Set<string>; immediate: NodeJS.Immediate }
    | undefined;
  private extraWatchers = new Map<string, DirectoryWatcher>();

  /** The plugin inputs whose directories the last sync already watched. */
  private watchedExtraInputs = new Set<string>();
  private compilerFileSnapshots = new Map<string, WatchFileSnapshot.Stamp>();

  /**
   * The last compiler listing of each project the topology resolved, by its
   * config path, with the arguments it was asked under (`listingQuestion`). A
   * change of plugin inputs reuses it (samchon/ttsc#1741).
   */
  private compilerListings = new Map<string, CompilerListing>();
  private readonly listingOwners = new WatchListingOwners();
  private compilerMembershipReadSince = watchMembershipReadStart(
    this.compilerListings,
  );
  /** The last resolved topology, with the selection and membership behind it. */
  private resolved: ResolvedWatchTopology | undefined;

  /**
   * Notifications the current poll iteration delivered, decided together in the
   * check phase (`deferNotification`). The first one schedules the decision.
   */
  private pendingNotifications = new Map<string, PendingNotification>();
  private files = new Map<string, string>();

  /**
   * Watched locations that lost the names of what changed below them, by key,
   * for the scan that recovers them (`recoverLostNames`).
   */
  private lostNames = new Map<string, string>();
  private lostNamesScan: Promise<void> | undefined;
  /** Each is called once the scan that takes the present names has ended. */
  private readonly scanWaiters: (() => void)[] = [];
  /** The directories the compiler lane wants a watch of, open or not. */
  private wantedDirectories: ReadonlyMap<string, string> = new Map();

  /**
   * The watches the system ended, by lane and location, until an event, a build
   * or withdrawal. Each was opened again at once (`reopensEnded`), and one that
   * did not stay open is tried later (`reopenLater`).
   */
  private readonly endedWatches = {
    compiler: new Set<string>(),
    file: new Set<string>(),
    plugin: new Set<string>(),
    "project-input": new Set<string>(),
  };

  /** The attempts to open what is still closed, while there is any. */
  private reopening: Reopening | undefined;

  /**
   * What is looked at once more on a network drive, by lane and location
   * (`lookAgain`): with the running timer, and with the one after it.
   */
  private looks = new Map<string, () => void>();
  private laterLooks = new Map<string, () => void>();
  private looksTimer: { cancel: () => void; startedAt: number } | undefined;

  /**
   * The times of entries by this clock. Whatever is compared with the start of
   * a read comes from here, since the clock of a network drive can be behind.
   */
  private readonly entryTimes = new LocalEntryTimes(
    (directory) => this.backend.network?.(directory) === true,
    undefined,
    () => this.readServerClock(),
  );

  /** Plugin inputs on a network drive that an event named just now, by key. */
  private readonly doubtedPlugins = new Set<string>();

  /**
   * Directory events whose effect on membership is still to be settled, with
   * the time each arrived (`requestMembership`).
   */
  private membershipRequests: (DirectoryRefresh & { at: number })[] = [];
  private membershipSettlement: Promise<void> | undefined;

  /**
   * The state of each path already reported as one that moves membership, by
   * key, until a report or listing answers root membership. Backends deliver
   * one creation in several batches, and the later ones add nothing.
   */
  private announcedCandidates = new Map<string, string>();

  /**
   * Existing files outside the Program whose content changed since the last
   * membership, by key. One moves no membership by itself, but a build that was
   * running meanwhile may have read it as a member before the edit.
   */
  private editedOutside = new EditedOutsideProgram();

  /** Whether the last build ended without reporting the membership it read. */
  private unreportedBuild = false;

  /**
   * Whether a build whose report answers a pending root project runs or was
   * asked for. Without one, nothing else will read what an event named.
   */
  private reportExpected = false;
  /** Whether an event waited for the expected report of a pending root. */
  private heardWhilePending = false;
  /**
   * What each path an event named held when it was last heard while the root
   * project was pending. A build that writes the same bytes on every run would
   * otherwise start itself again for as long as it fails.
   */
  private readonly pendingStates = new Map<string, string>();
  /**
   * The keys of the directories watched only because no listing names the
   * members of the root project, once that happened.
   */
  private unlistedDirectories: Set<string> | undefined;
  /**
   * The roots the configs declare by name, each with what it last held
   * (`rootState`): all of them while no listing names the members of the root
   * project, and afterwards those no member tells of.
   */
  private readonly pendingRoots: PlaceWatch<{ path: string; state: string }>;

  /** The listings of the refresh in progress, by question, when run ahead. */
  private backgroundListings:
    | ReadonlyMap<string, BackgroundListing>
    | undefined;

  /**
   * The current decision's directory case-policy observations, which every
   * identity context the decision creates shares (samchon/ttsc#1742).
   */
  private caseObservations!: ReturnType<
    typeof createCaseSensitivityObservations
  >;
  private lexicalIdentities!: ProjectInputPathIdentityContext;
  /**
   * The case policy of each directory above a current member, kept across
   * decisions. A policy changes only while its directory is empty, and a
   * directory above a surviving member never was, unless the directory itself
   * was replaced (`forgetHeldDirectories`).
   */
  private readonly heldCases = new Map<string, boolean>();

  /** What the disk calls the entries it was seen to name otherwise. */
  private readonly storedNames = new StoredNames((directory) =>
    this.snapshots.readEntries === undefined
      ? fs.readdirSync(directory)
      : this.snapshots.readEntries(directory).map(({ name }) => name),
  );
  private heldDirectories:
    | { holders: ReadonlySet<string>; paths: ReadonlySet<string> }
    | undefined;
  /**
   * Whether a directory above a member may have been replaced since the
   * topology was resolved, so its keys have to be taken from disk again.
   */
  private rekeyTopology = false;
  /** Lazily created strict physical identity context shared within one decision. */
  private physicalIdentities: ProjectInputPathIdentityContext | undefined;
  private fileWatchers = new Map<string, DirectoryWatcher>();

  /**
   * The watches that hear an edit before the event streams of macOS deliver it
   * (`hearEditsEarly`), by key, with what opens them, and the directories of
   * the topology they were last derived from.
   */
  private readonly earlyWatchers = new Map<string, DirectoryWatcher>();
  private openEarlyWatch: FilesystemWatch | undefined;
  private earlyDirectories:
    | {
        directories: ReadonlyMap<string, string>;
        topology: ResolvedWatchTopology;
      }
    | undefined;
  private fixedOutputFiles = new Map<string, string>();
  private observedDirectories = new Map<string, string>();
  /**
   * Whether the watches of the plugin inputs still stand as the last sync left
   * them, so a report asks no directory again (samchon/ttsc#2702).
   */
  private pluginDirectoriesSettled = false;
  /**
   * Whether a package may have to be released that the last report did not
   * decide: a directory was observed since, or changed while the build ran. One
   * an installed declaration names is decided. If an edit of that declaration
   * drops the name and moves no member, its watches stay until the membership
   * moves, which costs less than reading every declaration for each report.
   */
  private releasePending = false;
  /**
   * The directories the configs' `include` patterns reach, by key, except those
   * a recursive watch of a project hears (samchon/ttsc#2615). A change replaces
   * the map.
   */
  private includedDirectories: ReadonlyMap<string, string> = new Map();
  /** Where the patterns reach, and the topology it was last applied to. */
  private included:
    | { roots: IncludedDirectories; topology: ResolvedWatchTopology }
    | undefined;
  /**
   * The directories no other one's watcher hears, of the population they were
   * found in. Containment compares path keys, which the same population fixes,
   * and links, whose movement drops this (`settleLinks`).
   */
  private outermost:
    | {
        desired: Map<string, string>;
        included: ReadonlyMap<string, string>;
        keys: Set<string>;
        population: string;
        source?: ReadonlyMap<string, string>;
      }
    | undefined;
  private outputFiles = new Map<string, string>();
  private ownWrites: { lexical: readonly string[]; root: string } | undefined;
  private outputs = new Map<string, string>();
  private memberAncestorKeys: ReadonlySet<string> | undefined;
  /** What `secondSourceMembers` selected of a membership. */
  private secondSource:
    | {
        files: ReadonlyMap<string, string>;
        members: ReadonlyMap<string, string>;
      }
    | undefined;
  private trackedIndex:
    | {
        files: ReadonlyMap<string, string>;
        index: CompilerTrackedFilesIndex.Index;
      }
    | undefined;
  private projectInputFingerprints = new Map<string, ProjectInputFingerprint>();

  /**
   * When each matched project-input file's fingerprint was last known current,
   * by match key: a time at or after the read behind it.
   */
  private projectInputReadAt = new Map<string, number>();

  /**
   * The metadata and physical owner each matched project-input file had when
   * its fingerprint was taken, by match key; a named notification re-reads only
   * the files whose metadata moved (samchon/ttsc#1748).
   */
  private projectInputFileSnapshots = new Map<
    string,
    WatchFileSnapshot.Stamp
  >();
  private projectInputMatches = new Map<string, string>();
  private projectInputIndex: ProjectInputDeclarationIndex | undefined;
  /** Whether {@link projectInputIndex} holds the current declarations. */
  private projectInputIndexCurrent = false;

  /**
   * The match key each exact declaration last produced, by declaration key, and
   * how many declarations produce each key, so an event can decide the few it
   * concerns and leave every other match as it was (#2148).
   */
  private projectInputMatchKeys = new Map<string, string>();
  private projectInputMatchHolders = new Map<string, Set<string>>();

  /** The outputs the matches still stand on, after a scan of them failed. */
  private unreconciledOutputs: CompilerOutputs | undefined;

  /** Where each exact declaration was last observed, by declaration key. */
  private projectInputWatchPlans = new Map<string, ProjectInputWatchPlan>();
  private readonly declarationSpellings = new Map<string, string[]>();
  private projectInputEntries: ReloadDirectoryEntries | undefined;
  private projectInputGlobKeys = new Set<string>();
  private projectInputs: ITtscProjectInputSnapshot = {
    files: [],
    globs: [],
    reloadDirectories: [],
    reloadFiles: [],
    root: "",
  };
  private declaredProjectInputs: ITtscProjectInputSnapshot = {
    files: [],
    globs: [],
    reloadDirectories: [],
    reloadFiles: [],
    root: "",
  };
  private projectInputRecoveryScheduled = false;
  private projectInputWatchersReady = false;
  private projectInputPostRegistrationReconciliationScheduled = false;
  private projectInputRejectedWatchRoots = new Set<string>();
  /**
   * Those of the rejected roots whose watch ended after it was open. They stay
   * rejected until `reopenLater` or a build asks for them again. A drive that
   * ends every watch would otherwise have them opened without a pause
   * (samchon/ttsc#3717).
   */
  private readonly projectInputEndedWatchRoots = new Set<string>();
  private projectInputRequiredWatchRoots = new Map<string, string>();
  private projectInputUnobservedWatchRoots = new Map<string, string>();
  private projectInputWatchRoots = new Map<string, string>();
  private projectInputWatchers = new Map<string, DirectoryWatcher>();
  private projectInputLinkWatchers = new Map<string, DirectoryWatcher>();
  private projectInputEntryWatchers = new Map<string, DirectoryWatcher>();
  private projectInputEntryCoverage = new Map<string, string>();
  private readonly projectInputOutputs: Parameters<
    typeof projectInputCompilerOutputContains
  >[0]["cache"] = new WeakMap();
  private reloadFiles = new Map<string, string>();

  /**
   * One delivery awaiting the other watch lane per compiler reload file. On
   * macOS the recursive project notification can arrive after the reload
   * started by the file watcher. Project-only inputs have no such counterpart
   * and their paths can turn over without bound.
   */
  private readonly announcedConfigStates = new Map<
    string,
    { lane: "compiler" | "project"; state: string }
  >();

  /** The places where the last build's unresolved imports would appear. */
  private readonly unresolvedImports: UnresolvedImportWatch;

  /** The imports without declarations that no diagnostic names. */
  private readonly silentImports = new SilentImportScan();

  /** What the last build reported, until the silent imports join it. */
  private reportedImports: string | undefined;

  /** What the last build reported, for the question to the compiler. */
  private unresolvedReport = "";

  /** Whether that report failed before its places could be asked for. */
  private importsUnread = false;

  /** When the build that reported the members last began. */
  private reportStartedAt: number | undefined;

  /** The packages the installed members can look for. */
  private readonly installedNames = new InstalledNames();

  /** The links the Program's members were found through. */
  private readonly memberLinks: MemberLinkWatch;

  /** The files that decided the plugin descriptors of the last load. */
  private readonly descriptorInputs: DescriptorInputWatch;

  /**
   * Every owner of places outside the watched directories. What asks for all of
   * them asks this list, so none is left out of one question
   * (samchon/ttsc#3642).
   */
  private readonly placeOwners: readonly PlaceOwner[];
  private readonly inspectDirectory: typeof inspectCreatedDirectory;

  /**
   * What opens every watch. The system calls the listeners, so each of them is
   * an `attempt`. An event that is lost there can name a config or a plugin
   * source as well as a member, so its loss reloads all of them
   * (samchon/ttsc#3978).
   */
  private readonly openDirectoryWatch: typeof watchDirectory;
  private readonly openFileWatch: FilesystemWatch;

  /**
   * A report whose members' links wait to be followed
   * (`followReportedMembers`), with the start of the earliest build among
   * them.
   */
  private unfollowed:
    | { readings: DirectoryReadings; release: boolean; since: number }
    | undefined;

  /** Whether this watch tells what it hears and decides. */
  private readonly debugs: boolean;

  /**
   * @param options What to watch.
   * @param callbacks What to tell about it.
   * @param openDirectoryWatch The backend every directory watch goes through:
   *   `watchDirectory`, which chooses the platform's, unless the caller
   *   observes the watch set through another.
   * @param openFileWatch The watches of single files, and of plugin directories
   *   whose names are read as bytes, use this owned observer; `watchFilesystem`
   *   by default.
   * @param readDirectory Plugin-source enumeration, declared-glob walks,
   *   immediate reload-directory fingerprints and what a refresh lists while it
   *   registers use this reader; native readdirSync by default.
   * @param getCompilerInputs Read each resolved project's absolute compiler
   *   membership; the default invokes the native compiler. Readers throw
   *   listing failures and retain ownership of their returned array, which this
   *   topology does not mutate.
   * @param observeCaseSensitivity Create one decision's directory case-policy
   *   observations; the default asks the native filesystem.
   * @param snapshots Reads of tracked files and compiler directory entries
   *   during registration, arrival and recovery. Defaults to native reads.
   * @param getCompilerInputsInBackground The listing a directory event needs
   *   when `onMembershipCandidates` cannot answer it; the default runs the
   *   native compiler on a thread of its own.
   * @param locateUnresolvedImports Where the compiler looked for the imports a
   *   build left unresolved, asked when `onUnresolvedLookups` cannot tell; the
   *   default runs the compiler on a thread of its own.
   * @param backend Whose rules the opened watches follow: what a recursive one
   *   hears, which names arrive and what is lost without notice. It says
   *   nothing about paths, which follow the filesystem of this process.
   * @param later Run something once after a delay in milliseconds and return
   *   its cancellation; a timer that keeps no process alive by default. The
   *   workspace metadata, closed watches and network drives wait for it.
   */
  public constructor(
    private readonly options: WatchTopologyOptions,
    private readonly callbacks: WatchTopologyCallbacks,
    openDirectoryWatch: typeof watchDirectory = watchDirectory,
    openFileWatch: FilesystemWatch = watchFilesystem,
    private readonly readDirectory: typeof fs.readdirSync = fs.readdirSync,
    private readonly getCompilerInputs: typeof listCompilerInputs = listCompilerInputs,
    private readonly observeCaseSensitivity: typeof createCaseSensitivityObservations = createCaseSensitivityObservations,
    private readonly snapshots: WatchTopologySnapshots = WatchFileSnapshot,
    private readonly getCompilerInputsInBackground: typeof listCompilerInputsInWorker = listCompilerInputsInWorker,
    locateUnresolvedImports: typeof locateUnresolvedImportsInWorker = locateUnresolvedImportsInWorker,
    private readonly backend: WatchBackend = NATIVE_BACKEND,
    private readonly later: typeof afterDelay = afterDelay,
  ) {
    this.debugs = Boolean(
      options.env?.TTSC_WATCH_DEBUG_INPUTS ??
      process.env.TTSC_WATCH_DEBUG_INPUTS,
    );
    this.openDirectoryWatch = (location, recursive, listener) =>
      this.hearFailures(
        location,
        openDirectoryWatch(location, recursive, (event, filename, gap) =>
          this.attempt(() => listener(event, filename, gap), location, true),
        ),
      );
    // Text stands for both kinds of names. Nothing here looks at one.
    this.openFileWatch = ((
      location: fs.PathLike,
      options: { persistent: true },
      listener: (event: string, filename: string | null) => void,
    ) => {
      const place = String(location);
      return this.hearFailures(
        place,
        openFileWatch(location, options, (event, filename) =>
          this.attempt(() => listener(event, filename), place, true),
        ),
      );
    }) as FilesystemWatch;
    this.beginLexicalTransaction();
    const read = snapshots.readEntries;
    this.inspectDirectory =
      read === undefined
        ? inspectCreatedDirectory
        : (directory, extensions, mapped) =>
            inspectCreatedDirectory(directory, extensions, mapped, read);
    const placesFailed = (error: unknown, cause?: "watch"): void => {
      this.reopenLater();
      this.lose(
        this.options.tsconfig ?? this.options.cwd,
        error,
        undefined,
        cause,
      );
    };
    this.memberLinks = new MemberLinkWatch({
      hears: () => this.heardBy(this.directoryWatchers),
      // Decided as an event of the package's own directory, which it may be.
      onArrived: (location) =>
        this.deferNotification({
          changed: location,
          gap: false,
          lane: "compiler",
          location: path.dirname(location),
          rename: true,
        }),
      onError: placesFailed,
      ...this.networkLooks("links"),
      onMoved: (links) => {
        this.callbacks.onInputChange({ invalidate: true, kind: "compiler" });
        // A member named through the link lies in another directory now.
        for (const link of links) this.links.doubt(link);
        this.renewReplacedDirectories(links);
      },
      onStanding: (directories) => this.watchBelow(directories),
      openDirectoryWatch: this.openDirectoryWatch,
      times: this.entryTimes,
    });
    this.pendingRoots = new PlaceWatch({
      hears: () => this.heardBy(this.directoryWatchers),
      // Asked otherwise only within a refresh, whose observations stand.
      onDue: () => this.beginLexicalTransaction(),
      moved: ({ path: location, state }) => this.rootState(location) !== state,
      onError: placesFailed,
      ...this.networkLooks("roots"),
      onMoved: (places) => {
        if (!this.rootListingPending()) {
          // Decided as an event of the directory that holds it.
          for (const place of places)
            this.deferNotification({
              changed: place.path,
              gap: false,
              lane: "compiler",
              location: path.dirname(place.path),
              rename: true,
            });
        } else {
          const moved = places.filter((place) =>
            this.movesPendingRoot(place.path),
          );
          // A directory that appeared is walked once the next build fails too.
          this.forgetUnlistedDirectories();
          if (moved.length !== 0)
            if (this.reportExpected) this.heardWhilePending = true;
            else
              this.requestPendingReport(
                moved.length === 1 ? moved[0]!.path : undefined,
              );
        }
        return places.map((place) => ({
          path: place.path,
          state: this.rootState(place.path),
        }));
      },
      openDirectoryWatch: this.openDirectoryWatch,
    });
    this.unresolvedImports = new UnresolvedImportWatch({
      hears: () => {
        this.beginLexicalTransaction();
        return this.heardBy(this.directoryWatchers);
      },
      holds: (file) => this.files.has(this.pathKey(file)),
      locate: async () => {
        const selected = resolveWatchProjects(
          this.options,
          this.lexicalIdentities,
        );
        const project = selected.projects[0]!;
        const since = Date.now();
        // A host that holds the Program knows it without a second compiler
        // beside it (samchon/ttsc#2895).
        const report = this.unresolvedReport;
        const startedAt = this.reportStartedAt;
        // The bridge gets missing path references from diagnostics. When a
        // check is skipped, the source itself names the missing files (#3558).
        const references = this.silentImports.referenceFiles.map((file) => ({
          kind: "file" as const,
          path: file,
        }));
        const placesIn = (lines: readonly string[]) =>
          unresolvedImportPlaces(
            lines,
            project.root,
            since,
            undefined,
            undefined,
            this.entryTimes,
          );
        const held = await this.callbacks.onUnresolvedLookups?.();
        if (held !== undefined)
          return {
            files: held.files.map((file) => path.resolve(file)),
            places: [...references, ...placesIn(held.lines)],
          };
        // Read before the listing runs, as near to the build as it can be.
        const reported = reportedLookups(report);
        const listed = await locateUnresolvedImports(
          project,
          selected.options,
          startedAt === undefined ? undefined : { report, startedAt },
        );
        return {
          files: [
            ...listed.files,
            ...reported.files.filter(
              (file) => WatchFileSnapshot.stat(file) === undefined,
            ),
          ],
          places: [
            ...references,
            ...listed.places,
            ...placesIn(reported.lines),
          ],
        };
      },
      inspect: (directory) =>
        this.inspectDirectory(
          directory,
          this.trackedFilesIndex().extensions,
          this.resolved?.mapped,
        ),
      onAppear: (location, arrived, alone) => {
        if (this.noteArrivals(arrived) && alone) return;
        this.callbacks.onInputChange({
          invalidate: true,
          kind: "compiler",
          ...(location === undefined ? {} : { path: location }),
        });
      },
      onError: placesFailed,
      ...this.networkLooks("imports"),
      openDirectoryWatch: this.openDirectoryWatch,
    });
    this.descriptorInputs = new DescriptorInputWatch({
      changedSince: (location, since) => {
        const changedAt = this.entryChangedAt(location);
        return changedAt !== undefined && !changedBeforeRead(changedAt, since);
      },
      hears: () => this.heardBy(this.directoryWatchers),
      onChange: (location) =>
        this.reportLoadInput(
          { kind: "config", path: location },
          location,
          this.ownEntryTime(location),
        ),
      onDue: () => this.beginLexicalTransaction(),
      onError: placesFailed,
      ...this.networkLooks("descriptors"),
      openDirectoryWatch: this.openDirectoryWatch,
    });
    this.placeOwners = [
      this.memberLinks,
      this.pendingRoots,
      this.unresolvedImports,
      this.descriptorInputs,
    ];
  }

  /**
   * Hear edits of tracked files through a second source on macOS, before the
   * event streams deliver them. Call it before the first refresh.
   *
   * The `fsevents` binding holds the first change after a pause back for 100
   * ms. Node's own watch of a directory asks for 50 ms and for the first change
   * at once (`kFSEventStreamCreateFlagNoDefer`), so a build starts as early as
   * with one watch per file (samchon/ttsc#2934). The streams stay the source of
   * truth: this one opens after the refresh that named the members, tells no
   * losses and reports no failure. What it misses costs only the delay. The
   * stream finds a change it already told in the file's stamp, so the change is
   * reported once.
   *
   * Without the binding the directories are watched through Node already, and
   * the project's own files have watches of their own (`watchedFiles`). Other
   * systems deliver at once. So nothing is opened there.
   *
   * @param open Opens each recursive watch; the watches of this thread by
   *   default.
   * @evidence contracts/common.md#principled-implementation Both sources decide a file from the same stamp, so whichever hears first reports it and the other finds nothing moved.
   * @evidence contracts/common.md#clear-and-simple-design The caller that watches for a user turns the source on; a topology without the call hears exactly its registered watches.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Its events are hints about tracked files that are compared with the disk, never proof of an edit or of coverage.
   * @evidence contracts/common.md#meaningful-documentation The prose names both latencies, what a loss costs and where nothing opens.
   * @evidence contracts/portability.md#os-neutral-implementation The backend decides whether its streams hold changes back; Node's supported recursive watch supplies the second source.
   * @evidence contracts/performance.md#efficient-algorithms One recursive watch per project root and per outermost member directory outside them; an event of another file ends at one lookup.
   * @evidence contracts/performance.md#reuse-equivalent-work The directories are derived once per resolved topology, and libuv shares one stream among the watches of a thread.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The watches leave with their directories and close with the topology. A directory keeps no descriptor.
   */
  public hearEditsEarly(open: FilesystemWatch = watchFilesystem): void {
    this.openEarlyWatch = open;
  }

  /**
   * Take the imports the last build could not resolve, after its report was
   * applied. Their places are watched where no watcher of this topology hears
   * them (samchon/ttsc#2231). Imports the build left without declarations and
   * without a word are added from the sources (samchon/ttsc#2449).
   *
   * The sources are read once this returned: the build is reported complete
   * after it, and that report promises nothing about these places, which the
   * compiler names later still. `whenIdle` waits for all of it.
   *
   * @param imports Equal texts stand for equal imports (`unresolvedImportsOf`);
   *   empty for none.
   * @evidence contracts/common.md#principled-implementation The imports are compared together with the parsed config they were resolved under, since either moves where the compiler looks.
   * @evidence contracts/common.md#clear-and-simple-design One owner holds the places and their watchers; the topology supplies the project.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Module and type lookups remain the compiler's. An unchecked path directive names its own file candidates even when no diagnostic survives.
   * @evidence contracts/common.md#meaningful-documentation The prose states when to call it and the parameter what equality means.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The method passes text on.
   * @evidence contracts/performance.md#efficient-algorithms One visit per member, one comparison, and one background question when it differs, none of which the caller waits for.
   * @evidence contracts/performance.md#reuse-equivalent-work Unchanged imports under an unchanged config ask nothing, and reports of one turn share one visit.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Their watchers close once no import is unresolved, or with the topology.
   */
  public followUnresolvedImports(imports: string): void {
    if (this.closed) return;
    const scheduled = this.reportedImports !== undefined;
    this.reportedImports = imports;
    if (!scheduled) setImmediate(() => this.addSilentImports());
  }

  /** Ask for the places of the reported imports and of the silent ones. */
  private addSilentImports(): void {
    const imports = this.reportedImports;
    this.reportedImports = undefined;
    if (this.closed || imports === undefined) return;
    this.unresolvedReport = imports;
    try {
      const silent = this.silentImports.read(
        this.files,
        (key) => this.compilerFileSnapshots.get(key)?.fingerprint,
        (file) => this.resolved?.imports.unchecked(file) === true,
        this.resolved?.imports.redirected?.jsx,
        this.resolved?.imports.redirected,
      );
      const root = this.compilerListings.values().next().value;
      this.unresolvedImports.follow(
        imports === "" && silent === ""
          ? ""
          : [
              imports,
              this.silentImports.lookupKey,
              root?.selection ?? "",
              root?.question ?? "",
            ].join("\0"),
      );
      this.importsUnread = false;
    } catch (error) {
      this.importsUnread = true;
      this.lose(this.options.tsconfig ?? this.options.cwd, error);
    }
  }

  /**
   * Re-resolve compiler inputs and notify when the resolved topology changes,
   * including membership, output/configuration or analysis-mode changes. Errors
   * propagate to the caller; native watcher registration failures are reported
   * through onError while previous coverage remains live.
   *
   * Compiler-only membership changes invalidate the Program. Predicted
   * per-source output changes can accompany that transition. Changes to config
   * and response files, fixed outputs or analysis mode reload selection.
   *
   * A caller whose build just loaded the root project's Program passes that
   * build's reported membership as `programFiles`; the root project then needs
   * no listing of its own (#1865).
   *
   * A caller that starts a build right after this refresh, and reports that
   * build's membership, passes the `"reportFollows"` mode. Membership
   * re-resolution after this refresh's watcher registration then waits for that
   * report instead of listing the whole Program a second time (#2016), and a
   * root project nothing listed yet is not listed at all: the build's report
   * answers its first membership, as tsc's watch reads it from its first
   * Program. Until then, events below the root project wait for that report. A
   * build that completes without a report, such as one whose plugin failed to
   * prepare, leaves the caller to refresh without `programFiles`, which lists.
   * A build that throws passes the `"reportFailed"` mode, which lists only
   * while a registration still waits for a report or the root project was never
   * listed. Either way the next build reads whatever this one missed, so a root
   * project's first listing is its baseline, as the startup listing was, and
   * rebuilds nothing by itself, as tsc's watch starts no build after a failed
   * one until an input changes. Only a member changed since the refresh that
   * left the root waiting, which the build began after, rebuilds as its edit:
   * events below the root waited, so nothing else hears it.
   *
   * A report's `readSince` is a time at or before the build's first read, such
   * as when the caller's membership revision last moved. A member the report
   * adds in a directory no watcher heard rebuilds only when it changed at or
   * after that time, since an earlier edit is one the build read, and then as
   * an edit of that member, since the membership is the build's own; the
   * directories the report registers are inspected for an entry the build never
   * read in place of a second listing. Without it, every such member reloads
   * the Program and every registration lists.
   *
   * `startedAt` is when that build itself began, which can lie long after
   * `readSince`. A file the report adds was first read after it, so it alone
   * decides which added member changed after its read (samchon/ttsc#2305). It
   * says nothing about an entry a warm host was never told of, so `readSince`
   * still bounds what the membership covers.
   *
   * After a build and the listing behind it both fail, the root project stays
   * unlisted with no report coming. The next event that may move membership
   * then starts a build, as does one heard while the failed build ran
   * (samchon/ttsc#2304).
   *
   * @evidence contracts/common.md#principled-implementation The compiler-input operation defines membership and its native default reads the actual compiler list; new coverage is registered before stale coverage retires, and registration reconciliation compares against pre-registration baselines.
   * @evidence contracts/common.md#clear-and-simple-design One refresh delegates compiler population resolution, watcher synchronization and notification classification to separate private owners.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Predicted outputs never subtract from compiler-reported inputs; failed registration cannot claim complete replacement coverage.
   * @evidence contracts/common.md#meaningful-documentation Native prose states notification gating, thrown errors and registration error ownership following the documentation skill.
   * @evidence contracts/portability.md#os-neutral-implementation Compiler processes use explicit argv/env; native APIs own path grammar and backend differences. Lexical membership uses measured component case policy, keeping unknown names and symlink aliases distinct instead of folding all Windows paths.
   * @evidence contracts/performance.md#efficient-algorithms Project/reference configuration discovery, output inference and supplied/native compiler listing precede indexed comparisons. A changed compiler file set with stable selection pays two membership walks, sorts only added and removed paths, and checks the bytes and owners of reload files before reusing selection. That check starts no listing. Stable reports with settled includes copy no live directory registrations. An initial report inspects all relevant directories. Fixed output files scale with projects and inferred outputs with compiler inputs. Native path work, Windows outermost-directory selection (directory count times key length, #2013) and extra/project watcher reconciliation retain their delegated costs without a file-count or deadline cap.
   * @evidence contracts/performance.md#reuse-equivalent-work An identical frozen array can reuse native paths only while its rooted spellings belong to the current listing. Mutable arrays use snapshots. Matching build reports retain healthy project subscriptions. Registration failures and uncovered roots keep the retry path. New compiler files share up to four concurrent readers (#2118). Initial reports classify only edits after the read and preserve independent project baselines. Existing live watchers and unchanged fingerprints are reused by key; one fresh synchronous transaction shares parent case probes across membership, output and directory keys. Each refresh projects the root arguments once for all references. Reuse compares fresh response observations and override entries with the original listing request and checks the parsed config. Background results face the same comparison (#3492). Membership reads recheck response observations before publication. Registration microtasks coalesce gap work, and list again only when a newly covered directory holds a compiler-readable entry no read saw (#2016); a reporting build that follows a refresh re-resolves membership after its registration in place of a second listing, and answers a root project nothing listed in place of a startup listing. Under an unchanged selection the new topology is the previous one revised by the members that came or went (#2149), and a registration examines only the files it covered (#2150).
   * @evidence contracts/performance.md#bound-retention-and-release-resources Each project's latest listing retains native paths and fully rooted report spellings. A new root observation retires candidate announcements even when the same paths return. Current snapshots prune removed members. Synchronization closes obsolete handles except where failed registrations need their coverage. Populations have no size cap. Supplied callbacks can throw and close does not await backend completion.
   */
  public refresh(
    notify: boolean,
    programFiles?: readonly string[],
    mode?: "reportFailed" | "reportFollows",
    readSince?: number,
    startedAt?: number,
  ): void {
    this.reportExpected = mode === "reportFollows";
    if (mode === "reportFailed") {
      this.unreportedBuild = true;
      if (!this.membershipAwaitsReport && !this.rootListingPending()) return;
    }
    // Every lane a failure left incomplete is registered again below, and
    // whatever fails again says so. The answer to this refresh can end the loss
    // for the caller (`covered`), so a later one is new (samchon/ttsc#3979).
    this.missed = undefined;
    this.reopening?.told.clear();
    const register = (): void => {
      try {
        this.refreshCompilerInputs(notify, false, false, programFiles, {
          listPending: mode !== "reportFollows",
          readSince,
          reportFollows: mode === "reportFollows",
          startedAt,
        });
      } catch (error) {
        this.missed = "decision";
        throw error;
      }
    };
    // The listing failed too. What was heard while the build ran may be what
    // it needed, and no report will read it (samchon/ttsc#2304).
    const awaitProject = (): void => {
      if (this.reportExpected || !this.rootListingPending()) return;
      this.observeUnlistedProject();
      if (this.heardWhilePending) this.requestPendingReport();
    };
    // Why the listing failed is told first, whatever fails behind it
    // (samchon/ttsc#3980).
    attemptEach([register, awaitProject], (step) => step());
  }

  /**
   * Whether every wanted watch stands and nothing failed since the last refresh
   * began. A refresh registers again what an earlier failure left unwatched, so
   * an answer after one ends the loss that failure told (samchon/ttsc#3642).
   *
   * What changed while a watch was missing stays unheard. A caller that takes
   * this answer still has to read everything once more.
   */
  public get covered(): boolean {
    return (
      !this.closed &&
      this.missed === undefined &&
      this.projectInputWatchersReady &&
      this.placesStand()
    );
  }

  /** Whether every place outside the watched directories is known and heard. */
  private placesStand(): boolean {
    return (
      this.placesKnown() &&
      !this.placeOwners.some(({ incomplete }) => incomplete)
    );
  }

  /** Whether every place outside the watched directories is known. */
  private placesKnown(): boolean {
    return (
      !this.importsUnread &&
      !this.memberLinks.unknown &&
      !this.unresolvedImports.unknown
    );
  }

  /**
   * Compare every input with what this watch last read of it, and announce what
   * moved. The caller asks before a batch that starts while a watch is missing.
   * The batch then names every change, as if the watch had stood
   * (samchon/ttsc#3905).
   *
   * An edit that is written after the comparison passed its file is found when
   * the watch is opened again, as is one that a network drive still hides.
   *
   * A place outside the watched directories is compared by what stands there. A
   * drive that ends its watches therefore answers too (samchon/ttsc#3717).
   *
   * @returns Whether the comparison reached every input. A failed decision, a
   *   membership nothing listed yet or a place nobody knows leaves something
   *   open, and the batch has to read everything.
   * @evidence contracts/common.md#principled-implementation It asks the questions that lost names ask: the metadata and entries of every compiler directory, the fingerprints of the project inputs, the state of each plugin input and every place waited for. What moved is announced before the answer.
   * @evidence contracts/common.md#clear-and-simple-design Each lane keeps its one comparison. This operation starts them all and waits for them once.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failure during the comparison withdraws the answer. A missing watch stays missing for the batches after this one.
   * @evidence contracts/common.md#meaningful-documentation The prose states when to ask, what an edit during the comparison becomes and what leaves the answer open.
   * @evidence contracts/portability.md#os-neutral-implementation The wanted directories come from the registration, which knows whether one watch hears what lies deeper on this system.
   * @evidence contracts/performance.md#efficient-algorithms One pass over the metadata of the members, the entries of the wanted directories and the declared inputs. It reads only files whose metadata moved, where the batch would otherwise load the whole Program or start another host.
   * @evidence contracts/performance.md#reuse-equivalent-work A scan that waits already serves this question too, and each lane compares with its present baseline.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One waiter is kept until its scan ends, and closing ends the scan.
   */
  public async compareInputs(): Promise<boolean> {
    if (!this.comparable()) return false;
    const directories = [...this.wantedDirectories.values()];
    const scanned =
      directories.length === 0
        ? undefined
        : new Promise<void>((resolve) => this.scanWaiters.push(resolve));
    for (const directory of directories) this.recoverLostNames(directory);
    this.scheduleProjectInputPostRegistrationReconciliation();
    this.attempt(() => {
      for (const input of this.extraInputs) this.notePluginNotification(input);
      this.silentImports.manifestChanged();
      for (const places of this.placeOwners) {
        // Each compares its places first, whether or not a watch opens then.
        places.reopen();
        places.hear();
      }
    });
    await scanned;
    // The other lanes decide in the check phase.
    await new Promise<void>((resolve) => setImmediate(resolve));
    return this.comparable();
  }

  /** Whether a comparison can stand for everything a watch did not tell. */
  private comparable(): boolean {
    return (
      !this.closed &&
      this.missed !== "decision" &&
      !this.rootListingPending() &&
      this.placesKnown()
    );
  }

  /**
   * Tell a failure after which a change may stay unheard.
   *
   * @param cause Whether only a watch is missing.
   */
  private lose(
    location: string,
    error: unknown,
    reload?: true,
    cause: "decision" | "watch" = "decision",
  ): void {
    if (this.missed !== "decision") this.missed = cause;
    if (this.isNewLoss(`${location}\0${String(error)}`, reload))
      this.callbacks.onError(location, error, reload);
  }

  /**
   * Whether a loss was not told yet while closed watches are opened again. No
   * refresh began since it was told, so the former one still stands, and its
   * caller goes on reading everything. Told once more it would only repeat its
   * line (samchon/ttsc#3803).
   *
   * @param reload Whether the loss reaches what selects the execution. The
   *   former one does not cover that if it reached only sources.
   */
  private isNewLoss(loss: string, reload = false): boolean {
    const { reopening } = this;
    if (reopening === undefined) return true;
    const told = reopening.told.get(loss);
    if (told === true || told === reload) return false;
    reopening.told.set(loss, reload);
    return true;
  }

  /**
   * Decide something that a timer, a later turn or an event of the system asks
   * for. Nothing above catches what fails there, and a drive that is gone can
   * fail any lookup, so the failure is told as a loss instead of ending the
   * watch (samchon/ttsc#3803).
   *
   * @param reload Set where what stays unheard can change what a build runs
   *   with, such as a config or a plugin source.
   * @returns What it decided, or undefined after a failure.
   */
  private attempt<T>(
    decide: () => T,
    location: string = this.options.tsconfig ?? this.options.cwd,
    reload?: true,
  ): T | undefined {
    try {
      return decide();
    } catch (error) {
      if (!this.closed) this.lose(location, error, reload);
      return undefined;
    }
  }

  /** The same watch, whose failure is decided in an `attempt` too. */
  private hearFailures(
    location: string,
    watcher: DirectoryWatcher,
  ): DirectoryWatcher {
    return {
      close: () => watcher.close(),
      on: (event, listener) =>
        watcher.on(event, (error) =>
          this.attempt(() => listener(error), location, true),
        ),
    };
  }

  /**
   * Watch the root project's directories while nothing names its members.
   *
   * A backend that hears one directory at a time watches only those that hold a
   * member, so before a first membership it hears nothing below the project's
   * root. The directories the compiler's own wildcards pass over, hidden ones
   * and `node_modules`, stay unwatched. A file changed since the first build
   * was asked for was announced to nothing and counts as heard.
   *
   * No backend hears the sources a config declares outside the project, or in a
   * directory the walk passes over (samchon/ttsc#2454). Their directories are
   * walked too, and an entry of `files` or a directory that does not exist yet
   * is waited for.
   */
  private observeUnlistedProject(): void {
    if (this.unlistedDirectories !== undefined) {
      if (this.pendingRoots.incomplete) this.pendingRoots.settle();
      return;
    }
    this.unlistedDirectories = new Set();
    this.beginLexicalTransaction();
    const since = this.compilerListings.values().next().value?.pendingSince;
    const project = this.resolved?.members.projects[0]?.project;
    if (project === undefined) return;
    const extensions = this.trackedFilesIndex().extensions;
    const mapped = this.resolved?.mapped ?? [];
    const ownWrites = this.ownWriteDirectories();
    const hears = this.heardBy(this.directoryWatchers);
    const declared = compilerIncludeDirectories(
      project.configPaths,
      [],
      undefined,
      project.rootSelection,
    );
    const awaited = [...(declared?.files ?? [])];
    const flat = new Set<string>();
    let level = this.backend.platform === "win32" ? [] : [project.root];
    const includes = declared?.includes ?? [];
    const ends = (base: string) => declared?.flat.has(base) === true;
    // Whether the walk below goes from a directory into this one.
    const passes = (directory: string): boolean => {
      const name = path.basename(directory);
      return (
        !name.startsWith(".") &&
        name !== "node_modules" &&
        !this.isCompilerOutputDirectory(directory) &&
        !ownWrites.some((owned) =>
          WatchPaths.isPathWithin(owned, directory, this.lexicalIdentities),
        )
      );
    };
    const reaches = (root: string, base: string): boolean => {
      if (!WatchPaths.isPathWithin(root, base, this.lexicalIdentities))
        return false;
      for (
        let at = base;
        !WatchPaths.isPathWithin(at, root, this.lexicalIdentities);
        at = path.dirname(at)
      )
        if (!passes(at)) return false;
      return true;
    };
    // What these enter is entered below a flat base too.
    const entered = [
      ...level,
      ...includes.flatMap(({ base, recursive }) =>
        recursive && !ends(base) ? base : [],
      ),
    ];
    for (const { base, recursive } of includes) {
      if (hears(base)) continue;
      if (WatchPaths.isDirectory(base)) {
        level.push(base);
        // A literal entry such as `src/v1.0` can name a folder that another
        // pattern enters. None enters `.storybook` (samchon/ttsc#4052).
        if (
          (!recursive || ends(base)) &&
          // Nothing asks for a whole volume (samchon/ttsc#3471).
          (path.dirname(base) === base ||
            !entered.some((root) => reaches(root, base)))
        )
          flat.add(base);
      } else awaited.push(base);
    }
    this.pendingRoots.expect(
      awaited.map((location) => {
        const state = this.pendingState(location);
        const changedAt = this.entryChangedAt(location);
        if (
          since !== undefined &&
          changedAt !== undefined &&
          !changedBeforeRead(changedAt, since) &&
          this.movesPendingRoot(location)
        )
          this.heardWhilePending = true;
        return { path: location, state };
      }),
    );
    const walked = new Set<string>();
    while (level.length !== 0) {
      level = level.filter((directory) => {
        const known = walked.has(directory);
        walked.add(directory);
        return !known;
      });
      // Watched before it is read, so an entry is either read or announced.
      for (const directory of level) {
        const key = this.pathKey(directory);
        if (this.directories.has(key) || this.observedDirectories.has(key))
          continue;
        this.observeDirectory(key, directory);
        this.unlistedDirectories.add(key);
      }
      this.syncDirectoryWatchers();
      const next: string[] = [];
      for (const directory of level) {
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(directory, { withFileTypes: true });
        } catch {
          // One that vanished or cannot be read names nothing.
          continue;
        }
        for (const entry of entries) {
          const location = path.join(directory, entry.name);
          if (entry.isDirectory()) {
            if (!flat.has(directory) && passes(location)) next.push(location);
          } else if (
            since !== undefined &&
            compilerMayReadName(
              location,
              (extension) => extensions.has(extension),
              mapped,
            )
          ) {
            const changedAt = this.entryChangedAt(location);
            if (
              changedAt !== undefined &&
              !changedBeforeRead(changedAt, since) &&
              this.movesPendingRoot(location)
            )
              this.heardWhilePending = true;
          }
        }
      }
      level = next;
    }
    // The directories walked above hear some of these places already.
    this.pendingRoots.settle();
  }

  /** `WatchFileSnapshot.entryChangedAt` by the clock of this computer. */
  private entryChangedAt(location: string): number | undefined {
    return this.entryTimes.changedAt(location, this.ownEntryTime(location));
  }

  /** The same time as the drive of the entry tells it. */
  private ownEntryTime(location: string): number | undefined {
    return (this.snapshots.entryChangedAt ?? WatchFileSnapshot.entryChangedAt)(
      location,
    );
  }

  /** The same for what `location` leads to, from the topology's own readings. */
  private contentChangedAt(location: string): number | undefined {
    return this.entryTimes.changedAt(
      location,
      WatchFileSnapshot.changedAt(this.snapshots.stat(location)),
    );
  }

  /**
   * Whether a path an event named holds something else than when it was last
   * heard while the root project was pending. An unnamed change always may.
   */
  private movesPendingRoot(changed: string | undefined): boolean {
    if (changed === undefined) return true;
    const key = this.pathKey(changed);
    const state = this.pendingState(changed);
    if (this.pendingStates.get(key) === state) return false;
    this.pendingStates.set(key, state);
    return true;
  }

  /** What a path holds, as far as a pending root project can tell. */
  private pendingState(location: string): string {
    return WatchPaths.isDirectory(location)
      ? "directory"
      : this.snapshots.read(location).fingerprint;
  }

  /**
   * What a root a config declares is compared by. Once the members are known,
   * their own snapshots tell an edit, so only its presence and, for a
   * directory, which one stands there count.
   */
  private rootState(location: string): string {
    if (this.rootListingPending()) return this.pendingState(location);
    if (WatchPaths.isDirectory(location))
      return `directory\0${directoryIdentity(location) ?? ""}`;
    return fs.existsSync(location) ? "file" : "";
  }

  /**
   * Watch where the configs' `include` patterns reach, once per config, and
   * wait for the roots that are missing (samchon/ttsc#2615). It replaces what
   * `observeUnlistedProject` watched before the members were known.
   *
   * @param rescan Whether an incomplete arrival invalidated the directory walk.
   * @returns The directories only this call covered, by key, for the
   *   registration's inspection.
   */
  private watchIncludedDirectories(rescan = false): Map<string, string> {
    const added = new Map<string, string>();
    const topology = this.resolved!;
    const last = rescan ? undefined : this.included;
    if (last?.topology === topology) {
      if (this.pendingRoots.incomplete) this.pendingRoots.settle();
      return added;
    }
    if (last !== undefined && last.topology.basis === topology.basis) {
      this.included = { roots: last.roots, topology };
      this.awaitDeclaredRoots(false);
      return added;
    }
    const projects = topology.members.projects.map(({ project }) => project);
    const ownWrites = this.ownWriteDirectories();
    const readings =
      this.readings ??
      new DirectoryReadings(this.readDirectory, this.entryTimes);
    const roots = new IncludedDirectories(
      projects,
      (directory) =>
        this.isCompilerOutputDirectory(directory) ||
        ownWrites.some((owned) =>
          WatchPaths.isPathWithin(owned, directory, this.lexicalIdentities),
        ),
      readings,
    );
    // A recursive watch hears what lies physically below its directory, so what
    // a link leads out of the project needs a watch of its own.
    const heard =
      this.backend.platform === "win32"
        ? [
            ...new Set(
              projects.map(({ root }) => watcherRegistrationPath(root)),
            ),
          ]
        : [];
    const next = new Map<string, string>();
    for (
      let found = roots.next(readings);
      found.length !== 0;
      found = roots.next(readings)
    ) {
      for (const { directory, physical } of found) {
        if (
          heard.some(
            (root) => physical === root || physical.startsWith(root + path.sep),
          )
        )
          continue;
        const key = this.pathKey(directory);
        if (!this.includedDirectories.has(key) && !this.directories.has(key))
          added.set(key, directory);
        next.set(key, directory);
      }
      this.includedDirectories = new Map([
        ...this.includedDirectories,
        ...next,
      ]);
      this.syncDirectoryWatchers();
    }
    this.includedDirectories = next;
    this.forgetUnlistedDirectories();
    this.syncDirectoryWatchers();
    this.included = { roots, topology };
    this.awaitDeclaredRoots(!rescan);
    return added;
  }

  /**
   * Wait for the declared roots that are missing, and for the directories the
   * patterns start from to leave or to be replaced: what holds them may be
   * watched by nothing else.
   *
   * @param fresh Whether the config moved, so no earlier state stands.
   */
  private awaitDeclaredRoots(fresh: boolean): void {
    const { roots, topology } = this.included!;
    const held = new Map<string, string>();
    if (!fresh)
      for (const place of this.pendingRoots.places)
        held.set(place.path, place.state);
    const since = this.compilerMembershipReadSince();
    this.pendingRoots.expect([
      // A project's own directory goes only with the project.
      ...roots.bases
        .filter((base) =>
          topology.members.projects.every(
            ({ project }) =>
              !WatchPaths.isPathWithin(
                base,
                project.root,
                this.lexicalIdentities,
              ),
          ),
        )
        .map((base) => ({
          path: base,
          state: held.get(base) ?? this.rootState(base),
        })),
      ...roots.named
        .filter((location) => !this.files.has(this.pathKey(location)))
        .map((location) => {
          const changedAt = this.entryChangedAt(location);
          return {
            path: location,
            state:
              held.get(location) ??
              // One that appeared after the build looked for it.
              (since !== undefined &&
              changedAt !== undefined &&
              !changedBeforeRead(changedAt, since)
                ? ""
                : this.rootState(location)),
          };
        }),
    ]);
    this.pendingRoots.settle();
  }

  /**
   * Drop the included and observed directories at or below those that are gone,
   * with their watches: a watch can stay with a directory that was removed. One
   * that returns is decided as a created one.
   */
  private forgetVanishedDirectories(named: readonly string[]): void {
    const gone = named.filter(
      (directory) => !WatchPaths.isDirectory(directory),
    );
    if (gone.length === 0) return;
    const below = this.belowAny(gone);
    const kept = new Map(this.includedDirectories);
    for (const [key, directory] of [
      ...this.includedDirectories,
      ...this.observedDirectories,
    ]) {
      if (!below(directory)) continue;
      kept.delete(key);
      this.observedDirectories.delete(key);
      if (this.directories.has(key)) continue;
      this.retireWatch(this.directoryWatchers, key, directory);
    }
    this.includedDirectories = kept;
  }

  /** Have a directory without a member watched by the sync that follows. */
  private observeDirectory(key: string, directory: string): void {
    this.observedDirectories.set(key, directory);
    this.releasePending = true;
  }

  /**
   * Close the watches inside packages that arrived and that nothing can look
   * for (samchon/ttsc#2595): an install brings many a source never imports, and
   * each of their directories would be watched, and looked at with every build,
   * until the session ends. One an installed declaration names stays, since the
   * rest of its files can still follow.
   *
   * One that changed after the build began waits for the next report. An import
   * written later finds a package in the build that reads it, or gets places of
   * its own (`UnresolvedImportWatch`).
   *
   * @param startedAt When the build that reported the members began.
   */
  private releaseUnnamedPackages(startedAt: number): void {
    this.releasePending = false;
    if (this.observedDirectories.size === 0)
      return this.installedNames.forget();
    const ancestors = this.memberAncestors();
    const typeRoots = this.included?.roots.typeRoots ?? [];
    const candidates = this.memberLinks
      .unnamed(this.observedDirectories)
      .filter(
        ({ location }) =>
          !ancestors.has(this.pathKey(location)) &&
          !typeRoots.some((root) =>
            WatchPaths.isPathWithin(root, location, this.lexicalIdentities),
          ),
      );
    const packages = candidates.filter(({ keys }) =>
      keys.every((key) =>
        changedBeforeRead(
          this.contentChangedAt(this.observedDirectories.get(key)!),
          startedAt,
        ),
      ),
    );
    this.releasePending = packages.length !== candidates.length;
    if (packages.length === 0) return this.installedNames.forget();
    const named = this.installedNames.among(
      new Set(packages.map(({ name }) => name)),
      this.files,
      (key) => this.compilerFileSnapshots.get(key)?.fingerprint,
      this.resolved?.imports.redirected,
    );
    let released = false;
    for (const { keys, name } of packages) {
      if (named.has(name)) continue;
      for (const key of keys) this.observedDirectories.delete(key);
      released = true;
    }
    if (!released) return;
    this.syncDirectoryWatchers();
    // A place one of those watches heard needs its own now.
    this.memberLinks.hear();
  }

  private forgetUnlistedDirectories(): void {
    for (const key of this.unlistedDirectories ?? [])
      this.observedDirectories.delete(key);
    this.unlistedDirectories = undefined;
  }

  /**
   * Start the build whose report answers a root project neither a build nor a
   * listing has answered, because something it may read moved.
   */
  private requestPendingReport(location?: string): void {
    this.reportExpected = true;
    this.heardWhilePending = false;
    this.callbacks.onInputChange({
      invalidate: true,
      kind: "compiler",
      ...(location === undefined ? {} : { path: location }),
    });
  }

  /**
   * Wait until delivered notifications and registration reconciliation finish.
   *
   * A completed build does not imply a quiet topology: its final refresh can
   * queue another decision and another build (#1756). Yield through the check
   * phase before inspecting every scheduled owner so a decision queued by
   * another decision remains part of this barrier. Later filesystem changes
   * belong to a later barrier; this does not freeze the filesystem.
   *
   * @evidence contracts/common.md#principled-implementation A check-phase observation follows delivered events, and every notification, recovery and registration queue must be empty before completion.
   * @evidence contracts/common.md#clear-and-simple-design The topology owns the barrier because it owns every scheduled decision, including retries of moved plugin aliases.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Queue state establishes completion without a quiet-time estimate or an invented filesystem snapshot.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes delivered work from later mutations and explains the post-build queued-decision race.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The barrier observes owned JavaScript queues without a separate native operation.
   * @evidence contracts/performance.md#efficient-algorithms Each check turn joins a running metadata scan and membership question, then inspects the scheduling flags, one optional retry and two map sizes; notification processing retains its owning traversal and native-operation costs.
   * @evidence contracts/performance.md#reuse-equivalent-work Each turn takes current work from the queue owners. WatchIdle shares one subscription to each outstanding operation across callers.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Completed operations leave the idle map and close releases remaining waits. Continuous work can still prevent completion while open.
   */
  public async whenIdle(): Promise<void> {
    do {
      await new Promise<void>((resolve) => setImmediate(resolve));
      await this.idle.wait([
        this.lostNamesScan,
        this.membershipSettlement,
        ...this.placeOwners.map(({ pending }) =>
          typeof pending === "object" ? pending : undefined,
        ),
      ]);
    } while (
      !this.closed &&
      (this.lostNamesScan !== undefined ||
        this.membershipSettlement !== undefined ||
        this.reportedImports !== undefined ||
        this.unfollowed !== undefined ||
        this.placeOwners.some(({ pending }) => Boolean(pending)) ||
        this.pluginNotificationsScheduled ||
        this.pluginAliasRetry !== undefined ||
        this.compilerPostRegistrationReconciliationScheduled ||
        this.projectInputRecoveryScheduled ||
        this.projectInputPostRegistrationReconciliationScheduled ||
        this.reopening?.trying === true ||
        this.pendingNotifications.size !== 0 ||
        this.pendingPluginNotifications.size !== 0)
    );
  }

  /**
   * @param reuseListings Answer each project's membership with its last listing
   *   under the same arguments instead of asking the compiler again. Only a
   *   refresh whose cause cannot move Program membership passes it.
   * @param programFiles The root project's membership as the build that just
   *   loaded its Program reported it, with the same project, arguments and
   *   argument directory a listing would use. It answers the root project in
   *   place of a second compiler run (#1865); referenced projects still list.
   * @param report.reportFollows A build starts after this refresh and reports
   *   its membership, so re-resolution after this registration waits for it,
   *   and a root project nothing listed yet waits for it too.
   * @param report.listPending List a root project whose first membership still
   *   waits for a report. Only a caller that no report will answer passes it.
   * @param report.readSince When the build behind `programFiles` began, at the
   *   latest, for everything its membership covers.
   * @param report.startedAt When that build itself began. The files it added
   *   were first read after it.
   * @returns Reported reload-file keys if the refresh checked their contents.
   */
  private refreshCompilerInputs(
    notify: boolean,
    skipUnobservedProjectInputWatchRoots: boolean,
    reuseListings: boolean = false,
    programFiles?: readonly string[],
    report: {
      listPending?: boolean;
      readSince?: number;
      reportFollows?: boolean;
      startedAt?: number;
    } = {},
  ): Set<string> | undefined {
    const reportFollows = report.reportFollows === true;
    const rekeyed = this.rekeyTopology;
    this.beginLexicalTransaction();
    const readings = new DirectoryReadings(this.readDirectory, this.entryTimes);
    this.readings = readings;
    const listings = new Map<string, CompilerListing>();
    // The host can report slash paths where --listFilesOnly and native
    // notifications use backslashes. Keep the spelling for topology reuse.
    // Ownership follows the registered key of that spelling (#3186).
    let reported =
      programFiles === undefined || programFiles.length === 0
        ? undefined
        : programFiles;
    const built = reported !== undefined;
    let rootProject = true;
    // Whether the report answers a root project nothing listed: its first
    // membership, which the build that read it needs no rebuild for.
    let firstReport = false;
    // Whether a listing answers a root project nothing listed or reported,
    // after a build that threw or completed without a report: its first
    // membership is the baseline a startup listing was, not a change, and the
    // next build reads whatever that one missed. A member changed after that build began is an
    // edit nothing heard while the root waited, so it rebuilds; the build
    // began after the refresh that left the root waiting (`pendingSince`).
    let firstListing = false;
    let listedRoot = false;
    let firstListingSince: number | undefined;
    let moved = false;
    // Whether a project the report does not cover listed other inputs than
    // before: the build that reported never compiled those.
    let referencedMoved = false;
    const next = resolveWatchTopology(
      this.options,
      this.lexicalIdentities,
      (project, options, question, selection, checkListing) => {
        const last = this.compilerListings.get(project.path);
        // Resolved root first, so a referenced project sees whether any config
        // before it moved. A build can report before that config's event.
        moved ||= last?.selection !== selection;
        const root = reported;
        reported = undefined;
        const isRoot = rootProject;
        rootProject = false;
        if (root !== undefined && last?.pending === true) firstReport = true;
        // The root project of a refresh a reporting build follows waits for
        // that report when nothing listed it yet, and keeps waiting through
        // every refresh no report or listing caller asked for: the report
        // answers what the events meanwhile could have moved.
        const pending =
          isRoot &&
          root === undefined &&
          ((last === undefined && reportFollows) ||
            (last?.pending === true && report.listPending !== true));
        if (pending) {
          listings.set(project.path, {
            inputs: [],
            pending: true,
            pendingSince: last?.pendingSince ?? Date.now(),
            question,
            selection,
            stale: false,
          });
          return [];
        }
        // A build's report answers for the root project. A referenced project
        // keeps its listing until one of its own files or its selection moved:
        // a created or deleted file reaches the refresh its own event starts
        // (samchon/ttsc#1974), and one created before the registration reaches
        // the registration's inspection.
        const reuse =
          last?.question === question &&
          last.selection === selection &&
          last.pending !== true &&
          (reuseListings || (built && !moved && !last.stale));
        if (this.debugs && (root !== undefined || !reuse))
          this.writeDebug(
            root !== undefined
              ? `[ttsc:debug] compiler membership reported ${JSON.stringify({ project: project.path, files: root.length })}\n`
              : `[ttsc:debug] compiler listing ${JSON.stringify(project.path)}\n`,
          );
        const listed = root === undefined && !reuse;
        if (listed && isRoot) listedRoot = true;
        const first = listed && isRoot && last?.pending === true;
        if (first) {
          firstListing = true;
          firstListingSince = last.pendingSince;
        }
        const candidate = this.backgroundListings?.get(selection);
        const background =
          candidate?.question === question ? candidate : undefined;
        const since =
          root !== undefined
            ? (report.readSince ?? last?.since)
            : listed
              ? (background?.since ?? Date.now())
              : last?.since;
        // Reuse native spellings only for an identical, fully rooted report.
        // A drive-relative or current-drive path can resolve differently on
        // the next build. The worker freezes its own clone. Only a snapshot
        // associated with the applied listing proves reuse after a discarded
        // report or an independent listing (#3529).
        let spellings: readonly string[] | undefined;
        let inputs: readonly string[];
        if (root !== undefined) {
          if (last?.spellings === root) {
            inputs = last.inputs;
          } else if (
            last?.spellings !== undefined &&
            arraysEqual(last.spellings, root)
          ) {
            inputs = last.inputs;
            if (Object.isFrozen(root)) spellings = root;
          } else {
            inputs = root.map((file) => path.resolve(file));
            // Equal ones keep the report's own texts, which the thread that
            // passed them on holds anyway, instead of a second one per member.
            if (arraysEqual(root, inputs))
              inputs = spellings = Object.isFrozen(root) ? root : root.slice();
            else if (
              root.every((file) =>
                path.sep === "/"
                  ? path.isAbsolute(file)
                  : /^[a-z]:[\\/]/i.test(file),
              )
            )
              spellings = Object.isFrozen(root) ? root : root.slice();
          }
        } else if (reuse) inputs = last!.inputs;
        else if (background !== undefined) {
          if ("error" in background) throw background.error;
          inputs = background.inputs.slice();
        } else {
          inputs = this.getCompilerInputs(project, options).slice();
          checkListing?.();
        }
        // A native listing after registration can confirm the same membership
        // without repeating the compiler's original slash spelling.
        if (
          last !== undefined &&
          (inputs === last.inputs || arraysEqual(last.inputs, inputs))
        ) {
          inputs = last.inputs;
          spellings ??= last.spellings;
        } else if (listed && !first) referencedMoved = true;
        listings.set(project.path, {
          inputs,
          spellings,
          question,
          selection,
          ...(since === undefined ? {} : { since }),
          stale: reuse && root === undefined && last!.stale,
        });
        return inputs;
      },
      // Every path key in the last topology stands on the case policy of a
      // directory above a program file, and a policy changes only while its
      // directory is empty (#1742). So the same membership under the same
      // selection resolves to the same keys, and a surviving member keeps its
      // key when others come or go (#2149), unless such a directory was
      // replaced.
      rekeyed ? undefined : this.resolved,
    );
    const sameTopology = this.resolved === next;
    // No lookup may follow this change. Retire the keys now, unless the
    // same directories still hold all members under the same policy (#3527).
    if (this.resolved?.holders !== next.holders)
      this.memberAncestorKeys = undefined;
    this.resolved = next;
    this.rekeyTopology = false;
    this.compilerListings = listings;
    this.listingOwners.publish(listings, next.members.keys, rekeyed);
    this.compilerMembershipReadSince = watchMembershipReadStart(listings);
    // Every project was just listed or answered by a report read after the
    // registration, so no re-resolution waits any longer, unless the root
    // project still waits for its first report.
    const first = listings.values().next().value;
    const rootPending = first?.pending === true;
    if (!rootPending) {
      this.heardWhilePending = false;
      this.pendingStates.clear();
    }
    const awaitedRegistration = this.awaitedRegistration;
    if (!reuseListings && !rootPending) {
      this.membershipAwaitsReport = false;
      this.awaitedRegistration = undefined;
      this.unreportedBuild = false;
    }
    // Files edited outside the Program while this build may have been reading
    // them, for the members it reports.
    const editedOutside = this.editedOutside;
    if (built) this.editedOutside = new EditedOutsideProgram();
    // A listing can find a removed member back in place. Its next removal
    // is new even when membership stayed equal. A reused listing tells us
    // nothing about recovery, and a discarded one never publishes (#3525).
    if (built || listedRoot) this.announcedCandidates.clear();
    const selectionChanged =
      this.analysisOnly !== next.analysisOnly ||
      !WatchPaths.mapsEqual(this.reloadFiles, next.reloadFiles) ||
      !WatchPaths.mapsEqual(this.fixedOutputFiles, next.fixedOutputFiles) ||
      !WatchPaths.mapsEqual(this.outputs, next.outputs);
    const filesChanged = !WatchPaths.mapsEqual(this.files, next.files);
    // Per-source output paths can move with compiler membership. Only fixed
    // output paths and directories qualify selection independently here.
    const compilerProgramMembershipChange =
      filesChanged && !selectionChanged
        ? compilerMembershipChange(this.files, next.files)
        : [];
    // Initial membership schedules no rebuild to consume the project inputs.
    // Acknowledging it would overwrite edits still queued on their watcher.
    // Classify only the members edited during the read below (#2118).
    const reportSince = listings.values().next().value?.since;
    if (built) this.reportStartedAt = report.startedAt ?? reportSince;
    const initialMembership =
      !referencedMoved &&
      !selectionChanged &&
      (firstListing || (firstReport && reportSince !== undefined));
    const projectInputProgramOverlap = initialMembership
      ? []
      : projectInputCompilerMembershipChange(
          this.projectInputs,
          compilerProgramMembershipChange,
          this.projectInputIdentities(),
        ).filter(
          (file) => !built || !this.projectLaneConsumed(file, next.files),
        );
    const projectInputProgramChange =
      projectInputProgramOverlap.length !== 0 &&
      projectInputProgramOverlap.length ===
        compilerProgramMembershipChange.length
        ? projectInputProgramOverlap
        : undefined;
    const changed =
      selectionChanged ||
      filesChanged ||
      !WatchPaths.mapsEqual(this.directories, next.directories) ||
      !WatchPaths.mapsEqual(this.outputFiles, next.products.files);
    if (notify && changed && this.debugs) {
      const added = [...next.files.keys()].filter(
        (key) => !this.files.has(key),
      );
      const removed = [...this.files.keys()].filter(
        (key) => !next.files.has(key),
      );
      this.writeDebug(
        `[ttsc:debug] compiler topology changed ${JSON.stringify({
          added: added.length,
          removed: removed.length,
          sample: [...added.slice(0, 3), ...removed.slice(0, 3)],
        })}\n`,
      );
    }
    const previousFiles = this.files;
    const previousOutputs: CompilerOutputs = this.unreconciledOutputs ?? {
      compilerInputs: previousFiles,
      outputFiles: this.outputFiles,
      outputs: this.outputs,
    };
    this.analysisOnly = next.analysisOnly;
    this.files = next.files;
    if (previousFiles !== next.files) this.reviseMemberIndexes(previousFiles);
    // Stamp the tracked set as it is resolved, so the first event that cannot
    // name what changed compares against the state the compiler just saw rather
    // than against nothing, which would make it nominate everything once.
    const addedChangedAt = new Map<string, number | undefined>();
    if (
      previousFiles !== next.files ||
      this.compilerFileSnapshots.size !== next.files.size
    ) {
      for (const key of this.compilerFileSnapshots.keys()) {
        if (!next.files.has(key)) this.compilerFileSnapshots.delete(key);
      }
      // When each file a report added last changed, to tell an edit its build
      // read from one after it.
      // Never restamp a retained member. Its previous bytes must still
      // distinguish a pending edit when an unnamed notification arrives.
      const added: [string, string][] = [];
      for (const entry of next.files)
        if (!this.compilerFileSnapshots.has(entry[0])) added.push(entry);
      WatchFileSnapshot.seed(
        added,
        this.compilerFileSnapshots,
        built || firstListing ? addedChangedAt : undefined,
      );
    }
    const heardDirectories = this.directories;
    this.directories = next.directories;
    if (previousFiles !== next.files)
      this.storedNames.retain((key) => this.trackedEntry(key) !== undefined);
    this.fixedOutputFiles = next.fixedOutputFiles;
    this.outputFiles = next.products.files;
    this.outputs = next.outputs;
    if (this.reloadFiles !== next.reloadFiles)
      for (const key of this.announcedConfigStates.keys())
        if (!next.reloadFiles.has(key)) this.announcedConfigStates.delete(key);
    this.reloadFiles = next.reloadFiles;
    if (this.movesProjectInputOutputs(previousOutputs))
      this.reconcileProjectInputOutputs(
        previousOutputs,
        built ? (report.startedAt ?? reportSince) : undefined,
      );
    const projectInputProgramReload =
      projectInputProgramOverlap.length === 0
        ? false
        : this.acknowledgeProjectInputCompilerMembership(
            projectInputProgramOverlap,
          );
    // Only a build ends the wait of a watch that keeps ending. A listing can
    // follow from its end, and would open it again without a pause. A place that
    // is gone was told already, though this build may have read it before.
    if (built) {
      this.expireProjectInputRejections();
      for (const ended of Object.values(this.endedWatches))
        for (const location of ended)
          if (fs.existsSync(location)) ended.delete(location);
    }
    // A first report inspects everything. Otherwise only a directory sync
    // or an unsettled include walk can expand coverage (#3529).
    const syncDirectories = !built || !sameTopology;
    const watchedBefore =
      !firstReport &&
      (syncDirectories || (!rootPending && this.included?.topology !== next))
        ? new Map(this.directoryWatchers)
        : undefined;
    const registeredFiles = this.syncFileWatchers();
    // A report of the same Program finds every watch as the last sync left it
    // (samchon/ttsc#2702): whatever moves the directories syncs by itself, and a
    // watch that failed or ended has the topology resolved again.
    const memberWatcherRegistered =
      syncDirectories && this.syncDirectoryWatchers();
    const included = rootPending
      ? new Map<string, string>()
      : this.watchIncludedDirectories();
    // The watches are open. What is read from here on stands beside their events.
    this.settleReadings(readings);
    const directoryWatcherRegistered =
      memberWatcherRegistered || included.size !== 0;
    // The Program's members decide nothing about the plugins' sources.
    if (!this.pluginDirectoriesSettled) this.syncExtraWatchers();
    // Opened after the report was applied, which does not wait for them.
    if (this.openEarlyWatch !== undefined && !rootPending)
      setImmediate(() => this.attempt(() => this.syncEarlyWatchers()));
    // The members a first report has yet to name lead to no link.
    if (!rootPending) {
      const startedAt = built ? (report.startedAt ?? reportSince) : undefined;
      const waiting = this.unfollowed;
      if (startedAt !== undefined) {
        this.unfollowed = {
          readings,
          release: !sameTopology || waiting?.release === true,
          since: Math.min(startedAt, waiting?.since ?? startedAt),
        };
        if (waiting === undefined)
          setImmediate(() => this.followReportedMembers());
      } else if (waiting !== undefined)
        this.unfollowed = { ...waiting, readings };
      else this.memberLinks.follow(this.files, undefined, readings);
    } else if (this.ownWrites === undefined)
      // Known before the report asks for it, while the build runs.
      setImmediate(() => {
        if (!this.closed) this.ownWriteDirectories(false);
      });
    this.readings = undefined;
    // Only a matching Program report can reuse the resolved topology.
    // Publications and admitted project events reconcile their own roots.
    // A failed registration or backend error still needs the next retry.
    if (!built || !sameTopology || !this.projectInputWatchersReady)
      this.syncProjectInputWatchers(skipUnobservedProjectInputWatchRoots);
    // The report that re-resolves membership inspects what the registration
    // it answers covered; a listing in its place read those directories.
    const inspectAwaited =
      built &&
      awaitedRegistration !== undefined &&
      !this.membershipAwaitsReport;
    if (
      registeredFiles.length !== 0 ||
      directoryWatcherRegistered ||
      firstReport ||
      inspectAwaited
    ) {
      // The build that follows reads the directories after this registration,
      // so its report re-resolves membership in place of a second listing.
      if (directoryWatcherRegistered && reportFollows)
        this.membershipAwaitsReport = true;
      if (inspectAwaited && !firstReport)
        this.scheduleCompilerPostRegistrationReconciliation(
          awaitedRegistration.directories,
          awaitedRegistration.heard,
          skipUnobservedProjectInputWatchRoots,
          reuseListings,
        );
      // Nothing heard the directories of a first report: events below the
      // root project waited for it.
      this.scheduleCompilerPostRegistrationReconciliation(
        directoryWatcherRegistered || firstReport
          ? new Map([
              ...included,
              ...this.newlyCoveredDirectories(watchedBefore),
            ])
          : new Map(),
        watchedBefore,
        skipUnobservedProjectInputWatchRoots,
        reuseListings,
        registeredFiles,
      );
    }
    let reportedReloads: Set<string> | undefined;
    // A report is the membership the build itself compiled, so a member it
    // adds needs no rebuild unless an edit after the build read it reached no
    // watcher: the member lies in a directory nothing heard and changed at or
    // after the build began (#2016). That edit moved the member's text, not the
    // membership, so it rebuilds as the edit tsc's watch would have heard
    // rather than reloading the Program. A first report's directories were
    // heard by nothing. A referenced project listed anew is not that build's,
    // so its move still rebuilds, and so does a selection or project-input
    // change, except on a first report, which the build read as it is. Without
    // the build's start, no unheard member can be told from an edit. A
    // project input the project-input lane read before the build began, and
    // still holds at those bytes, was heard by that lane's watchers, which
    // report every write after that read, whatever directory it lies in.
    const heard = firstReport ? undefined : this.heardBy(heardDirectories);
    // An edit heard while its file was no member yet reached no rebuild either.
    const unheard = compilerProgramMembershipChange.filter((file) => {
      const key = this.pathKey(file);
      return (
        next.files.has(key) &&
        (editedOutside.has(
          key,
          report.startedAt,
          this.compilerFileSnapshots.get(key),
        ) ||
          (heard?.(path.dirname(file)) !== true &&
            !this.projectLaneHeardSince(file, reportSince)))
      );
    });
    const ownMembership =
      built &&
      !referencedMoved &&
      !selectionChanged &&
      (firstReport || projectInputProgramOverlap.length === 0) &&
      (reportSince !== undefined || unheard.length === 0);
    if (notify && changed) {
      if (compilerProgramMembershipChange.length !== 0) {
        // The list can arrive ahead of the config or response-file event.
        // Unchanged paths and metadata alone cannot authorize selection reuse.
        reportedReloads = this.reconcileCompilerReloadFiles(true);
        if (reportedReloads.size !== 0) return reportedReloads;
      }
      if (initialMembership || ownMembership) {
        // A listing after a failed build also covers edits the existing
        // directory watchers could not attribute while membership was pending.
        const since = firstListing
          ? firstListingSince
          : (report.startedAt ?? reportSince);
        const editedAfterRead = (
          firstListing ? compilerProgramMembershipChange : unheard
        ).filter((file) => {
          const key = this.pathKey(file);
          return (
            (!firstListing || next.files.has(key)) &&
            (since === undefined ||
              !changedBeforeRead(
                this.entryTimes.changedAt(file, addedChangedAt.get(key)),
                since,
              ))
          );
        });
        const projectEdits = new Set(
          initialMembership
            ? projectInputCompilerMembershipChange(
                this.projectInputs,
                editedAfterRead,
                this.projectInputIdentities(),
              )
            : projectInputProgramOverlap,
        );
        for (const file of editedAfterRead) {
          if (projectEdits.has(file)) this.reportInitialProjectEdit(file);
          else this.callbacks.onInputChange({ kind: "compiler", path: file });
        }
      } else if (projectInputProgramChange !== undefined) {
        const changedPath =
          projectInputProgramChange.length === 1
            ? projectInputProgramChange[0]
            : undefined;
        this.callbacks.onInputChange(
          projectInputProgramReload
            ? { kind: "config", path: changedPath }
            : {
                invalidate: true,
                kind: "project",
                path: changedPath,
              },
        );
      } else if (
        compilerProgramMembershipChange.length !== 0 &&
        projectInputProgramOverlap.length === 0
      ) {
        this.callbacks.onInputChange({
          invalidate: true,
          kind: "compiler",
          ...(compilerProgramMembershipChange.length === 1
            ? { path: compilerProgramMembershipChange[0] }
            : {}),
        });
      } else {
        this.callbacks.onTopologyChange();
      }
    }
    return reportedReloads;
  }

  /**
   * Watch the links the reported members were found through, and release the
   * packages nothing names (samchon/ttsc#2894).
   *
   * It runs right after the report was applied, so the report does not wait for
   * it. A link that moved meanwhile is told by its own time, which is compared
   * with the start of the build. What the refresh read stands for it only while
   * no event came since.
   */
  private followReportedMembers(): void {
    const due = this.unfollowed;
    this.unfollowed = undefined;
    if (due === undefined || this.closed) return;
    try {
      this.memberLinks.follow(
        this.files,
        due.since,
        this.pendingNotifications.size === 0 ? due.readings : undefined,
      );
      if (due.release || this.releasePending)
        this.releaseUnnamedPackages(due.since);
    } catch (error) {
      this.lose(this.options.tsconfig ?? this.options.cwd, error);
    }
  }

  /**
   * Whether the current membership can change which project inputs are compiler
   * outputs, and so are passed over: another output directory, a member that
   * came to or left one, or an output that is itself an input.
   */
  private movesProjectInputOutputs(previous: CompilerOutputs): boolean {
    const globs = this.projectInputDeclarations("glob");
    if (
      globs.length === 0 &&
      (["file", "reload", "reload-directory"] as const).every(
        (kind) => this.projectInputDeclarations(kind).length === 0,
      )
    )
      return false;
    if (!WatchPaths.mapsEqual(previous.outputs, this.outputs)) return true;
    const missing = (
      from: ReadonlyMap<string, string>,
      to: ReadonlyMap<string, string>,
      concerns: (location: string, key: string) => boolean,
    ): boolean => {
      if (from === to) return false;
      for (const [key, location] of from)
        if (!to.has(key) && concerns(location, key)) return true;
      return false;
    };
    const index = this.declaredInputIndex();
    const globbed = createProjectInputMatcher(
      { files: [], globs, root: this.projectInputs.root },
      this.projectInputIdentities(),
    );
    let matched: Set<string> | undefined;
    const matches = (key: string): boolean =>
      (matched ??= new Set(
        [...this.projectInputMatches]
          .filter(([input]) => this.projectInputGlobKeys.has(input))
          .map(([, location]) => this.pathKey(location)),
      )).has(key);
    const emitted = (location: string): boolean =>
      [...this.outputs.values()].some((output) =>
        this.lexicalIdentities.lexicalIsWithin(output, location),
      );
    return (
      missing(
        previous.outputFiles,
        this.outputFiles,
        (location) => index.declares(location) || globbed(location),
      ) ||
      // A glob names a new output only where it matched that file already.
      missing(
        this.outputFiles,
        previous.outputFiles,
        (location, key) => index.declares(location) || matches(key),
      ) ||
      (this.outputs.size !== 0 &&
        (missing(previous.compilerInputs, this.files, emitted) ||
          missing(this.files, previous.compilerInputs, emitted)))
    );
  }

  /**
   * Apply the current compiler outputs to the matched project inputs
   * (samchon/ttsc#3765).
   *
   * An input that was an output was passed over. Once nothing emits it, it is
   * data, and only a match lets its deletion be told. An input that became an
   * output leaves without a report. Whatever else moved is left to its own
   * event, which still has to be told. A failed scan is tried again by the next
   * refresh.
   *
   * @param since When the build began whose report moved the outputs. An input
   *   freed by it that changed later was heard as an output or not yet, so it
   *   is decided as if its event arrived now.
   */
  private reconcileProjectInputOutputs(
    previous: CompilerOutputs,
    since: number | undefined,
  ): void {
    this.unreconciledOutputs = previous;
    try {
      const identities = this.projectInputIdentities();
      const { matches, globKeys } = this.collectProjectInputMatches(identities);
      const cache: typeof this.projectInputOutputs = new WeakMap();
      const freed = new Map<string, string>();
      for (const [key, location] of matches) {
        if (
          this.projectInputMatches.has(key) ||
          !projectInputCompilerOutputContains({
            ...previous,
            cache,
            identities,
            location,
            projectRoot: this.projectInputs.root,
          })
        )
          continue;
        if (
          since === undefined ||
          changedBeforeRead(this.contentChangedAt(location), since)
        )
          freed.set(key, location);
        else
          this.deferNotification({
            changed: location,
            gap: false,
            lane: "project-input",
            location: path.dirname(location),
            rename: true,
          });
      }
      const { fingerprints, snapshots } = fingerprintProjectInputMatches(
        freed,
        this.readDirectory,
        this.snapshots,
        { named: undefined, snapshots: new Map() },
        this.matchedDirectoryEntries(globKeys),
      );
      const readAt = Date.now();
      for (const [key, location] of freed) {
        this.projectInputMatches.set(key, location);
        if (globKeys.has(key)) this.projectInputGlobKeys.add(key);
        this.projectInputFingerprints.set(key, fingerprints.get(key)!);
        this.projectInputReadAt.set(key, readAt);
        const snapshot = snapshots.get(key);
        if (snapshot !== undefined)
          this.projectInputFileSnapshots.set(key, snapshot);
      }
      for (const [key, location] of this.projectInputMatches) {
        if (
          matches.has(key) ||
          !this.isProjectInputCompilerOutput(location, identities)
        )
          continue;
        this.projectInputMatches.delete(key);
        this.projectInputGlobKeys.delete(key);
        this.projectInputFingerprints.delete(key);
        this.projectInputReadAt.delete(key);
        this.projectInputFileSnapshots.delete(key);
      }
      this.unreconciledOutputs = undefined;
    } catch (error) {
      this.lose(this.projectInputs.root, error);
    }
  }

  /**
   * Whether the project-input lane heard every write to `file` since `since`:
   * it matched the file with complete watchers, holds the bytes on disk now,
   * and knew them current at or before `since`. A later write reaches that
   * lane, which reports bytes that differ from the ones it holds.
   */
  private projectLaneHeardSince(
    file: string,
    since: number | undefined,
  ): boolean {
    if (since === undefined || !this.projectInputWatchersReady) return false;
    const { key } = this.projectInputIdentities().resolve(file);
    const readAt = this.projectInputReadAt.get(key);
    return (
      readAt !== undefined &&
      readAt <= since &&
      this.projectInputMatches.has(key) &&
      this.projectInputFingerprints.get(key) ===
        this.snapshots.read(file).fingerprint
    );
  }

  /**
   * Replace every project-input fingerprint with ones known current at
   * `readAt`.
   */
  private adoptProjectInputFingerprints(
    fingerprints: Map<string, ProjectInputFingerprint>,
    readAt: number,
  ): void {
    this.projectInputFingerprints = fingerprints;
    this.projectInputReadAt = new Map(
      [...fingerprints.keys()].map((key) => [key, readAt]),
    );
  }

  /**
   * Whether the project-input lane already reported `file` as it is now, so the
   * build whose report moves its Program membership has read it.
   */
  private projectLaneConsumed(
    file: string,
    members: ReadonlyMap<string, string>,
  ): boolean {
    const { key } = this.projectInputIdentities().resolve(file);
    const present = members.has(this.pathKey(file));
    if (this.projectInputMatches.has(key) !== present) return false;
    return (
      !present ||
      this.projectInputFingerprints.get(key) ===
        this.snapshots.read(file).fingerprint
    );
  }

  /**
   * Acknowledge only the bytes the compiler watcher just stamped (#2118).
   * Advancing the whole project would swallow unrelated pending edits. Leave a
   * different spelling, a missing file or a new match to its own watcher, which
   * can also reconcile aliases and membership.
   */
  private reportInitialProjectEdit(file: string): void {
    const identities = this.projectInputIdentities();
    const key = identities.resolve(file).key;
    const stamp = this.compilerFileSnapshots.get(this.pathKey(file));
    if (
      stamp?.fingerprint &&
      this.projectInputMatches.get(key) === file &&
      this.projectInputFileSnapshots.has(key) &&
      this.projectInputFingerprints.get(key) !== stamp.fingerprint
    ) {
      const population = this.projectInputPopulation();
      const reload = projectInputReloadEventShouldNotify(
        {
          changed: file,
          changedInputs: [file],
          globs: population.globs,
          reloadDirectories: population.reloadDirectories,
          reloadDirectoryEntries: population.reloadDirectoryEntries,
          reloadFiles: population.reloadFiles ?? [],
        },
        identities,
      );
      this.projectInputFingerprints.set(key, stamp.fingerprint);
      this.projectInputReadAt.set(key, Date.now());
      this.projectInputFileSnapshots.set(key, stamp);
      if (reload) {
        this.reportConfigChange(file, "project");
        return;
      }
    }
    this.callbacks.onInputChange({ kind: "project", path: file });
  }

  /**
   * Hand one Program-membership transition from the compiler lane to the
   * overlapping project-input lane.
   *
   * Windows can deliver the compiler membership refresh before the recursive
   * project watcher names the same creation. The rebuild scheduled here already
   * consumes the current project bytes, so publishing their strong fingerprints
   * keeps the later parent event from rediscovering the same population delta.
   * Compiler files keep their own content fingerprints at admission, so a
   * delayed named event for the same bytes is quiet on every backend.
   */
  private acknowledgeProjectInputCompilerMembership(
    changed: readonly string[],
  ): boolean {
    const { matches, globKeys } = this.collectProjectInputMatches();
    const { fingerprints, snapshots } = fingerprintProjectInputMatches(
      matches,
      this.readDirectory,
      this.snapshots,
      { named: undefined, snapshots: this.projectInputFileSnapshots },
      this.matchedDirectoryEntries(globKeys),
    );
    const readAt = Date.now();
    const { changedInputs, selectionChanged } = projectInputDelta({
      next: matches,
      nextFingerprints: fingerprints,
      previous: this.projectInputMatches,
      previousFingerprints: this.projectInputFingerprints,
    });
    const population = this.projectInputPopulation();
    const causedBy = projectInputCompilerMembershipProjectChanges(
      changed,
      population.globs,
      this.projectInputIdentities(),
    );
    const reloadInput = {
      causedBy,
      changed: causedBy.length === 1 ? causedBy[0] : undefined,
      changedInputs,
      selectionChanged,
      globs: population.globs,
      reloadDirectories: population.reloadDirectories,
      reloadDirectoryEntries: population.reloadDirectoryEntries,
      reloadFiles: population.reloadFiles ?? [],
    };
    const reload = projectInputReloadEventShouldNotify(
      reloadInput,
      this.projectInputIdentities(),
    );
    this.reportProjectInputDecision({
      source: "compiler-membership",
      ...reloadInput,
      reload,
    });
    // The callback below consumes the complete population observed by this
    // scan. Crucially, reload classification runs against the old baseline
    // first, so a concurrent selection delta becomes one cold transition
    // instead of disappearing behind the warm compiler-membership handoff.
    this.projectInputMatches = matches;
    this.projectInputGlobKeys = globKeys;
    this.adoptProjectInputFingerprints(fingerprints, readAt);
    this.projectInputFileSnapshots = snapshots;
    this.reconcileConfigAnnouncements();
    return reload;
  }

  /**
   * Add Go plugin source trees discovered by the real build lane. Existing
   * input fingerprints retain their baseline; new inputs are captured before
   * the caller builds them, so later notifications can compare that
   * observation. This does not freeze the source tree or prove every transient
   * edit was seen.
   *
   * WARNING (#1728): take each baseline through the reporting load's record
   * store (`identities`), never by reading the sources again. The load proves
   * the same directories from the plugin cache's records a moment later, and a
   * content read here cost every watch session start 0.3-0.6 s for typia's Go
   * module. The store proves only a digest whose metadata still holds and is
   * separable from its reference, so the baseline is the digest a content read
   * would return at this moment.
   *
   * @param inputs Plugin source directories and files the load reported.
   * @param identities The reporting load's record store, if it opened one.
   * @param workspace Actual generated Go workspace evidence when provided. A
   *   source-only publication retains the current workspace observation.
   * @param repairedWorkspaceAnchors Changes observed before recovery admission.
   * @evidence contracts/common.md#principled-implementation Source baselines retain unreported edits. A final workspace publication retains the producer's native observations and reports exact metadata movement through the same plugin change channel.
   * @evidence contracts/common.md#clear-and-simple-design Deduplication, baseline retention and compiler/watch reconciliation remain ordered phases.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The actual plugin source digest applies its owning source-selection and pruning policy; named plugins or fixture output do not replace observed input state.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains baseline timing and why existing inputs are not restamped following the documentation skill.
   * @evidence contracts/portability.md#os-neutral-implementation Native path resolution and canonical backend registration govern source trees; lexical keys preserve declarations and unknown names, folding ASCII only under measured insensitive parents rather than an OS-derived rule.
   * @evidence contracts/performance.md#efficient-algorithms Source reconciliation pays native path and watcher costs and reuses available compiler listings. A final workspace publication traverses its entries once; its settled timer validates at most 256 metadata entries per turn without rehashing SDK contents or opening SDK file watchers.
   * @evidence contracts/performance.md#reuse-equivalent-work Unchanged ordered input sets return immediately; a changed set reuses each project's last compiler listing under the same arguments, since plugin inputs cannot move Program membership; existing inputs reuse their recorded digest until actual notification processing establishes changed consumed state; a new input's digest is the one the load recorded while its metadata holds.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Publications replace input/digest populations and case observations without a population cap. The workspace lane retains one exact metadata list and one unreferenced timer. Equivalent publications keep the pending turn and its progress. Closing releases both.
   */
  public setExtraInputs(
    inputs: readonly string[],
    identities?: PluginContentIdentities.Store,
    workspace?: ITtscCompilerTransformation.ISuccess["workspaceInputs"],
    repairedWorkspaceAnchors?: readonly string[],
  ): void {
    this.beginLexicalTransaction();
    // The latest load's store also serves later notifications; its references
    // only grow older, which can make fewer stamps separable but never more.
    this.pluginInputIdentities = identities;
    if (workspace !== undefined) {
      this.replaceWorkspaceInputs(workspace);
      for (const anchor of repairedWorkspaceAnchors ?? []) {
        if (Object.hasOwn(workspace, anchor))
          this.callbacks.onInputChange({ kind: "plugin", path: anchor });
      }
    }
    const next = uniqueExistingPaths(inputs, this.lexicalIdentities);
    if (arraysEqual(this.extraInputs, next)) return;
    this.extraInputs = next;
    // The load reports its inputs before any build reads them, so the state
    // recorded here precedes every read, and an edit after it moves the state.
    // An input already tracked keeps its baseline: restamping it would absorb
    // a change nobody reported.
    const states = new Map<string, PluginInputState>();
    for (const input of next) {
      const key = this.pathKey(input);
      states.set(
        key,
        this.pluginInputStates.get(key) ??
          pluginInputState(
            input,
            this.pluginInputIdentities,
            this.lexicalIdentities,
          ),
      );
    }
    this.pluginInputStates = states;
    this.pluginDirectoriesSettled = false;
    // Plugin inputs join their own watch lane. They cannot move Program
    // membership, so the compiler's last answer stands. A load reports up to
    // three different sets, and asking again for each spawned tsgo three times
    // per load (samchon/ttsc#1741). A membership change meanwhile reaches the
    // refresh its own notification starts, which lists again.
    this.refreshCompilerInputs(false, false, true);
  }

  private replaceWorkspaceInputs(
    workspace: NonNullable<
      ITtscCompilerTransformation.ISuccess["workspaceInputs"]
    >,
  ): void {
    // A steady stream of the same reports must not postpone the next poll
    // or keep it reading only the first 256 entries (#3230).
    const previous = this.workspaceEntries;
    let matched = 0;
    let entries: typeof previous | undefined;
    const seen = new Map<string, string>();
    for (const [anchor, group] of Object.entries(workspace)) {
      for (const [key, signature] of group.entries) {
        if (
          PluginBuildEnvironmentWitness.pathOf(key) === undefined ||
          seen.get(key) === signature
        )
          continue;
        seen.set(key, signature);
        const prior = previous[matched];
        if (
          entries === undefined &&
          prior?.anchor === anchor &&
          prior.witness[0] === key &&
          prior.witness[1] === signature
        ) {
          ++matched;
          continue;
        }
        entries ??= previous.slice(0, matched);
        entries.push({ anchor, witness: [key, signature] });
      }
    }
    if (entries === undefined && matched === previous.length) return;
    this.cancelWorkspacePoll?.();
    this.cancelWorkspacePoll = undefined;
    this.workspaceCursor = 0;
    this.workspaceEntries = entries ?? previous.slice(0, matched);
    this.scheduleWorkspacePoll();
  }

  /** Read exact metadata again later, a bounded batch at a time. */
  private scheduleWorkspacePoll(): void {
    if (this.closed || this.workspaceEntries.length === 0) return;
    this.cancelWorkspacePoll = this.later(() => {
      this.cancelWorkspacePoll = undefined;
      const end = this.workspaceCursor + 256;
      const batch = this.workspaceEntries.slice(this.workspaceCursor, end);
      const readings = PluginBuildEnvironmentWitness.retryBaseline(
        batch.map((entry) => entry.witness),
      );
      this.workspaceCursor = end >= this.workspaceEntries.length ? 0 : end;
      const changed = new Set<string>();
      for (const [index, entry] of batch.entries()) {
        const signature = readings[index]![1];
        if (signature === entry.witness[1]) continue;
        entry.witness[1] = signature;
        changed.add(entry.anchor);
      }
      this.scheduleWorkspacePoll();
      for (const anchor of changed)
        this.callbacks.onInputChange({ kind: "plugin", path: anchor });
    }, METADATA_POLL_MS);
  }

  /**
   * Follow the files that decided the plugin descriptors of a load, before that
   * load reads on. A change of one is reported as one of the config, since it
   * can select other plugins (samchon/ttsc#3937).
   *
   * @param inputs Absolute paths without repetition, absent ones included; none
   *   when no plugin is loaded.
   * @param since When that load began. A new name that changed since is
   *   reported at once, since the load may have read it before
   *   (samchon/ttsc#3903).
   * @evidence contracts/common.md#principled-implementation The load names the files, and their present state is the baseline each later event is compared with. An edit made during the load is told by its time.
   * @evidence contracts/common.md#clear-and-simple-design One owner compares and watches them; the topology passes on the events of the directories it hears itself.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An absent file is followed like a present one, and none is left out for lying in a package.
   * @evidence contracts/common.md#meaningful-documentation The prose states when to call it, what a change counts as and what an empty list means.
   * @evidence contracts/portability.md#os-neutral-implementation Whether a directory is heard already follows the measured case policy and the backend of the topology.
   * @evidence contracts/performance.md#efficient-algorithms Two metadata lookups per new name and one watch per directory nothing else hears.
   * @evidence contracts/performance.md#reuse-equivalent-work An equal set registers nothing and looks at no file.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The names, their states and watches are replaced by the next set and released by close.
   */
  public setDescriptorInputs(inputs: readonly string[], since: number): void {
    if (this.closed) return;
    this.beginLexicalTransaction();
    this.descriptorInputs.follow(inputs, since);
  }

  /**
   * Reconcile project-rule dependencies, retaining absent files and empty glob
   * populations as live topology. Reuse recursive root choices only while the
   * project's physical root stays the same.
   *
   * @evidence contracts/common.md#principled-implementation Both lexical declarations and current physical identities remain observable, including missing members and empty globs; republication can update aliased watcher ownership without requiring population movement.
   * @evidence contracts/common.md#clear-and-simple-design Publication and registration handoff share one snapshot comparison. It retires the declaration-owner map when the normalized project root changes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing inputs are not dropped from observation, and an unavailable safe root is reported rather than widened over a system ancestor.
   * @evidence contracts/common.md#meaningful-documentation Native prose and helper paragraphs explain absent populations, aliases, handoff reconciliation and root ceilings following the documentation skill.
   * @evidence contracts/portability.md#os-neutral-implementation Transaction-owned native case observations and physical identities distinguish resolved aliases; unknown case routes both glob interpretations without merging keys, while canonical registration and separate link-entry observation preserve retargets.
   * @evidence contracts/performance.md#efficient-algorithms Publication normalizes native identities and sorts distinct path lists, then compares snapshots and reconciles alias/watch roots. Changed publications enumerate deduplicated physical glob roots, test applicable patterns with pattern/path/native identity costs and fingerprint selected file bytes or sorted immediate directory entries. Parent/case probes, repeated declaration/root admission and backend work add costs beyond file-pattern visits; payloads and traversal depth are uncapped.
   * @evidence contracts/performance.md#reuse-equivalent-work The watch merges declaration spellings once per kind and indexes their components on the first named event, which then matches only the declarations it can have moved (#2148). Ambiguous spellings, links and glob candidates match the whole population again. Publication discards the index when it replaces declarations. Equal normalized publications reuse content baselines but still reconcile lexical aliases; registration microtasks coalesce equivalent handoff work, and transaction indexes reuse identity and output-overlap decisions within one scan.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The index stores one reference per exact declaration component until the next publication. Publication prunes retired declaration-owner choices and replaces uncapped match/fingerprint populations. A new baseline retires compiler announcements in one pass over pending deliveries, bounded by current compiler reload files. Watcher retirement invokes close without awaiting backend completion, and supplied errors can interrupt cleanup. Weak output-overlap keys do not retain old identity transactions; the current declaration snapshot can borrow caller arrays until replaced or the facade is released.
   */
  public setProjectInputs(inputs: ITtscProjectInputSnapshot): void {
    this.beginLexicalTransaction();
    const next = normalizeProjectInputSnapshot(
      inputs,
      this.projectInputIdentities(),
    );
    // The declared spellings are recorded even when the normalized snapshot did
    // not move, because a republication can carry a new alias for identities
    // that already matched, and anchoring the spelling that was retired would
    // leave the live one unwatched.
    const previous = this.declaredProjectInputs;
    this.declaredProjectInputs =
      inputs.declared === undefined
        ? inputs
        : { ...inputs.declared, root: inputs.root };
    this.resetProjectInputDeclarations();
    if (this.replaceProjectInputSnapshot(next) === "same") {
      // An alias can leave without moving a normalized input or opening a
      // watcher. No handoff scan will retire its claim in that case (#3203).
      // Keep the fingerprints from before any event still awaiting delivery.
      if (!projectInputPathsEqual(previous, this.declaredProjectInputs))
        this.reconcileProjectInputDeclarations(true);
      this.syncProjectInputWatchers();
      return;
    }
    this.expireProjectInputRejections();
    this.reconcileProjectInputDeclarations(false);
    // Directory owners recorded before the scan below can only select a
    // declaration once too often.
    this.declaredInputIndex();
    const initial = this.collectProjectInputMatches();
    this.projectInputMatches = initial.matches;
    this.projectInputGlobKeys = initial.globKeys;
    // An input that stays declared keeps its digest while its metadata holds,
    // so one added path reads one file (#2148).
    const baseline = fingerprintProjectInputMatches(
      this.projectInputMatches,
      this.readDirectory,
      this.snapshots,
      { named: undefined, snapshots: this.projectInputFileSnapshots },
      this.matchedDirectoryEntries(this.projectInputGlobKeys),
    );
    this.adoptProjectInputFingerprints(baseline.fingerprints, Date.now());
    this.projectInputFileSnapshots = baseline.snapshots;
    this.reconcileConfigAnnouncements();
    this.syncProjectInputWatchers();
  }

  /**
   * Invoke close on owned watchers so their backends can retire. Scheduled
   * reconciliation callbacks observe the closed state and retire without
   * creating replacement subscriptions. Failures propagate after all owners
   * have attempted cleanup. This method does not await backend shutdown.
   *
   * @evidence contracts/common.md#principled-implementation Marking the owner closed before retiring subscriptions prevents queued reconciliations from reopening native handles.
   * @evidence contracts/common.md#clear-and-simple-design One shutdown operation closes and clears each distinct watcher population through a shared helper.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Shutdown invokes actual owned subscription close methods rather than only suppressing output; errors propagate and no backend completion is fabricated.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain event-loop release and queued-work behavior following the documentation skill.
   * @evidence contracts/portability.md#os-neutral-implementation Shared close methods retire both Node handles and macOS registry subscriptions without exposing native handle types.
   * @evidence contracts/performance.md#efficient-algorithms Each successfully reached live map traverses its watcher references and invokes backend-owned close work before clearing. Completed maps make later traversals empty; delegated cleanup costs and a thrown callback are not bounded by reference count alone.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Shutdown decides no equivalence of compilation or fingerprint work.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources Shutdown clears all watcher maps even when a close throws. Queued tasks observe the closed guard. Snapshots remain until the facade is released.
   */
  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.announcedConfigStates.clear();
    this.idle.close();
    const waiting = [
      this.cancelWorkspacePoll,
      this.reopening?.cancel,
      this.looksTimer?.cancel,
    ];
    this.cancelWorkspacePoll = undefined;
    this.reopening = undefined;
    this.looksTimer = undefined;
    this.looks.clear();
    this.laterLooks.clear();
    this.workspaceEntries = [];
    for (const ended of Object.values(this.endedWatches)) ended.clear();
    if (this.pluginAliasRetry !== undefined) {
      clearImmediate(this.pluginAliasRetry.immediate);
      this.pluginAliasRetry = undefined;
    }
    closeWatchers(
      [
        this.earlyWatchers,
        this.fileWatchers,
        this.directoryWatchers,
        this.extraWatchers,
        this.projectInputWatchers,
        this.projectInputLinkWatchers,
        this.projectInputEntryWatchers,
      ],
      [
        ...this.retirementFailures,
        ...waiting.map((cancel) => () => cancel?.()),
        ...this.placeOwners.map((owner) => () => owner.close()),
        () => this.beginLexicalTransaction(),
      ],
    );
  }

  /**
   * Remove the handle before calling the backend. A failed close must leave the
   * current decision free to register a replacement and report the edit whose
   * bytes it already acknowledged (#3397). Deliver each failure after that
   * decision, or join it to shutdown if the owner closes first.
   */
  private retireWatch(
    watchers: Map<string, DirectoryWatcher>,
    key: string,
    location: string,
  ): void {
    const watcher = watchers.get(key);
    if (watcher === undefined) return;
    watchers.delete(key);
    try {
      watcher.close();
    } catch (error) {
      const report = (): void => {
        if (!this.retirementFailures.delete(report)) return;
        if (this.closed) throw error;
        this.lose(location, error);
      };
      this.retirementFailures.add(report);
      queueMicrotask(report);
    }
  }

  /** Start fresh native case observations for one synchronous watch decision. */
  private beginLexicalTransaction(): void {
    this.readings = undefined;
    const observe = this.observeCaseSensitivity({
      // The case probe reads the directories a refresh lists anyway.
      readdir: (directory) =>
        this.readings === undefined
          ? fs.readdirSync(directory)
          : this.readings.list(directory).map(({ name }) => name),
    });
    this.caseObservations = (directory) => {
      const held = this.heldCases.get(directory);
      if (held !== undefined) return held;
      const answer = observe(directory);
      if (answer !== undefined && this.holdsMember(directory))
        this.heldCases.set(directory, answer);
      return answer;
    };
    this.lexicalIdentities = createProjectInputPathIdentityContext({
      caseSensitive: this.caseObservations,
      throwOnRealpathError: false,
    });
    this.physicalIdentities = undefined;
  }

  /** The entries of a directory, read once while a refresh registers. */
  private listDirectory(directory: string): fs.Dirent[] {
    return (
      this.readings?.list(directory) ??
      fs.readdirSync(directory, { withFileTypes: true })
    );
  }

  /**
   * Bring the readings of the directories that are heard now to the present. A
   * link that came or left before the watch opened was announced to nothing, so
   * what depends on links follows the new entries.
   */
  private settleReadings(readings: DirectoryReadings): void {
    const heard = this.heardBy(this.directoryWatchers);
    let moved = false;
    for (const directory of readings.directories)
      if (heard(directory) && readings.settle(directory)) {
        this.links.relist(directory);
        moved = true;
      }
    if (moved) this.syncDirectoryWatchers();
  }

  /** Whether `directory` is spelled as a current member's ancestor. */
  private holdsMember(directory: string): boolean {
    const holders = this.resolved?.holders;
    if (holders === undefined) return false;
    if (this.heldDirectories?.holders !== holders) {
      const paths = new Set<string>();
      for (let current of holders)
        while (!paths.has(current)) {
          paths.add(current);
          current = path.dirname(current);
        }
      this.heldDirectories = { holders, paths };
    }
    return this.heldDirectories.paths.has(directory);
  }

  /**
   * Take case policies and topology keys from disk again when an event may name
   * the replacement of a directory above a member: a rename, an event without a
   * name, or, on macOS, any event, since its backend can report a replacement
   * as a change.
   */
  private forgetReplacedDirectory(notification: PendingNotification): void {
    const { changed } = notification;
    if (changed !== undefined) {
      if (
        !notification.rename &&
        !notification.gap &&
        this.backend.platform !== "darwin"
      )
        return;
      const resolved = resolveFilesystemPath(changed);
      const index = this.trackedFilesIndex();
      if (
        CompilerTrackedFilesIndex.isAscii(resolved) &&
        index.nonAscii.size === 0
      ) {
        const lower = resolved.toLowerCase();
        if (!index.ancestorLowers.has(lower)) return;
        const leaf = CompilerTrackedFilesIndex.singleLeaf(index, lower);
        if (leaf === undefined) return this.forgetHeldDirectories();
        // The last entry can leave and return. Its event can spell the
        // directory differently from the registered member (#3217).
        this.heldCases.delete(path.dirname(resolved));
        if (leaf[0] !== resolved) this.heldCases.delete(path.dirname(leaf[0]!));
        return;
      }
    }
    this.forgetHeldDirectories();
  }

  private forgetHeldDirectories(): void {
    this.heldCases.clear();
    this.rekeyTopology = true;
  }

  /**
   * Doubt what is known of the links a batch of notifications may have moved,
   * before any of them is decided. macOS can report a replacement as a change.
   */
  private doubtLinks(notifications: readonly PendingNotification[]): void {
    this.beginLexicalTransaction();
    for (const { changed, gap, lane, rename } of notifications) {
      if (lane !== "compiler") continue;
      if (changed === undefined || gap) return this.links.forget();
      if (rename || this.backend.platform === "darwin")
        this.links.doubt(changed);
    }
  }

  /**
   * Bring what depends on links up to date with the entries events named since
   * the last call: the tracked files that are links, and the directories that
   * need a watcher of their own.
   */
  private settleLinks(): void {
    const moved = this.links.settle();
    if (moved?.length === 0) return;
    this.outermost = undefined;
    if (moved === undefined) {
      this.linkedFiles.clear();
      for (const [key, file] of this.files)
        if (this.links.has(file, key)) this.linkedFiles.set(key, file);
      return;
    }
    for (const location of moved) {
      const key = this.pathKey(location);
      const file = this.files.get(key);
      if (file !== undefined && this.links.has(file))
        this.linkedFiles.set(key, file);
      else this.linkedFiles.delete(key);
    }
  }

  /**
   * Whether a path is one of `directories` or lies below one. Each ancestor's
   * answer is kept, so many paths against many directories cost no more than
   * the paths' distinct ancestors.
   */
  private belowAny(
    directories: readonly string[],
  ): (location: string) => boolean {
    const keys = new Set(
      directories.map((directory) => this.pathKey(directory)),
    );
    return this.atOrBelow((location) => keys.has(this.pathKey(location)));
  }

  /** Share ancestor answers across one query over paths or identity keys. */
  private atOrBelow(
    matches: (location: string) => boolean,
  ): (location: string) => boolean {
    const answers = new Map<string, boolean>();
    const below = (location: string): boolean => {
      const known = answers.get(location);
      if (known !== undefined) return known;
      const parent = path.dirname(location);
      const answer =
        matches(location) || (parent !== location && below(parent));
      answers.set(location, answer);
      return answer;
    };
    return below;
  }

  /**
   * Close the watchers opened on a directory another one has replaced, among
   * those at or below `named`.
   *
   * An inotify watch belongs to the directory it was opened on, and so does a
   * Windows handle behind a link. Once another directory stands at the same
   * path, that watch hears nothing about it, while its key still counts as
   * watched (samchon/ttsc#2233). A path where no directory stands now keeps its
   * watcher: the directory's return names it again, and its absence moves
   * membership.
   *
   * A macOS stream asks for its directories by path. One renamed in letter case
   * alone is the same directory, but its events carry the new path, so its
   * watch is opened again under that one (samchon/ttsc#3689).
   *
   * @returns Whether a watcher was closed. The caller opens its successor.
   */
  private retireReplacedWatchers(
    watchers: Map<string, DirectoryWatcher>,
    named: readonly string[],
  ): boolean {
    if (named.length === 0) return false;
    const within = this.belowAny(named);
    let retired = false;
    for (const [key, watcher] of watchers) {
      const opened = this.watchedDirectories.get(watcher);
      // Plugin entry watches stay with the parent when the target changes.
      if (opened === undefined || opened.parent || !within(opened.location))
        continue;
      const identity = directoryIdentity(opened.location);
      if (
        identity === undefined ||
        (identity === opened.identity &&
          (this.backend.platform !== "darwin" ||
            opened.registration === undefined ||
            watcherRegistrationPath(opened.location) === opened.registration))
      )
        continue;
      this.retireWatch(watchers, key, opened.location);
      retired = true;
    }
    return retired;
  }

  /**
   * Watch the directories that replaced watched ones at or below `named`, and
   * reconcile what they hold: nothing announced their entries.
   *
   * The recursive Windows watcher follows a replaced directory by its path, but
   * a directory moved into place is announced by its own name alone. Its
   * members can hold other bytes under the names they had, so they are compared
   * too, unless the caller already did.
   */
  private renewReplacedDirectories(
    named: readonly string[],
    compared = false,
  ): void {
    if (named.length === 0) return;
    let covered = new Map<string, string>();
    let heard: ReadonlyMap<string, unknown> | undefined;
    this.settleLinks();
    if (
      this.retireReplacedWatchers(this.directoryWatchers, named) ||
      // An ordinary directory became a link, or the other way around.
      (this.backend.platform === "win32" && this.outermost === undefined)
    ) {
      heard = new Map(this.directoryWatchers);
      this.syncDirectoryWatchers();
      covered = this.newlyCoveredDirectories(heard);
      if (this.linkedFiles.size !== 0) {
        const within = this.belowAny(named);
        this.rearmFileWatchers([...this.linkedFiles.values()].filter(within));
      }
    }
    const members =
      this.backend.platform === "win32" && !compared
        ? named
            .flatMap((directory) => this.membersWithin(directory))
            .filter((file) => fs.existsSync(file))
            .map((file) => this.pathKey(file))
        : [];
    if (covered.size === 0 && members.length === 0) return;
    this.scheduleCompilerPostRegistrationReconciliation(
      covered,
      heard,
      true,
      false,
      members,
    );
  }

  /**
   * The watched directories a notification says may have been replaced: the
   * entry a rename names, or the watched directory itself.
   */
  private directoriesNamed({ changed, rename }: PendingNotification): string[] {
    if (changed === undefined || !rename) return [];
    const key = this.pathKey(changed);
    return this.directories.has(key) ||
      this.observedDirectories.has(key) ||
      this.includedDirectories.has(key)
      ? [changed]
      : [];
  }

  /**
   * The strict project-input identity context shared across one synchronous
   * decision. Its physical paths are resolved afresh per decision, and its case
   * answers are the decision's (samchon/ttsc#1742, #2113).
   */
  private projectInputIdentities(): ProjectInputPathIdentityContext {
    return (this.physicalIdentities ??= createProjectInputPathIdentityContext({
      caseSensitive: this.caseObservations,
    }));
  }

  /** Keep lexical alias ownership while sharing this decision's case probes. */
  private pathKey(location: string): string {
    return WatchPaths.pathKey(location, this.lexicalIdentities);
  }

  /**
   * Carry what was derived from the previous membership to the current one, by
   * the members that came or left alone (#2149).
   */
  private reviseMemberIndexes(previous: ReadonlyMap<string, string>): void {
    const added: string[] = [];
    const removed: string[] = [];
    for (const [key, file] of previous)
      if (this.files.get(key) !== file) {
        removed.push(file);
        this.linkedFiles.delete(key);
      }
    for (const [key, file] of this.files)
      if (previous.get(key) !== file) {
        added.push(file);
        if (this.links.has(file, key)) this.linkedFiles.set(key, file);
      }
    if (removed.length !== 0)
      for (const directory of this.heldCases.keys())
        if (!this.holdsMember(directory)) this.heldCases.delete(directory);
    if (this.trackedIndex?.files === previous)
      this.trackedIndex = {
        files: this.files,
        index: CompilerTrackedFilesIndex.revise(
          this.trackedIndex.index,
          this.files,
          added,
          removed,
        ),
      };
  }

  private trackedFilesIndex(): CompilerTrackedFilesIndex.Index {
    if (this.trackedIndex?.files !== this.files) {
      this.trackedIndex = {
        files: this.files,
        index: CompilerTrackedFilesIndex.create(this.files),
      };
    }
    return this.trackedIndex.index;
  }

  /**
   * The tracked files that need a watcher of their own. Every member's
   * directory is watched and hears its edits, replacement and removal, so only
   * a link needs one, whose target may lie where no directory watcher reaches
   * (samchon/ttsc#2230, samchon/ttsc#2268). Where directory watchers can lose
   * events without notice, the project's own files have one as a second source
   * (`secondSourceMembers`).
   */
  private watchedFiles(): ReadonlyMap<string, string> {
    this.settleLinks();
    if (this.backend.platform !== "darwin" || this.backend.streams())
      return this.linkedFiles;
    if (this.secondSource?.files !== this.files)
      this.secondSource = {
        files: this.files,
        members: secondSourceMembers(this.files),
      };
    const { members } = this.secondSource;
    return this.linkedFiles.size === 0
      ? members
      : new Map([...members, ...this.linkedFiles]);
  }

  /**
   * Give every tracked file that needs one its own watcher, or only those
   * `rearm` names.
   *
   * @returns The keys of the files a watcher was opened for.
   */
  private syncFileWatchers(rearm?: ReadonlyMap<string, string>): string[] {
    const created: string[] = [];
    let files = this.watchedFiles();
    retainWatchRetries(this.endedWatches.file, files);
    if (files.size === 0 && this.fileWatchers.size === 0) return created;
    if (rearm !== undefined) {
      // A rearm opens the watchers of the files it names and leaves every
      // other live handle, and the file behind it, alone (#2150).
      const kept = new Map(rearm);
      for (const key of this.fileWatchers.keys()) {
        const file = files.get(key);
        if (file !== undefined) kept.set(key, file);
      }
      files = kept;
    }
    // A file that is no link lies in its directory's physical one, and a
    // Program holds few directories for its many files (samchon/ttsc#2894).
    const physical = new Map<string, string>();
    const registrationPath = (location: string, key: string): string => {
      if (this.links.has(location, key))
        return watcherRegistrationPath(location);
      const directory = path.dirname(location);
      let held = physical.get(directory);
      if (held === undefined)
        physical.set(directory, (held = watcherRegistrationPath(directory)));
      return path.join(held, path.basename(location));
    };
    syncWatchers(
      this.fileWatchers,
      files,
      (location, key, current) => {
        const watcher = this.openMemberWatch(
          location,
          registrationPath(location, key),
          current,
        );
        created.push(key);
        return watcher;
      },
      this.memberWatchFailed.bind(this),
      () => !this.closed,
    );
    return created.filter((key) => this.fileWatchers.has(key));
  }

  /** Keep the registration's path cache out of both listeners (#3528). */
  private openMemberWatch(
    location: string,
    registration: string,
    current: () => boolean,
  ): DirectoryWatcher {
    // Windows watches a file through its directory, which can go or move.
    const directory =
      this.backend.platform === "win32"
        ? path.dirname(registration)
        : undefined;
    const identity =
      directory === undefined ? undefined : directoryIdentity(directory);
    let network = false;
    const lookAgain = () =>
      this.lookAgain("file", location, () => {
        this.beginLexicalTransaction();
        this.decideFile(location, false);
      });
    const watcher = this.openFileWatch(
      registration,
      { persistent: true },
      () => {
        if (!current()) return;
        this.endedWatches.file.delete(location);
        const moved = this.attempt(() => {
          this.beginLexicalTransaction();
          // A per-file watcher fires on any filesystem attention its target
          // receives, and it carries no filename to distinguish an edit from
          // a touch. It answers the same question the unnamed directory event
          // answers, so it answers it the same way: from the bytes.
          return this.decideFile(location, true);
        }, location);
        if (moved !== true && network) lookAgain();
      },
    );
    network = this.isServed(path.dirname(location));
    if (network) lookAgain();
    if (directory !== undefined)
      this.watchedDirectories.set(watcher, { identity, location: directory });
    return watcher;
  }

  private memberWatchFailed(
    location: string,
    error: unknown,
    missing?: (key: string) => boolean,
    _ended?: true,
    watcher?: DirectoryWatcher,
  ): void {
    if (watcher === undefined) {
      // Still wanted until a build reports the members without it.
      if (
        missing === undefined &&
        this.endedWatches.file.has(location) &&
        !fs.existsSync(location)
      ) {
        this.missed ??= "watch";
        return;
      }
    } else {
      const gone = this.endedWithDirectory(watcher, error);
      this.reopenLater();
      if (this.reopensEnded("file", location) || gone)
        this.attempt(() => {
          this.beginLexicalTransaction();
          // It opens the watch again where the file has another owner now.
          if (gone) this.decideFile(location, true);
          if (!this.fileWatchers.has(this.pathKey(location)))
            this.rearmFileWatchers([location], true);
        }, location);
      if (gone) return;
    }
    if (missing !== undefined) {
      for (const key of this.reloadFiles.keys())
        if (missing(key)) return this.lose(location, error, true, "watch");
    } else if (this.reloadFiles.has(this.pathKey(location)))
      return this.lose(location, error, true, "watch");
    this.lose(location, error, undefined, "watch");
  }

  /**
   * Report a tracked file if it moved, whichever watch named it.
   *
   * @returns Whether it moved.
   */
  private decideFile(location: string, strong: boolean): boolean {
    const movement = this.compilerFileMovement(location, strong);
    if (movement.owner) this.rearmFileWatchers([location], true);
    const moved = this.compilerMovementReports(location, movement);
    if (moved) this.reportCompilerFileChange(location);
    return moved;
  }

  /**
   * Open the watches that hear edits early, where the event streams serve: one
   * for each project's root, and one for each outermost directory outside them
   * that holds a listed input. A package's own files are left to the streams.
   * One that failed or ended is opened again by the next refresh.
   */
  private syncEarlyWatchers(): void {
    const open = this.openEarlyWatch;
    const topology = this.resolved;
    if (
      open === undefined ||
      topology === undefined ||
      this.closed ||
      this.backend.platform !== "darwin" ||
      !this.backend.streams()
    )
      return;
    if (this.earlyDirectories?.topology !== topology) {
      this.beginLexicalTransaction();
      const directories = new Map<string, string>();
      for (const directory of [
        ...topology.members.projects.map(({ project }) => project.root),
        ...topology.members.directories.keys(),
      ])
        if (!directory.split(path.sep).includes("node_modules"))
          directories.set(this.pathKey(directory), directory);
      const outermost = WatchPaths.outermostDirectories(
        directories,
        this.lexicalIdentities,
      );
      for (const key of [...directories.keys()])
        if (!outermost.has(key)) directories.delete(key);
      this.earlyDirectories = { directories, topology };
    }
    syncWatchers(
      this.earlyWatchers,
      this.earlyDirectories.directories,
      (location, _key, current) =>
        open(
          watcherRegistrationPath(location),
          { persistent: true, recursive: true },
          (_event, filename) => {
            if (filename !== null && current())
              this.attempt(
                () => this.hearEarly(path.resolve(location, filename)),
                location,
              );
          },
        ),
      () => {
        // The streams hear what this watch would have.
      },
      () => !this.closed,
    );
  }

  /**
   * Decide a tracked file an early watch named. Its metadata tells whether it
   * moved, and any other file is left to the streams, so an install or a build
   * that writes many files costs one lookup for each.
   */
  private hearEarly(named: string): void {
    if (this.closed || this.rootListingPending()) return;
    const index = this.trackedFilesIndex();
    const resolved = resolveFilesystemPath(named);
    if (!CompilerTrackedFilesIndex.isAscii(resolved)) {
      if (!index.nonAscii.has(named)) return;
      this.beginLexicalTransaction();
      this.decideFile(named, false);
      return;
    }
    const files = index.byLower.get(resolved.toLowerCase());
    if (files === undefined || files.length === 0) return;
    this.beginLexicalTransaction();
    for (const file of [...files]) this.decideFile(file, false);
  }

  /**
   * Compare a tracked file with its last observed bytes and physical owner.
   *
   * A named event reads the bytes even when time and size stayed still. A
   * registration scan reads only a file whose metadata or owner moved, so an
   * unrelated event does not read the whole Program. A watch that lost the
   * names of its changes compares the same metadata without holding this thread
   * (`recoverLostNames`).
   *
   * Equal bytes that were written again are announced on their own: a build
   * that ran meanwhile may have read what stood between the two.
   */
  private compilerFileMovement(
    location: string,
    strong = false,
  ): CompilerFileMovement {
    const key = this.pathKey(location);
    const previous = this.compilerFileSnapshots.get(key);
    if (
      !strong &&
      WatchFileSnapshot.holds(previous, this.snapshots.stat(location))
    )
      return { content: false, owner: false };
    const read = this.snapshots.read(location);
    const snapshot = WatchFileSnapshot.stamp(read.stats, read.fingerprint);
    this.compilerFileSnapshots.set(key, snapshot);
    this.announceRewrite(
      location,
      this.rewriteTime(previous, snapshot, read.stats),
    );
    return {
      content:
        previous === undefined
          ? snapshot.fingerprint !== ""
          : previous.fingerprint !== snapshot.fingerprint,
      owner: previous?.owner !== snapshot.owner,
    };
  }

  /**
   * When a file was written again with the bytes last observed. Only the caller
   * knows whether a build could have read the bytes between
   * (samchon/ttsc#2306).
   */
  private rewriteTime(
    previous: WatchFileSnapshot.Stamp | undefined,
    current: WatchFileSnapshot.Stamp,
    stats: fs.BigIntStats | undefined,
  ): number | undefined {
    if (
      this.callbacks.onRewrite === undefined ||
      previous === undefined ||
      current.fingerprint === "" ||
      previous.fingerprint !== current.fingerprint ||
      (previous.content === current.content && previous.owner === current.owner)
    )
      return undefined;
    return WatchFileSnapshot.changedAt(stats);
  }

  private announceRewrite(
    location: string,
    changedAt: number | undefined,
  ): void {
    if (changedAt === undefined) return;
    this.callbacks.onRewrite?.(
      { kind: this.classifyCompilerInput(location), path: location },
      ...this.moments(location, changedAt),
    );
  }

  /**
   * Report an input that a plugin or a package names, with the moment of its
   * change. The load of a build can write such a file itself, so the launcher
   * compares that moment with its builds (samchon/ttsc#3903).
   *
   * @param changedAt The time that the input tells. One that is gone tells
   *   none. The folder that lost it then answers, or at last the present.
   */
  private reportLoadInput(
    change: WatchInputChange,
    location: string,
    changedAt: number | undefined,
  ): void {
    const place = changedAt === undefined ? path.dirname(location) : location;
    this.callbacks.onInputChange(
      change,
      ...this.moments(
        place,
        changedAt ?? this.ownEntryTime(place) ?? Date.now(),
      ),
    );
  }

  /**
   * A time that a drive tells, and the latest moment of the change by the clock
   * of this computer where that differs (`LocalEntryTimes`).
   */
  private moments(
    location: string,
    changedAt: number,
  ): [changedAt: number, seenAt?: number] {
    const seenAt = this.entryTimes.changedAt(location, changedAt);
    return seenAt === undefined || seenAt === changedAt
      ? [changedAt]
      : [changedAt, seenAt];
  }

  /** A config's physical replacement can change resolution with equal bytes. */
  private compilerMovementReports(
    location: string,
    movement: CompilerFileMovement,
  ): boolean {
    return (
      movement.content ||
      (movement.owner && this.classifyCompilerInput(location) === "config")
    );
  }

  private syncDirectoryWatchers(): boolean {
    this.settleLinks();
    let desired: ReadonlyMap<string, string>;
    if (
      this.backend.platform === "win32" &&
      this.observedDirectories.size === 0 &&
      this.outermost?.source === this.directories &&
      this.outermost.included === this.includedDirectories
    ) {
      desired = this.outermost.desired;
    } else {
      const next = new Map(this.directories);
      for (const [key, location] of this.includedDirectories)
        if (!next.has(key)) next.set(key, location);
      if (this.observedDirectories.size !== 0) {
        for (const [key, location] of this.observedDirectories) {
          if (
            this.snapshots.stat(location)?.isDirectory() !== true ||
            this.isCompilerOutputDirectory(location)
          ) {
            this.observedDirectories.delete(key);
            continue;
          }
          next.set(key, location);
        }
      }
      if (this.linkHolders !== this.directories) {
        this.linkHolders = this.directories;
        this.links.retain(next.values());
      }
      if (this.backend.platform === "win32") {
        const population = [...next.keys()].join("\0");
        const source =
          this.observedDirectories.size === 0 ? this.directories : undefined;
        if (this.outermost?.population === population) {
          for (const key of [...next.keys()])
            if (!this.outermost.keys.has(key)) next.delete(key);
          this.outermost = {
            desired: next,
            included: this.includedDirectories,
            keys: this.outermost.keys,
            population,
            source,
          };
        } else {
          const outermost = WatchPaths.outermostDirectories(
            next,
            this.lexicalIdentities,
            process.platform,
            (location) => this.links.has(location),
          );
          for (const key of [...next.keys()])
            if (!outermost.has(key)) next.delete(key);
          this.outermost = {
            desired: next,
            included: this.includedDirectories,
            keys: outermost,
            population,
            source,
          };
        }
      }
      desired = next;
    }
    this.wantedDirectories = desired;
    retainWatchRetries(this.endedWatches.compiler, desired);
    const heard = [...this.directoryWatchers.keys()];
    const { registered } = this.syncInputDirectories(
      this.directoryWatchers,
      desired,
      "compiler",
      this.backend.platform === "win32",
      (location, error, lost) => {
        // A lost config or response file can change execution selection.
        for (const file of this.reloadFiles.keys())
          if (lost(path.dirname(file)))
            return this.lose(location, error, true, "watch");
        this.lose(location, error, undefined, "watch");
      },
      // Decided as lost names: opened again, then searched for what it missed.
      (location) =>
        this.deferNotification({
          changed: undefined,
          gap: true,
          lane: "compiler",
          location,
          rename: true,
        }),
    );
    // One that left can be what heard an input of a descriptor.
    if (heard.some((key) => !this.directoryWatchers.has(key)))
      this.descriptorInputs.recheck();
    return registered;
  }

  /**
   * Whether a watch the system ended after it was open is opened again at once.
   *
   * Every edit below it until then would start no build. One that ends again
   * without an event in between waits for `reopenLater`: a backend that ends
   * every watch it opens would otherwise keep this thread busy. One whose
   * directory went (`endedWithDirectory`) is opened again each time, since each
   * end is a new change.
   */
  private reopensEnded(
    lane: "file" | "plugin" | PendingNotification["lane"],
    location: string,
  ): boolean {
    const ended = this.endedWatches[lane];
    if (this.closed || ended.has(location)) return false;
    ended.add(location);
    return true;
  }

  /**
   * Look later whether everything the system ended is open again, and open what
   * is not.
   *
   * The first look comes after a second. Each one that finds a closed watch
   * doubles the delay, up to a minute, so a network drive that comes back is
   * heard again without a build, and a backend that ends every watch costs
   * little (samchon/ttsc#3803). A look that finds everything open is the last.
   *
   * The delay starts once the last look has ended. A drive that is gone can
   * block a lookup for longer than the delay, and the next look would then be
   * due at once, again and again.
   */
  private reopenLater(lane?: "plugin" | PendingNotification["lane"]): void {
    if (this.closed) return;
    const reopening = (this.reopening ??= {
      delay: FIRST_REOPENING_MS,
      lanes: new Set(),
      told: new Map<string, boolean>(),
      trying: false,
    });
    if (lane !== undefined) reopening.lanes.add(lane);
    if (reopening.trying) return;
    reopening.cancel ??= this.later(() => {
      reopening.cancel = undefined;
      reopening.trying = true;
      // A look that failed says nothing about what is open.
      if (this.attempt(() => this.reopenClosed(reopening)) === false) {
        this.reopening = undefined;
        return;
      }
      reopening.delay = Math.min(reopening.delay * 2, LONGEST_REOPENING_MS);
      // What it asked for is opened in the next check phase. A timer started
      // there would still count from before it (`uv_now`).
      setImmediate(() =>
        setImmediate(() => {
          reopening.trying = false;
          if (this.reopening === reopening) this.reopenLater();
        }),
      );
    }, reopening.delay);
  }

  /**
   * Open every watch that is still closed. A directory or file that is missing
   * is only waited for: its absence was decided when its watch ended. One that
   * fails keeps none of the others closed.
   *
   * @returns Whether anything was closed.
   */
  private reopenClosed(reopening: Reopening): boolean {
    this.beginLexicalTransaction();
    const directories = [...this.endedWatches.compiler].filter(
      (location) => !this.directoryWatchers.has(this.pathKey(location)),
    );
    const watched =
      this.endedWatches.file.size === 0 ? undefined : this.watchedFiles();
    const files = [...this.endedWatches.file].filter((location) => {
      const key = this.pathKey(location);
      return watched!.has(key) && !this.fileWatchers.has(key);
    });
    // A drive out of reach leaves no directory to list, so the inputs are asked.
    const plugins =
      reopening.lanes.has("plugin") && !this.pluginDirectoriesSettled
        ? this.extraInputs
        : [];
    const projectInputs =
      reopening.lanes.has("project-input") && !this.projectInputWatchersReady;
    // These register in a decision of their own, after this one.
    const places = this.placeOwners.filter((owner) => owner.reopen());
    if (
      directories.length === 0 &&
      files.length === 0 &&
      plugins.length === 0 &&
      !projectInputs &&
      places.length === 0
    )
      return false;
    for (const location of directories)
      if (WatchPaths.isDirectory(location))
        this.deferNotification({
          changed: undefined,
          gap: true,
          lane: "compiler",
          location,
          rename: true,
        });
    for (const location of files)
      if (fs.existsSync(location))
        this.attempt(() => {
          this.rearmFileWatchers([location], true);
          if (this.fileWatchers.has(this.pathKey(location)))
            this.decideFile(location, true);
        }, location);
    for (const location of plugins) this.notePluginNotification(location);
    // What it registers is compared after this turn.
    if (projectInputs)
      this.attempt(() => {
        this.expireProjectInputRejections();
        this.syncProjectInputWatchers();
      }, this.projectInputs.root);
    return true;
  }

  /**
   * Look at a place on a network drive once more when no answer can be old.
   *
   * Windows answers the size and time of a file, its absence and the entries of
   * a folder from what the server said up to ten seconds ago. Something written
   * there since can therefore look unmoved or absent, and nothing would ask
   * again (samchon/ttsc#3802). That matters when a watch opens, when it loses
   * names, and when an event names something that did not seem to move.
   *
   * A watch tells whether its folder lies on a network when it opens, so no
   * event asks for that. One look serves everything that asked within the spare
   * second of the timer, and what asks later waits for the next one. A place
   * that keeps asking therefore cannot put its look off, and one whose look
   * fails keeps no other from its own.
   */
  private lookAgain(lane: string, location: string, look: () => void): void {
    if (this.closed) return;
    const joins =
      this.looksTimer === undefined ||
      Date.now() - this.looksTimer.startedAt < NETWORK_SPARE_MS;
    (joins ? this.looks : this.laterLooks).set(`${lane}\0${location}`, () =>
      this.attempt(look, location),
    );
    if (this.looksTimer === undefined) this.waitToLook();
  }

  private waitToLook(): void {
    const cancel = this.later(() => {
      const { looks } = this;
      this.looksTimer = undefined;
      this.looks = this.laterLooks;
      this.laterLooks = new Map();
      if (this.looks.size !== 0) this.waitToLook();
      for (const look of looks.values()) look();
    }, NETWORK_CACHE_MS + NETWORK_SPARE_MS);
    this.looksTimer = { cancel, startedAt: Date.now() };
  }

  /** What a watch of places needs to look again on a network drive. */
  private networkLooks(lane: string): {
    lookAgain: (directory: string, look: () => void) => void;
    network: (directory: string) => boolean;
  } {
    return {
      lookAgain: (directory, look) => this.lookAgain(lane, directory, look),
      network: (directory) => this.isServed(directory),
    };
  }

  /**
   * Whether the system may answer for a watched directory from what a server
   * said earlier. A link can lead there, so each one is asked for itself.
   */
  private isServed(directory: string): boolean {
    const served = this.backend.network?.(directory) === true;
    if (served) this.entryTimes.serves(directory);
    return served;
  }

  /**
   * Decide an event of a network drive again, or search the whole folder of its
   * watch where the names were lost or too many of them wait.
   */
  private askAgain(notification: PendingNotification): void {
    if (notification.network !== true || notification.again === true) return;
    const { lane, location, own } = notification;
    const whole =
      notification.changed === undefined ||
      this.looks.size + this.laterLooks.size >= MAX_LOST_NAMES;
    if (whole && lane === "project-input")
      return this.lookAgain(lane, location, () =>
        this.scheduleProjectInputPostRegistrationReconciliation(),
      );
    const again: PendingNotification = whole
      ? {
          again: true,
          changed: undefined,
          gap: true,
          lane,
          location,
          rename: true,
        }
      : { ...notification, again: true };
    this.lookAgain(
      own === true ? `${lane} own` : lane,
      again.changed ?? location,
      () => this.deferNotification(again),
    );
  }

  /**
   * Whether a watch ended because its directory was removed, moved or replaced.
   *
   * On Windows the watch of such a directory ends (`endWatchWithDirectory`),
   * where the other systems name the directory. That is news about the
   * directory and no failed watch: what it held is compared as after lost
   * names, and nothing is missed. Told as an error, it would make every later
   * edit load the whole Program (samchon/ttsc#2996).
   *
   * A directory that cannot be read may still stand, and its edits go unheard.
   * Its watch failed like any other (samchon/ttsc#3997).
   *
   * @param watcher The handle that ended, after leaving the live registry.
   * @param error What it ended with. Windows can refuse to read a directory
   *   whose removal is not finished, and an end for a missing path then tells
   *   that it went.
   */
  private endedWithDirectory(
    watcher: DirectoryWatcher,
    error: unknown,
  ): boolean {
    const removed = isMissingPathError(error);
    const opened = this.watchedDirectories.get(watcher);
    return [opened, opened?.parent].some(
      (directory) =>
        directory?.identity !== undefined &&
        directoryIdentity(
          directory.location,
          removed ? undefined : directory.identity,
        ) !== directory.identity,
    );
  }

  /**
   * All directory lanes must preserve rename and gap flags through batching.
   *
   * @param reopen Opens a watch again that the system ended after it was open;
   *   without it, `onError` does. It also reconciles what a compiler directory
   *   held that was removed or replaced, which is then no error. Project inputs
   *   have a reconciliation of their own for that.
   */
  private syncInputDirectories(
    watchers: Map<string, DirectoryWatcher>,
    desired: ReadonlyMap<string, string>,
    lane: PendingNotification["lane"],
    recursive: boolean,
    onError: InputDirectoryFailure,
    reopen?: (location: string) => void,
  ): { complete: boolean; registered: boolean } {
    const created: string[] = [];
    const complete = syncWatchers(
      watchers,
      desired,
      (location, key, active) => {
        const watcher = this.openInputDirectory(
          location,
          lane,
          recursive,
          active,
        );
        created.push(key);
        return watcher;
      },
      this.inputDirectoryFailed.bind(this, lane, recursive, onError, reopen),
      () => !this.closed,
      // Only a recursive watch hears what lies deeper.
      recursive ? isProjectInputPathIdentityWithin : undefined,
    );
    return { complete, registered: created.some((key) => watchers.has(key)) };
  }

  /**
   * Open the watch of one folder. What must hold for every folder is decided
   * here, whatever the watch is for (samchon/ttsc#4027).
   *
   * The folder's identity is read before its physical path and before the watch
   * opens. A folder replaced in between then differs from the recorded one, and
   * its watch is renewed.
   *
   * An event belongs to one registration, even during setup, and one that comes
   * after its registration was replaced is dropped. Any other event proves that
   * a watch the system had ended is open again.
   *
   * Whether a server holds the folder is asked after the watch opened. The
   * place answered just then, so the question cannot wait for a lost drive.
   *
   * @param lane What the watch is for.
   * @param recursive Whether the watch hears what lies deeper.
   * @param place The folder, and the parent whose end is its end too. A caller
   *   that names no `registration` has the folder watched under its physical
   *   path, and the live watch keeps that path.
   * @param listener `current` tells whether this registration still holds, and
   *   `hear` takes each event of one that does. `told` takes every event first,
   *   for the log.
   * @param served Whether a server holds the folder.
   */
  private openFolderWatch(
    lane: PendingNotification["lane"] | "plugin",
    recursive: boolean,
    { location, parent, registration }: Omit<WatchedDirectory, "identity">,
    listener: {
      current: () => boolean;
      hear: (event: FolderEvent, folder: OpenedFolder) => void;
      told?: (event: FolderEvent, current: boolean) => void;
    },
    served: () => boolean,
  ): OpenedFolder & { watcher: DirectoryWatcher } {
    const folder: OpenedFolder = {
      identity: directoryIdentity(location),
      network: false,
      registration: registration ?? watcherRegistrationPath(location),
    };
    const watcher = this.openDirectoryWatch(
      folder.registration,
      recursive,
      (event, filename, gap = false) => {
        const told: FolderEvent = { event, filename, gap };
        const current = listener.current();
        listener.told?.(told, current);
        if (!current) return;
        this.endedWatches[lane].delete(location);
        listener.hear(told, folder);
      },
    );
    this.watchedDirectories.set(watcher, {
      identity: folder.identity,
      location,
      parent,
      registration:
        registration === undefined ? folder.registration : undefined,
    });
    folder.network = served();
    return { ...folder, watcher };
  }

  private openInputDirectory(
    location: string,
    lane: PendingNotification["lane"],
    recursive: boolean,
    active: () => boolean,
  ): DirectoryWatcher {
    const { identity, network, registration, watcher } = this.openFolderWatch(
      lane,
      recursive,
      { location },
      {
        current: active,
        hear: (
          { event, filename, gap },
          { identity, network, registration },
        ) => {
          // Inotify and FSEvents can report loss of the directory itself
          // by its own name, or its target's name behind a link. A real
          // child can have that name too. Compare the opened directory
          // before routing the event to any cache or member (#2906, #3226).
          // A Windows watch hears its own name only when the directory was
          // renamed in letter case alone (`endWatchWithDirectory`).
          if (
            lane === "compiler" &&
            event === "rename" &&
            filename !== null &&
            (this.backend.platform === "win32"
              ? filename.toLowerCase() ===
                path.basename(registration).toLowerCase()
              : filename === path.basename(location) ||
                filename === path.basename(registration))
          ) {
            const current = directoryIdentity(location);
            if (identity !== undefined && current === identity)
              this.deferOwnRename(location, filename, network);
            else if (this.backend.platform !== "win32") {
              this.deferNotification({
                changed: location,
                gap,
                lane,
                location,
                network,
                rename: true,
              });
              // Without both identities keep both interpretations.
              if (identity !== undefined && current !== undefined) return;
            }
          }
          this.deferNotification({
            gap,
            lane,
            location,
            network,
            changed:
              filename === null ? undefined : path.resolve(location, filename),
            rename: event === "rename",
          });
        },
        // The log tells an event that was left out from one that never came.
        told: this.debugs
          ? (event, current) =>
              this.reportWatch("told", { current, ...event, lane, location })
          : undefined,
      },
      () => this.isServed(location),
    );
    // Nothing told what came before the watch, and it can look absent.
    this.askAgain({
      changed: undefined,
      gap: true,
      lane,
      location,
      network,
      rename: true,
    });
    if (this.debugs)
      this.reportWatch("opened", { identity, lane, location, registration });
    return watcher;
  }

  /**
   * Ask whether a watched directory, which stands where it stood, has another
   * letter case now. Its parent's watch tells that too, but nothing hears the
   * parent of a package linked from outside the project.
   *
   * Where names compare exactly the event names a child, and only a macOS
   * stream has to look at its own path.
   *
   * @param name The new name on Windows, and elsewhere the one the watch was
   *   opened under.
   */
  private deferOwnRename(
    location: string,
    name: string,
    network: boolean,
  ): void {
    if (
      this.backend.platform === "darwin" ||
      this.caseObservations(path.dirname(location)) === false
    )
      this.deferNotification({
        changed: path.join(path.dirname(location), name),
        gap: false,
        lane: "compiler",
        location,
        network,
        own: true,
        rename: true,
      });
  }

  private inputDirectoryFailed(
    lane: PendingNotification["lane"],
    recursive: boolean,
    onError: InputDirectoryFailure,
    reopen: ((location: string) => void) | undefined,
    location: string,
    error: unknown,
    missing?: (key: string) => boolean,
    _ended?: true,
    watcher?: DirectoryWatcher,
  ): void {
    if (lane === "project-input") this.projectInputWatchersReady = false;
    // A watched directory that was replaced can end its watch instead of
    // naming the replacement.
    this.forgetHeldDirectories();
    this.links.forget();
    if (watcher === undefined) {
      if (this.debugs)
        this.reportWatch("refused", { error: String(error), lane, location });
      // Still wanted until a build reports the members without it.
      if (
        missing === undefined &&
        lane === "compiler" &&
        this.endedWatches[lane].has(location) &&
        !WatchPaths.isDirectory(location)
      ) {
        this.missed ??= "watch";
        return;
      }
    } else {
      const gone = this.endedWithDirectory(watcher, error);
      if (this.debugs)
        this.reportWatch("ended", {
          error: String(error),
          gone,
          lane,
          location,
        });
      this.reopenLater(lane);
      if (gone && lane === "project-input") {
        // The declarations are watched where they stand now, then compared.
        this.scheduleProjectInputWatcherRecovery();
        this.scheduleProjectInputPostRegistrationReconciliation();
        return;
      }
      if (reopen !== undefined) {
        if (this.reopensEnded(lane, location) || gone) reopen(location);
        if (gone) return;
      }
    }
    // A limit leaves every skipped registration uncovered. Query only
    // reload declarations and their distinct recursive ancestors (#3325).
    if (missing !== undefined)
      return onError(
        location,
        error,
        recursive ? this.atOrBelow(missing) : missing,
        undefined,
      );
    const key =
      lane === "compiler"
        ? this.pathKey(location)
        : this.attempt(
            () => this.projectInputIdentities().resolve(location).key,
            location,
          );
    onError(
      location,
      error,
      // One that cannot be told apart counts for every declaration.
      key === undefined
        ? () => true
        : recursive
          ? (candidate) => isProjectInputPathIdentityWithin(key, candidate)
          : (candidate) => candidate === key,
      key,
      watcher !== undefined,
    );
  }

  /**
   * Decide a notification in the event loop's check phase, together with every
   * other notification the same poll iteration delivered (samchon/ttsc#1741).
   *
   * One filesystem change usually arrives as several notifications, rename and
   * change or create and modify, and each listed the compiler inputs or
   * rescanned the project inputs again. Identical notifications of one lane,
   * location and path merge, keeping a rename or a gap any of them carried, and
   * the batch refreshes compiler membership once after deciding them all. The
   * refresh therefore starts after every notification it absorbs, and one
   * delivered later schedules another batch.
   *
   * Configured cache paths can reject writes here. Resolve their physical
   * targets once per batch because an unwatched link may move (#2308, #3110).
   */
  private deferNotification(notification: PendingNotification): void {
    if (this.closed) return;
    if (notification.changed === undefined) this.askAgain(notification);
    const key = [
      notification.lane,
      notification.location,
      notification.changed ?? "",
      notification.own === true ? "own" : "",
    ].join("\0");
    const pending = this.pendingNotifications.get(key);
    if (
      pending !== undefined &&
      // What was told now is compared by its bytes.
      (pending.again !== true || notification.again === true) &&
      (pending.rename || !notification.rename) &&
      (pending.gap || !notification.gap)
    )
      return;
    if (
      notification.changed !== undefined &&
      this.passesOverOwnWrite(
        notification.changed,
        this.ownWriteDirectories(false),
      )
    )
      return;
    // A directory that only names itself was not replaced.
    if (notification.own !== true) this.forgetReplacedDirectory(notification);
    if (pending !== undefined) {
      pending.rename ||= notification.rename;
      pending.gap ||= notification.gap;
      pending.again &&= notification.again;
      pending.network ||= notification.network;
      return;
    }
    this.pendingNotifications.set(key, { ...notification });
    if (this.pendingNotifications.size === 1)
      setImmediate(() => this.attempt(() => this.decideNotifications()));
  }

  /**
   * Whether a named event is a write in ttsc's own build cache for this project
   * (samchon/ttsc#1954).
   *
   * Nothing there is a compiler or project input. ttsc writes clock probes,
   * identity listings, use markers and answers there while it proves plugin
   * sources, and Go writes its objects there while ttsc builds a plugin. Each
   * such write listed the program again or rescanned the project inputs, so a
   * rebuild ended with several listings. A plugin input, a tracked compiler
   * file or a declared project-input file at or below the path is still heard,
   * and so is an input of a descriptor.
   */
  private passesOverOwnWrite(
    changed: string,
    ownWrites: readonly string[],
  ): boolean {
    const identities = this.lexicalIdentities;
    if (
      !ownWrites.some((directory) =>
        WatchPaths.isPathWithin(directory, changed, identities),
      ) ||
      this.isPluginInput(changed) ||
      this.descriptorInputs.concerns(changed)
    )
      return false;
    if (
      CompilerTrackedFilesIndex.holdsCompilerInput(
        this.trackedFilesIndex(),
        this.files,
        changed,
        identities,
      )
    )
      return false;
    if (
      this.projectInputs.files.length === 0 &&
      !this.projectInputs.reloadFiles?.length
    )
      return true;
    const folded = resolveFilesystemPath(changed).toLowerCase();
    const holds = (file: string): boolean =>
      resolveFilesystemPath(file).toLowerCase().startsWith(folded) &&
      WatchPaths.isPathWithin(changed, file, identities);
    for (const file of this.projectInputs.files) if (holds(file)) return false;
    for (const file of this.projectInputs.reloadFiles ?? [])
      if (holds(file)) return false;
    return true;
  }

  /**
   * The directories ttsc owns in this project's build cache, in each spelling
   * an event can name them by: the cache root, a ttsc-dedicated Go build cache
   * and the private directory of the nearest installation, which can lie
   * outside the cache root. They are resolved for the root the build reports
   * (`setProjectInputs`), or the configured one before that. A link can move
   * even when the project root stays the same.
   *
   * @param lookUp Whether to include the current physical targets.
   */
  private ownWriteDirectories(lookUp: boolean = true): readonly string[] {
    const root = this.projectDirectory();
    let owned = this.ownWrites;
    if (owned?.root !== root) {
      let paths: ReturnType<typeof resolveSourceBuildCachePaths>;
      try {
        paths = resolveSourceBuildCachePaths(
          root,
          this.options.cacheDir,
          SidecarEnvironment.merge(process.env, this.options.env),
        );
      } catch {
        return [];
      }
      const lexical = [path.resolve(paths.root)];
      if (paths.goBuildRootSource !== "GOCACHE")
        lexical.push(path.resolve(paths.goBuildRoot));
      const temporary = systemTempOutsideProject.presentInstallationTemp(root);
      if (temporary !== undefined) lexical.push(temporary);
      owned = { lexical: [...new Set(lexical)], root };
      this.ownWrites = owned;
    }
    if (!lookUp) return owned.lexical;
    let all: string[] | undefined;
    for (const directory of owned.lexical) {
      try {
        const target = nativeRealpath(directory);
        if (!(all ?? owned.lexical).includes(target))
          (all ??= [...owned.lexical]).push(target);
      } catch {
        // An unavailable target cannot claim events under its old spelling.
      }
    }
    return all ?? owned.lexical;
  }

  /** The root the build reports, or the configured one before that. */
  private projectDirectory(): string {
    return (
      this.projectInputs.root ||
      this.options.projectRoot ||
      (this.options.tsconfig === undefined
        ? this.options.cwd
        : path.dirname(path.resolve(this.options.cwd, this.options.tsconfig)))
    );
  }

  /**
   * Ask the server that holds the project for its time. The file written for it
   * can have created the directory it lies in, so the directories of ttsc's own
   * writes are resolved again.
   */
  private readServerClock(): ReadonlyMap<bigint, bigint> {
    const times =
      this.backend.clock?.(this.projectDirectory()) ??
      new Map<bigint, bigint>();
    if (times.size !== 0) this.ownWrites = undefined;
    return times;
  }

  private decideNotifications(): void {
    const arrived = [...this.pendingNotifications.values()];
    this.pendingNotifications.clear();
    if (this.closed) return;
    // Every path in the batch sees the same cache targets.
    const ownWrites = this.ownWriteDirectories();
    const pending = arrived.filter(
      ({ changed }) =>
        changed === undefined || !this.passesOverOwnWrite(changed, ownWrites),
    );
    if (this.debugs)
      for (const { changed, gap, lane, location, rename } of arrived)
        this.reportWatch("heard", { changed, gap, lane, location, rename });
    if (pending.length === 0) return;
    const refreshes: DirectoryRefresh[] = [];
    this.doubtLinks(pending);
    // The transaction just begun observes the disk after every notification of
    // the batch arrived, so it stands for each of them until one acts.
    const batch: ProjectInputBatch = { admission: {} };
    const finish = this.callbacks.beginNotificationBatch?.();
    try {
      for (const notification of pending)
        this.attempt(() => {
          if (notification.lane === "project-input")
            this.refreshProjectInputs(
              notification.location,
              notification.changed,
              false,
              batch,
              !notification.rename && !notification.gap,
              notification,
            );
          else
            this.decideCompilerDirectoryNotification(
              notification,
              refreshes,
              batch,
            );
        }, notification.location);
    } finally {
      // Finish before membership questions or a delivery barrier (#3304).
      finish?.();
    }
    if (refreshes.length === 0 || this.closed) return;
    this.requestMembership(refreshes);
  }

  /**
   * The directories among `created` below which the backend hears nothing yet.
   * A recursive backend hears every one below a watched directory except what
   * lies behind a link, and that too where the link leads to a place it
   * watches. A package nearer than the resolved one can appear below none.
   */
  private unheardDirectories(created: readonly string[]): readonly string[] {
    if (this.backend.platform !== "win32" || created.length === 0)
      return created;
    const heard = this.heardBy(this.directoryWatchers);
    return created.filter(
      (directory) =>
        !heard(
          isSymbolicLink(directory)
            ? watcherRegistrationPath(directory)
            : directory,
        ),
    );
  }

  /**
   * Watch directories that appeared without anything the compiler reads, where
   * the backend does not hear below them already. An entry created before the
   * watch opened announced nothing, so each directory is looked at again.
   *
   * @returns Whether one of them now needs the listing.
   */
  private observeCreatedDirectories(directories?: string[]): boolean {
    if (!directories?.length) return false;
    let holds = false;
    this.watchArrivals(
      [{ root: directories[0]!, directories, files: [], complete: true }],
      (_, now) => {
        holds = !now.complete || now.files.length !== 0;
      },
    );
    return holds;
  }

  /** Whether the root project's first membership still waits for a report. */
  private rootListingPending(): boolean {
    return this.compilerListings.values().next().value?.pending === true;
  }

  /**
   * The directories of the current topology no watcher in `watchedBefore`
   * heard, or all of them when nothing heard any.
   */
  private newlyCoveredDirectories(
    watchedBefore: ReadonlyMap<string, unknown> | undefined,
  ): Map<string, string> {
    const covered = new Map<string, string>();
    const heard =
      watchedBefore === undefined ? undefined : this.heardBy(watchedBefore);
    for (const [key, directory] of this.directories)
      if (heard === undefined || !heard(directory, key))
        covered.set(key, directory);
    return covered;
  }

  /**
   * Whether a watcher of `watched` heard a directory: it is one of them, or,
   * under the recursive Windows backend, lies below one with no link between.
   * Each ancestor's answer is kept, so directories sharing a chain walk it once
   * (#2013).
   */
  private heardBy(
    watched: ReadonlyMap<string, unknown>,
  ): (directory: string, key?: string) => boolean {
    const answers = new Map<string, boolean>();
    const heard = (
      directory: string,
      key = this.pathKey(directory),
    ): boolean => {
      const known = answers.get(key);
      if (known !== undefined) return known;
      let answer = watched.has(key);
      if (!answer && this.backend.platform === "win32") {
        const parent = path.dirname(directory);
        answer =
          parent !== directory &&
          !(this.directories.has(key)
            ? this.links.has(directory)
            : isSymbolicLink(directory)) &&
          heard(parent);
      }
      answers.set(key, answer);
      return answer;
    };
    return heard;
  }

  /**
   * Whether the directories a registration newly covered may hold a compiler
   * input the membership behind the watch never read (#2016). An entry counts
   * when its name is one a watch event for it would list for
   * (`compilerMayReadName`), and the walk enters what the registered watchers
   * hear (`syncDirectoryWatchers` registers recursively on Windows only), so
   * the window admits what the steady watch does (#2065).
   */
  private registrationMayHideInputs(
    directories: ReadonlyMap<string, string>,
    heardBefore: ReadonlyMap<string, unknown> | undefined,
  ): boolean {
    const extensions = this.trackedFilesIndex().extensions;
    const mapped = this.resolved?.mapped ?? [];
    const heard =
      heardBefore === undefined ? undefined : this.heardBy(heardBefore);
    const ownWrites = this.ownWriteDirectories();
    return registeredDirectoriesMayHoldInputs({
      changedAt: (location) => this.entryChangedAt(location),
      readEntries: this.snapshots.readEntries,
      directories: directories.values(),
      recursive: this.backend.platform === "win32",
      // Outputs and ttsc's own build cache hold nothing the compiler reads,
      // however recently a build wrote there.
      settled: (directory) => {
        const key = this.pathKey(directory);
        return (
          directories.has(key) ||
          this.isCompilerOutputDirectory(directory) ||
          ownWrites.some((owned) =>
            WatchPaths.isPathWithin(owned, directory, this.lexicalIdentities),
          ) ||
          (heard !== undefined && heard(directory, key))
        );
      },
      respelled: (directory) => this.goesByAnotherName(directory),
      known: (file) => {
        const key = this.pathKey(file);
        return (
          this.outputFiles.has(key) ||
          (this.files.has(key) && !this.goesByAnotherName(file, key))
        );
      },
      readable: (file) =>
        compilerMayReadName(
          file,
          (extension) => extensions.has(extension),
          mapped,
        ),
      since: this.compilerMembershipReadSince(true),
    });
  }

  /** The path under which a member, or a directory above one, is tracked. */
  private trackedEntry(key: string): string | undefined {
    return this.files.get(key) ?? this.directories.get(key);
  }

  /** Whether a listing names a tracked entry otherwise than the watch does. */
  private goesByAnotherName(
    location: string,
    key: string = this.pathKey(location),
  ): boolean {
    const tracked = this.trackedEntry(key);
    return (
      tracked !== undefined &&
      tracked !== location &&
      this.storedNames.differs(key, location, tracked)
    );
  }

  /**
   * The path of a tracked entry under the name the disk gives it now, where an
   * event names it in another letter case and that name is new to the watch
   * (samchon/ttsc#3689).
   *
   * Windows and Linux tell a move as a `rename`, so a content event asks
   * nothing. A key folds letters only where the folder ignores them, so
   * elsewhere no other name reaches a tracked entry. The batch reads a folder
   * once.
   *
   * Outside Windows a directory's own event repeats the name its watch was
   * opened under. It asks only where nothing hears the parent, whose event
   * carries the present name.
   */
  private respelledEntry(
    { changed, gap, own, rename }: PendingNotification,
    batch: ProjectInputBatch,
  ): string | undefined {
    if (
      changed === undefined ||
      (!rename &&
        !gap &&
        (this.backend.platform === "win32" ||
          this.backend.platform === "linux"))
    )
      return undefined;
    const key = this.pathKey(changed);
    const tracked = this.trackedEntry(key);
    if (
      tracked === undefined ||
      // Only Windows puts the new name into a directory's own event.
      (own === true && this.backend.platform !== "win32"
        ? this.caseObservations(path.dirname(changed)) !== false ||
          this.directoryWatchers.has(this.pathKey(path.dirname(changed)))
        : !this.storedNames.differs(key, changed, tracked))
    )
      return undefined;
    return this.storedNames.take(
      key,
      changed,
      tracked,
      (batch.listed ??= new Map()),
    );
  }

  /**
   * Decide one merged directory notification of the compiler lane. One that
   * renews no watcher and reports nothing leaves the batch's observations
   * standing for the next, as a rejected project input does (#2308).
   */
  private decideCompilerDirectoryNotification(
    notification: PendingNotification,
    refreshes: DirectoryRefresh[],
    batch: ProjectInputBatch,
  ): void {
    const admission = batch.admission;
    batch.admission = undefined;
    if (admission === undefined) this.beginLexicalTransaction();
    const { changed, location } = notification;
    const network =
      notification.network === true && notification.again !== true;
    // It takes the event from no other owner: an input can be a source too.
    this.descriptorInputs.hear(changed, network);
    if (notification.own === true) {
      const respelled = this.respelledEntry(notification, batch);
      if (respelled === undefined) this.askAgain(notification);
      if (this.backend.platform === "darwin")
        this.renewReplacedDirectories([location]);
      else if (respelled === undefined) batch.admission = admission ?? {};
      if (respelled !== undefined)
        refreshes.push({
          changed: location,
          location: path.dirname(location),
          own: true,
          respelled,
        });
      return;
    }
    // Opened before the search below, so an edit is either found or announced.
    if (
      changed === undefined &&
      this.endedWatches.compiler.has(location) &&
      WatchPaths.isDirectory(location)
    )
      this.syncDirectoryWatchers();
    const replaced = this.directoriesNamed(notification);
    if (
      changed === undefined ||
      replaced.length !== 0 ||
      isPackageManifest(changed)
    )
      this.silentImports.manifestChanged();
    this.forgetVanishedDirectories(replaced);
    this.renewReplacedDirectories(replaced);
    const pluginInput = changed ?? location;
    if (this.isPluginInput(pluginInput)) {
      this.notePluginNotification(pluginInput, network);
      return;
    }
    if (changed === undefined) {
      // A backend that lost events tells every directory it watched, and the
      // places are the same for all of them.
      if (batch.asked !== true) {
        batch.asked = true;
        this.memberLinks.hear();
        this.unresolvedImports.hear();
      }
      this.recoverLostNames(location);
      return;
    }
    // No member stands there, so the place alone decides the build.
    if (this.unresolvedImports.hear(changed, network)) {
      if (replaced.length === 0) batch.admission = admission ?? {};
      return;
    }
    // Where a package link leads decides the build; its name moves nothing else
    // unless members are named through it.
    if (
      this.memberLinks.hear(changed, network) &&
      !this.memberAncestors().has(this.pathKey(changed))
    ) {
      if (replaced.length === 0) batch.admission = admission ?? {};
      return;
    }
    const respelled = this.respelledEntry(notification, batch);
    let present = false;
    const plan = planCompilerDirectoryWatchEvent({
      changed,
      contentChangedAt: (location) =>
        this.entryTimes.changedAt(location, compilerContentChangedAt(location)),
      event: notification.rename ? "rename" : "change",
      exists: (file) => {
        const stands = fs.existsSync(file);
        present ||= stands;
        return stands;
      },
      isFile: (file) => this.snapshots.stat(file)?.isFile() === true,
      inspectDirectory: this.inspectDirectory,
      mapped: this.resolved?.mapped ?? [],
      isDirectory: WatchPaths.isDirectory,
      location,
      identities: this.lexicalIdentities,
      outputFiles: this.outputFiles,
      outputs: this.outputs.values(),
      platform: this.backend.platform,
      readSince: this.compilerMembershipReadSince,
      trackedFiles: this.files,
      trackedIndex: this.trackedFilesIndex(),
    });
    if (
      replaced.length === 0 &&
      respelled === undefined &&
      plan.changes.length === 0 &&
      !plan.refresh &&
      (plan.observe ?? []).length === 0
    ) {
      if (network && this.mayMoveMembership(changed, present))
        this.askAgain(notification);
      batch.admission = admission ?? {};
      return;
    }
    const reported = this.compilerChangesToReport(
      plan.changes,
      notification.rename,
      notification.again !== true,
    );
    // Asked again unless this answer already shows what the event told.
    if (
      network &&
      (replaced.length !== 0 ||
        this.rootListingPending() ||
        (respelled === undefined &&
          reported.length === 0 &&
          (plan.changes.length !== 0 || !present)))
    )
      this.askAgain(notification);
    for (const file of reported) this.reportCompilerFileChange(file);
    if (plan.refresh && this.recordOutsideEdit(notification)) return;
    if (
      plan.refresh ||
      respelled !== undefined ||
      this.observeCreatedDirectories(plan.observe)
    ) {
      if (this.debugs)
        this.writeDebug(
          `[ttsc:debug] compiler directory refresh ${JSON.stringify({ location, changed })}\n`,
        );
      refreshes.push({ changed, location, respelled });
      // A package.json moves module formats, exports and type roots without
      // moving membership, so a listing alone would rebuild nothing. tsc's
      // watch rebuilds for the package.json files it resolved through, which
      // lie in a member's directory or above it. Another one, such as an
      // unrelated package an install writes, reaches the Program only by
      // moving membership, which the listing reports.
      if (
        plan.refresh &&
        plan.changes.length === 0 &&
        isPackageManifest(changed) &&
        this.memberAncestors().has(this.pathKey(path.dirname(changed)))
      ) {
        this.announcedCandidates.set(
          this.pathKey(changed),
          candidateState(this.snapshots.stat(changed)),
        );
        this.callbacks.onInputChange({
          invalidate: true,
          kind: "compiler",
          path: changed,
        });
      }
    }
  }

  /**
   * Whether a name that moved nothing could have, had the system shown another
   * state. An output, or a file the compiler never reads, could not.
   */
  private mayMoveMembership(changed: string, present: boolean): boolean {
    if (
      this.outputFiles.has(this.pathKey(changed)) ||
      this.isCompilerOutputDirectory(changed)
    )
      return false;
    const { extensions } = this.trackedFilesIndex();
    return (
      // A folder that arrived may be answered as absent.
      (!present && path.extname(changed) === "") ||
      compilerMayReadName(
        path.basename(changed),
        (extension) => extensions.has(extension),
        this.resolved?.mapped ?? [],
      )
    );
  }

  /**
   * An edit in place cannot add an ordinary file to the Program (#2145).
   *
   * Save its metadata to distinguish creation from a later edit (#3045).
   *
   * Only the Windows and Linux backends separate content from appearance
   * (`planCompilerDirectoryWatchEvent`). A manifest decides resolution by its
   * content, and after a build that never reported its membership the file may
   * be one that build read, so both keep the membership decision.
   */
  private recordOutsideEdit(notification: PendingNotification): boolean {
    const { changed } = notification;
    const { platform } = this.backend;
    if (
      changed === undefined ||
      notification.rename ||
      notification.gap ||
      (platform !== "win32" && platform !== "linux") ||
      this.unreportedBuild ||
      this.rootListingPending() ||
      isPackageManifest(changed)
    )
      return false;
    let stats: fs.BigIntStats | undefined;
    try {
      stats = fs.lstatSync(changed, { bigint: true, throwIfNoEntry: false });
    } catch {
      return false;
    }
    if (!stats?.isFile()) return false;
    this.editedOutside.add(
      this.pathKey(changed),
      stats.ctimeNs > 0n ? WatchFileSnapshot.stamp(stats, "") : undefined,
    );
    return true;
  }

  /**
   * Find what changed below a watched location whose watcher lost the names, as
   * a directory watch does when its buffer overflows (#2147).
   *
   * The scan compares metadata and reads only the files whose metadata moved.
   * Names it finds created or deleted take the ordinary decision a named event
   * takes. It waits on the disk without holding this thread, so watchers keep
   * being heard, and everything lost while it runs joins one following scan.
   */
  private recoverLostNames(location: string): void {
    this.lostNames.set(this.pathKey(location), location);
    this.lostNamesScan ??= this.scanLostNames();
  }

  private async scanLostNames(): Promise<void> {
    // The notifications of one check phase share the first scan.
    await Promise.resolve();
    while (!this.closed && this.lostNames.size !== 0) {
      const locations = [...this.lostNames.values()];
      this.lostNames.clear();
      const waiting = this.scanWaiters.splice(0);
      try {
        await this.scanLocations(locations);
      } catch (error) {
        if (!this.closed) this.lose(locations[0]!, error);
      }
      for (const resolve of waiting) resolve();
    }
    this.lostNamesScan = undefined;
    // Closing left the last names unread.
    for (const resolve of this.scanWaiters.splice(0)) resolve();
  }

  /** Finish in-flight work on close without starting the next item (#3170). */
  private async scanEach<T>(
    items: readonly T[],
    lanes: number,
    work: (item: T) => Promise<void>,
    pending: () => boolean = () => !this.closed,
  ): Promise<void> {
    let cursor = 0;
    const lane = async (): Promise<void> => {
      while (cursor < items.length && pending()) {
        await work(items[cursor++]!);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(lanes, items.length) }, lane),
    );
  }

  private async scanLocations(locations: readonly string[]): Promise<void> {
    const since = this.compilerMembershipReadSince();
    // A backend that lost its queue reports every directory it watched, so
    // this compares thousands of files with thousands of directories.
    const below = this.belowAny(locations);
    const suspects: {
      before: WatchFileSnapshot.Stamp | undefined;
      after?: WatchFileSnapshot.Stamp;
      rewrittenAt?: number;
      readable: boolean;
      file: string;
      key: string;
    }[] = [];
    const names = new Set<string>();
    // A network drive can answer a stamp from before an edit. Only the two
    // stamps then tell that the edit was missed (#3717). The report adds `age`,
    // the milliseconds since the answer came.
    const compared:
      | {
          answeredAt: number;
          file: string;
          read: WatchFileSnapshot.Stamp;
          stored: WatchFileSnapshot.Stamp | undefined;
        }[]
      | undefined = this.debugs ? [] : undefined;
    await this.scanEach(
      [...this.files].filter(([, file]) => below(path.dirname(file))),
      SCAN_LANES,
      async ([key, file]) => {
        const before = this.compilerFileSnapshots.get(key);
        const stats = await this.snapshots.statAsync(file);
        if (this.closed) return;
        compared?.push({
          answeredAt: Date.now(),
          file,
          read: WatchFileSnapshot.stamp(stats, ""),
          stored: before,
        });
        const readable = stats?.isFile() === true;
        if (!readable || !WatchFileSnapshot.holds(before, stats))
          suspects.push({ before, file, key, readable });
      },
    );
    if (this.closed) return;
    await this.scanEach(suspects, READ_LANES, async (suspect) => {
      const { before, file, key } = suspect;
      if (
        !suspect.readable ||
        this.files.get(key) !== file ||
        this.compilerFileSnapshots.get(key) !== before
      )
        return;
      const read = await this.snapshots.readAsync(file);
      if (this.closed) return;
      // Leave a replacement between stat and open to membership (#3165).
      if (!read.stats?.isFile()) return;
      suspect.after = WatchFileSnapshot.stamp(read.stats, read.fingerprint);
      suspect.rewrittenAt = this.rewriteTime(before, suspect.after, read.stats);
    });
    if (this.closed) return;
    // Without the start of the read behind membership, nothing tells an entry
    // that read never saw.
    let named = since !== undefined;
    if (since !== undefined) {
      const entries = await this.scanEntries(locations, since);
      if (entries === undefined) named = false;
      else {
        for (const entry of entries) names.add(entry);
      }
    }
    if (this.closed) return;
    this.beginLexicalTransaction();
    // The lost names may include a watched directory's replacement.
    this.renewReplacedDirectories(locations, true);
    // A file can move behind a link without changing its owner or bytes.
    // An early hint can also consume the new stamp before this scan (#3226).
    // Compare the sparse registrations even for files with no suspect stamp.
    const rearm: string[] = [];
    for (const [key, file] of this.linkedFiles)
      if (!this.fileWatchers.has(key) && below(path.dirname(file)))
        rearm.push(file);
    for (const key of this.fileWatchers.keys()) {
      if (this.wantsFileWatcher(key)) continue;
      const file = this.files.get(key);
      if (file !== undefined && below(path.dirname(file))) rearm.push(file);
    }
    // Publish the stamp with its edit. A named event or a new membership
    // report can supersede either while other reads finish (#3171).
    const edits: string[] = [];
    for (const { before, after, file, key, rewrittenAt } of suspects) {
      if (this.closed) return;
      if (
        this.files.get(key) !== file ||
        this.compilerFileSnapshots.get(key) !== before
      )
        continue;
      if (after === undefined) {
        names.add(file);
        continue;
      }
      this.compilerFileSnapshots.set(key, after);
      this.announceRewrite(file, rewrittenAt);
      const content = (before?.fingerprint ?? "") !== after.fingerprint;
      const owner = before?.owner !== after.owner;
      if (owner) rearm.push(file);
      if (this.compilerMovementReports(file, { content, owner })) {
        edits.push(file);
      }
    }
    if (compared !== undefined) {
      const now = Date.now();
      this.reportWatch("searched", {
        compared: compared.map(({ answeredAt, file, read, stored }) => ({
          age: now - answeredAt,
          file,
          read: read.content,
          stored: stored?.content,
        })),
        edits,
        locations,
        moved: suspects.length,
        named,
        names: names.size,
      });
    }
    if (this.closed) return;
    this.rearmFileWatchers(rearm, true);
    for (const file of edits) {
      if (this.closed) return;
      this.reportCompilerFileChange(file);
    }
    const refreshes: DirectoryRefresh[] = named
      ? []
      : [{ changed: undefined, location: locations[0]! }];
    const batch: ProjectInputBatch = {};
    for (const changed of names) {
      if (this.closed) return;
      // Nothing recorded whether this manifest was there before, so its absence
      // is a question about membership rather than a change of its content.
      if (
        isPackageManifest(changed) &&
        !this.files.has(this.pathKey(changed)) &&
        !fs.existsSync(changed)
      ) {
        refreshes.push({ changed, location: path.dirname(changed) });
        continue;
      }
      this.decideCompilerDirectoryNotification(
        {
          changed,
          gap: false,
          lane: "compiler",
          location: path.dirname(changed),
          rename: true,
        },
        refreshes,
        batch,
      );
    }
    if (this.closed) return;
    if (refreshes.length !== 0) this.requestMembership(refreshes);
    // An entry older than the build was passed over, though a network drive can
    // have told that build it was absent (samchon/ttsc#3802).
    else this.settleArrivedPlaces();
  }

  /**
   * The entries below `locations` that are no member, that the compiler may
   * read, and that appeared or changed at or after `since`.
   *
   * An entry that appears, leaves or is renamed moves its directory's time, so
   * the files of a directory older than `since` are passed over, except a
   * manifest, which decides resolution by its content. A directory above a
   * member whose entries moved names its manifest even when it is gone. An
   * entry renamed in letter case alone is named although it is tracked. Return
   * undefined as soon as the names exceed the limit or an I/O error leaves them
   * incomplete. Either requires a whole listing (#3174, #3175).
   */
  private async scanEntries(
    locations: readonly string[],
    since: number,
  ): Promise<string[] | undefined> {
    const found: string[] = [];
    let complete = true;
    const pending = () => complete && !this.closed;
    const record = (file: string): void => {
      if (found.length === MAX_LOST_NAMES) complete = false;
      else found.push(file);
    };
    const reader = this.snapshots.entries ?? fs.promises;
    const recursive = this.backend.platform === "win32";
    const { extensions } = this.trackedFilesIndex();
    const mapped = this.resolved?.mapped ?? [];
    const ownWrites = this.ownWriteDirectories();
    const ancestors = this.memberAncestors();
    const movedSince = async (location: string): Promise<boolean> => {
      let stats: fs.BigIntStats;
      try {
        stats = await reader.lstat(location, { bigint: true });
      } catch (error) {
        if (!isMissingPathError(error)) complete = false;
        return false;
      }
      return (
        stats.ctimeNs <= 0n ||
        !changedBeforeRead(
          this.entryTimes.changedAt(
            location,
            WatchFileSnapshot.changedAt(stats),
          ),
          since,
        )
      );
    };
    let level = [...locations];
    while (level.length !== 0 && pending()) {
      const next: string[] = [];
      const scan = async (directory: string): Promise<void> => {
        let entries: fs.Dirent[];
        try {
          entries = await reader.readdir(directory, {
            withFileTypes: true,
          });
        } catch (error) {
          if (!isMissingPathError(error)) complete = false;
          return;
        }
        if (!pending()) return;
        const moved = await movedSince(directory);
        let manifest = false;
        for (const entry of entries) {
          if (!pending()) return;
          const location = path.join(directory, entry.name);
          if (entry.isDirectory()) {
            if (
              this.isCompilerOutputDirectory(location) ||
              ownWrites.some((owned) =>
                WatchPaths.isPathWithin(
                  owned,
                  location,
                  this.lexicalIdentities,
                ),
              )
            )
              continue;
            const key = this.pathKey(location);
            const respelled = moved && this.goesByAnotherName(location, key);
            if (respelled && (await movedSince(location))) record(location);
            // One that holds no member and moved can have arrived whole.
            if (
              moved &&
              !respelled &&
              !ancestors.has(key) &&
              (await movedSince(location))
            )
              record(location);
            else if (recursive) next.push(location);
            continue;
          }
          const isManifest = isPackageManifest(location);
          manifest ||= isManifest;
          if (!moved && !isManifest) continue;
          if (
            entry.isFile() &&
            !compilerMayReadName(
              location,
              (extension) => extensions.has(extension),
              mapped,
            )
          )
            continue;
          const key = this.pathKey(location);
          if (
            this.outputFiles.has(key) ||
            (this.files.has(key) && !this.goesByAnotherName(location, key))
          )
            continue;
          if (await movedSince(location)) record(location);
        }
        if (!pending()) return;
        if (moved && !manifest && ancestors.has(this.pathKey(directory)))
          record(path.join(directory, "package.json"));
      };
      await this.scanEach(level, SCAN_LANES, scan, pending);
      level = next;
    }
    return complete ? found : undefined;
  }

  /**
   * Settle whether directory events moved Program membership (#2145).
   *
   * A launcher that can ask its resident host answers for the paths the events
   * named: the host knows which lookups its Program made and which files its
   * config selects. A path that moves membership starts one build, whose report
   * is the new membership. Only where no host can answer does the compiler list
   * the Program, on a thread of its own. A caller without that question lists
   * at once.
   */
  private requestMembership(refreshes: readonly DirectoryRefresh[]): void {
    if (this.callbacks.onMembershipCandidates === undefined) {
      this.beginLexicalTransaction();
      this.refreshFromDirectories(refreshes);
      this.settleArrivedPlaces();
      return;
    }
    const at = Date.now();
    for (const refresh of refreshes)
      this.membershipRequests.push({ ...refresh, at });
    this.membershipSettlement ??= this.settleMembership();
  }

  private async settleMembership(): Promise<void> {
    // Everything one check phase decided joins one question.
    await Promise.resolve();
    while (!this.closed && this.membershipRequests.length !== 0) {
      const batch = this.membershipRequests;
      this.membershipRequests = [];
      try {
        await this.settleMembershipBatch(batch);
      } catch (error) {
        if (!this.closed) this.lose(batch[0]!.location, error);
      }
    }
    this.membershipSettlement = undefined;
  }

  private async settleMembershipBatch(
    batch: readonly (DirectoryRefresh & { at: number })[],
  ): Promise<void> {
    this.beginLexicalTransaction();
    const question = this.membershipQuestion(batch);
    // A reload or a first build reads everything these events named, and its
    // report is the membership.
    const reloaded = this.reconcileCompilerReloadFiles().size !== 0;
    if (reloaded || this.rootListingPending()) {
      this.markReferencedListingsStale();
      this.observeArrivals(question);
      if (reloaded) return;
      const moved = batch.filter(({ changed }) =>
        this.movesPendingRoot(changed),
      );
      if (moved.length === 0) return;
      if (this.reportExpected) this.heardWhilePending = true;
      // The last build and the listing after it both failed, so neither a
      // report nor another build is coming (samchon/ttsc#2304).
      else
        this.requestPendingReport(
          moved.length === 1 ? moved[0]!.changed : undefined,
        );
      return;
    }
    let answer: WatchMembershipAnswer = "same";
    if (question.moved) answer = "moved";
    else if (!question.named) answer = "unknown";
    else if (question.candidates.size !== 0) {
      try {
        answer = await this.callbacks.onMembershipCandidates!(
          [...question.candidates.values()].map(({ path: file }) => file),
        );
      } catch (error) {
        // The failed question cannot answer for a later source either.
        if (!this.closed) {
          this.beginLexicalTransaction();
          this.watchArrivals(question.arrivals);
        }
        throw error;
      }
      // The host answers for its own project, not for the ones it references.
      if (answer === "same" && this.compilerListings.size > 1)
        answer = "unknown";
    }
    if (this.closed) return;
    if (answer === "unknown") {
      // Watched before the compiler reads them, so what they gain meanwhile is
      // either listed or announced.
      this.beginLexicalTransaction();
      this.watchArrivals(question.arrivals);
      await this.listInBackground(batch);
      this.settleArrivedPlaces();
      return;
    }
    this.beginLexicalTransaction();
    this.observeArrivals(question);
    if (answer === "same") {
      this.settleArrivedPlaces();
      return;
    }
    this.markReferencedListingsStale();
    // An import that waited for one of them can have asked for a build while the
    // host answered (`noteArrivals`).
    const asked = [...question.candidates].every(
      ([key, { state }]) => this.announcedCandidates.get(key) === state,
    );
    if (asked && question.candidates.size !== 0) return;
    for (const [key, { state }] of question.candidates)
      this.announcedCandidates.set(key, state);
    if (question.arrivals.length !== 0)
      this.callbacks.onInputChange({ invalidate: true, kind: "compiler" });
    else
      for (const { path: file } of question.candidates.values())
        this.callbacks.onInputChange({
          invalidate: true,
          kind: "compiler",
          path: file,
        });
  }

  /**
   * Let a directory an unresolved import waits for start the build itself,
   * where the question about the members started none (samchon/ttsc#2906), and
   * so a file that came back with its directory. A member below the directory,
   * or one announced and not reported yet, told of its arrival already. A
   * package link names its members by where it leads. Members beside a file can
   * have stood before it, so they tell nothing about it.
   */
  private settleArrivedPlaces(): void {
    if (this.closed) return;
    this.unresolvedImports.settleArrivals(
      (directory, kind) =>
        (kind === "directory" &&
          [directory, watcherRegistrationPath(directory)].some(
            (spelling) => this.membersWithin(spelling).length !== 0,
          )) ||
        [...this.announcedCandidates.keys()].some((key) =>
          WatchPaths.isPathWithin(directory, key, this.lexicalIdentities),
        ),
    );
  }

  /**
   * Take what arrived where an unresolved import waits. A directory of packages
   * can be watched for the import and for the members, and each of the two asks
   * for a build. The second one finds the files announced and not reported
   * yet.
   *
   * @returns Whether a build was asked for everything that arrived. One that
   *   vanished again or cannot be read names no file, so nobody asked for it.
   */
  private noteArrivals(arrived: readonly string[]): boolean {
    if (arrived.length === 0) return false;
    this.beginLexicalTransaction();
    let asked = true;
    for (const location of arrived) {
      const { complete, files } = WatchPaths.isDirectory(location)
        ? this.readArrival(location)
        : { complete: true, files: [location] };
      if (!complete || files.length === 0) asked = false;
      for (const file of files) {
        const key = this.pathKey(file);
        const state = candidateState(this.snapshots.stat(file));
        if (this.announcedCandidates.get(key) === state) continue;
        asked = false;
        if (!this.files.has(key)) this.announcedCandidates.set(key, state);
      }
    }
    return asked;
  }

  /** Read an arrival and its registration window through the same observer. */
  private readArrival(
    directory: string,
    beforeChildren?: (children: readonly string[]) => void,
  ): CreatedDirectory {
    return readCreatedDirectory(
      directory,
      this.trackedFilesIndex().extensions,
      this.resolved?.mapped,
      this.snapshots.readEntries,
      beforeChildren,
    );
  }

  /** What a batch of directory events asks about Program membership. */
  private membershipQuestion(
    batch: readonly DirectoryRefresh[],
  ): MembershipQuestion {
    const question: MembershipQuestion = {
      arrivals: [],
      candidates: new Map(),
      moved: false,
      named: true,
    };
    const ask = (file: string, stats: fs.BigIntStats | undefined): void => {
      const key = this.pathKey(file);
      const state = candidateState(stats);
      if (this.announcedCandidates.get(key) === state) return;
      question.candidates.set(key, { path: file, state });
      // A member that is gone needs no question.
      question.moved ||= this.files.has(key);
    };
    for (const { changed, own, respelled } of batch) {
      if (changed === undefined) {
        question.named = false;
        continue;
      }
      const tracked = this.files.get(this.pathKey(changed));
      const stats = this.snapshots.stat(changed);
      if (respelled !== undefined && stats !== undefined) {
        // The entry stands, so only the host knows whether its name counts.
        const key = this.pathKey(respelled);
        const state = candidateState(stats);
        if (this.announcedCandidates.get(key) !== state)
          question.candidates.set(key, { path: respelled, state });
      }
      if (own === true) continue;
      if (stats?.isDirectory()) {
        // An empty replacement still removed the file at this path (#3112).
        if (tracked !== undefined) ask(tracked, stats);
        const arrival = this.readArrival(changed);
        question.arrivals.push(arrival);
        question.named &&= arrival.complete;
        for (const file of arrival.files)
          if (!this.files.has(this.pathKey(file)))
            ask(file, this.snapshots.stat(file));
      } else if (tracked !== undefined && stats?.isFile()) {
        // It left and returned before this question.
        this.decideFile(tracked, true);
        continue;
      } else ask(changed, stats);
      for (const member of this.membersWithin(changed)) {
        if (member === tracked) continue;
        const current = this.snapshots.stat(member);
        if (!current?.isFile()) ask(member, current);
      }
    }
    return question;
  }

  /** The tracked files below `directory`; most paths hold none. */
  private membersWithin(directory: string): string[] {
    return CompilerTrackedFilesIndex.membersWithin(
      this.trackedFilesIndex(),
      this.files,
      directory,
      this.lexicalIdentities,
    );
  }

  /** No build of the root project reports what a referenced project holds. */
  private markReferencedListingsStale(): void {
    for (const listing of [...this.compilerListings.values()].slice(1))
      listing.stale = true;
  }

  /**
   * Watch directories that arrived where the backend does not hear below them,
   * and ask again about what they gained before their watch opened.
   */
  private observeArrivals(question: MembershipQuestion): void {
    this.watchArrivals(question.arrivals, (arrival, now, directories) => {
      const files = new Set(arrival.files);
      if (
        !now.complete ||
        now.directories.length !== directories.size ||
        now.directories.some((directory) => !directories.has(directory)) ||
        now.files.length !== files.size ||
        now.files.some((file) => {
          if (!files.has(file)) return true;
          const key = this.pathKey(file);
          const state =
            question.candidates.get(key)?.state ??
            this.announcedCandidates.get(key);
          return (
            state !== undefined &&
            state !== candidateState(this.snapshots.stat(file))
          );
        })
      )
        this.requestMembership([
          { changed: arrival.root, location: path.dirname(arrival.root) },
        ]);
    });
  }

  /**
   * Open all known watches together. A second walk from each root covers every
   * child once, including children that appeared before registration. Repeating
   * the subtree walk per child was quadratic on a chain (#3448). The host needs
   * to hear about a changed answer. A listing starts after registration and
   * already sees the new entries (#3449).
   */
  private watchArrivals(
    arrivals: readonly CreatedDirectory[],
    compare?: (
      before: CreatedDirectory,
      now: CreatedDirectory,
      directories: ReadonlySet<string>,
    ) => void,
  ): void {
    if (arrivals.length === 0) return;
    const added = this.watchBelow(
      arrivals.flatMap((arrival) => arrival.directories),
    );
    let incomplete = false;
    for (const arrival of arrivals) {
      if (!arrival.complete) {
        incomplete = true;
        continue;
      }
      if (!added) continue;
      const directories = new Set(arrival.directories);
      const now = this.readArrival(arrival.root, (children) => {
        const newChildren = children.filter((child) => !directories.has(child));
        if (newChildren.length !== 0) this.watchBelow(newChildren);
      });
      // A comparison already requests a fresh question for a partial read.
      // Without one, the listing that follows must start with full coverage.
      incomplete ||= !now.complete && compare === undefined;
      compare?.(arrival, now, directories);
    }
    // The bounded walk may have stopped before an included directory. Renew
    // that coverage once, even when the config that selected it is unchanged.
    if (
      incomplete &&
      (added || this.backend.platform !== "win32") &&
      this.included !== undefined &&
      !this.rootListingPending()
    )
      this.watchIncludedDirectories(true);
  }

  /** Watch those of the given directories nothing hears yet. */
  private watchBelow(named: readonly string[]): boolean {
    const directories = this.unheardDirectories(named);
    if (directories.length === 0) return false;
    let added = false;
    for (const directory of directories) {
      const key = this.pathKey(directory);
      if (
        this.observedDirectories.has(key) ||
        this.directories.has(key) ||
        this.includedDirectories.has(key) ||
        this.isCompilerOutputDirectory(directory)
      )
        continue;
      this.observeDirectory(key, directory);
      added = true;
    }
    if (added) this.syncDirectoryWatchers();
    return added;
  }

  /**
   * List the Program for a batch no host answered, without holding this thread,
   * and reconcile with the answer. An intervening publication supersedes it
   * even if the members match. A read after every event answers them all.
   * Otherwise list again against the current selection.
   */
  private async listInBackground(
    batch: readonly (DirectoryRefresh & { at: number })[],
  ): Promise<void> {
    for (;;) {
      const before = this.compilerListings;
      const listings = new Map<string, BackgroundListing>();
      let selected: ReturnType<typeof resolveWatchProjects> | undefined;
      try {
        selected = resolveWatchProjects(this.options, this.lexicalIdentities);
      } catch {
        // The refresh below reads the same selection and reports its failure.
      }
      if (selected !== undefined) {
        const question = listingQuestion(selected);
        for (const project of selected.projects) {
          const since = Date.now();
          const selection = listingSelection(project);
          try {
            const inputs = await this.getCompilerInputsInBackground(
              project,
              selected.options,
            );
            listings.set(selection, { question, inputs, since });
          } catch (error) {
            listings.set(selection, { question, error, since });
          }
          if (this.closed) return;
        }
      }
      // Each refresh publishes a new map but can share every input array
      // with the previous report (#3177).
      if (this.compilerListings === before) {
        this.beginLexicalTransaction();
        this.backgroundListings = listings;
        try {
          this.refreshFromDirectories(
            batch,
            batch.every(({ skipUnobserved }) => skipUnobserved === true),
          );
        } finally {
          this.backgroundListings = undefined;
        }
        return;
      }
      if (watchMembershipReadCovers(this.compilerMembershipReadSince(), batch))
        return;
    }
  }

  /**
   * Reconcile tracked compiler files after a newly registered watcher returns.
   *
   * A file or directory watcher can be returned before its backend is ready to
   * deliver the first event. The compiler-file stamps were captured before
   * registration, so one coalesced microtask can recover a change in that
   * handoff window. A real event updates the same stamp first and makes this
   * bounded scan a no-op. Only the files whose own watcher was just opened and
   * those directly in a newly covered directory are read: every other watcher
   * stayed open, so nothing it covers passed unheard (#2150).
   *
   * Directory watchers own files not present in the current Program, and an
   * entry created in a newly covered directory between the membership read and
   * the registration announced itself to nothing. The directories are inspected
   * for one (`registeredDirectoriesMayHoldInputs`), and only then is membership
   * listed again; a whole listing after every registration cost a second
   * compiler run per project whenever a refresh or a build's report brought a
   * new directory (#2016). While a report is awaited, the inspection waits for
   * it: before it, nothing knows the root project's members.
   *
   * A registration caused only by published plugin inputs answers membership
   * from the last listing as its refresh did: plugin inputs join the watched
   * directories, never the Program, and asking the compiler again for each
   * plugin publication cost a whole-Program listing per publication while a
   * watch started (#1865).
   *
   * @param directories The directories the registration newly covered.
   * @param heardBefore The directory watchers before it, or undefined when
   *   nothing heard the directories' entries.
   * @param files The keys of the files whose own watcher it opened.
   */
  private scheduleCompilerPostRegistrationReconciliation(
    directories: ReadonlyMap<string, string>,
    heardBefore: ReadonlyMap<string, unknown> | undefined,
    skipUnobservedProjectInputWatchRoots: boolean,
    reuseListings: boolean,
    files: readonly string[] = [],
  ): void {
    if (this.closed) return;
    for (const key of files) this.compilerPostRegistrationFiles.add(key);
    if (directories.size !== 0) {
      // The earliest registration's watchers bound what was heard; a later
      // one's directories are inspected themselves.
      if (
        this.compilerPostRegistrationDirectories.size === 0 ||
        heardBefore === undefined
      )
        this.compilerPostRegistrationHeard = heardBefore;
      for (const [key, directory] of directories)
        this.compilerPostRegistrationDirectories.set(key, directory);
      this.compilerPostRegistrationSkipUnobservedProjectInputWatchRoots =
        this.compilerPostRegistrationSkipUnobservedProjectInputWatchRoots &&
        skipUnobservedProjectInputWatchRoots;
      this.compilerPostRegistrationReuseListings =
        this.compilerPostRegistrationReuseListings && reuseListings;
    }
    if (this.compilerPostRegistrationReconciliationScheduled) return;
    this.compilerPostRegistrationReconciliationScheduled = true;
    queueMicrotask(() =>
      this.attempt(() => this.reconcileCompilerRegistration()),
    );
  }

  /** Look at what `scheduleCompilerPostRegistrationReconciliation` gathered. */
  private reconcileCompilerRegistration(): void {
    this.compilerPostRegistrationReconciliationScheduled = false;
    if (this.closed) return;
    this.beginLexicalTransaction();
    const directories = this.compilerPostRegistrationDirectories;
    const heardBefore = this.compilerPostRegistrationHeard;
    const skipUnobservedProjectInputWatchRoots =
      this.compilerPostRegistrationSkipUnobservedProjectInputWatchRoots;
    const reuseListings = this.compilerPostRegistrationReuseListings;
    const registered = this.registeredMembers(
      this.compilerPostRegistrationFiles,
      directories,
    );
    this.compilerPostRegistrationFiles = new Set();
    this.compilerPostRegistrationDirectories = new Map();
    this.compilerPostRegistrationHeard = undefined;
    this.compilerPostRegistrationSkipUnobservedProjectInputWatchRoots = true;
    this.compilerPostRegistrationReuseListings = true;

    const changed: string[] = [];
    const rearm: string[] = [];
    for (const file of registered) {
      const movement = this.compilerFileMovement(file);
      if (this.compilerMovementReports(file, movement)) changed.push(file);
      if (movement.owner) rearm.push(file);
    }
    // A replacement can move the path to a new inode without changing its
    // bytes. Rebind an ordinary source without inventing a content change;
    // report a config owner transition because it can change resolution.
    // Missing entries remain covered by their parent directory.
    this.rearmFileWatchers(rearm, true);
    for (const file of changed) {
      this.reportCompilerFileChange(file);
    }
    if (directories.size === 0) return;
    if (this.membershipAwaitsReport) {
      // The report inspects these once it names the root project's members.
      const awaited = this.awaitedRegistration;
      if (awaited === undefined)
        this.awaitedRegistration = { directories, heard: heardBefore };
      else {
        for (const [key, directory] of directories)
          awaited.directories.set(key, directory);
        if (heardBefore === undefined) awaited.heard = undefined;
      }
      return;
    }
    if (!this.registrationMayHideInputs(directories, heardBefore)) return;
    if (!reuseListings && this.callbacks.onMembershipCandidates !== undefined) {
      this.requestMembership([
        {
          changed: undefined,
          location: directories.values().next().value!,
          skipUnobserved: skipUnobservedProjectInputWatchRoots,
        },
      ]);
      return;
    }
    try {
      // An entry no watcher announced may be a newly included source, so
      // re-resolve even when every tracked stamp is unchanged.
      this.refreshCompilerInputs(
        true,
        skipUnobservedProjectInputWatchRoots,
        reuseListings,
      );
    } catch (error) {
      const reported = new Set(changed.map((file) => this.pathKey(file)));
      const reconciledChange = changed.length === 1 ? changed[0]! : undefined;
      for (const reload of reloadInputsForFailedTopologyRefresh(
        this.reloadFiles.values(),
        reconciledChange,
        this.lexicalIdentities,
      )) {
        if (reported.has(this.pathKey(reload))) continue;
        this.callbacks.onInputChange({ kind: "config", path: reload });
      }
      this.lose(
        reconciledChange === undefined
          ? (this.options.projectRoot ?? this.options.cwd)
          : path.dirname(reconciledChange),
        error,
      );
    }
  }

  /**
   * The tracked files a registration covered: those whose own watcher it
   * opened, and those directly in a directory no watcher heard before. Every
   * member's directory is one the topology watches, so a directory above a
   * member names that member's own directory too.
   */
  private registeredMembers(
    files: ReadonlySet<string>,
    directories: ReadonlyMap<string, string>,
  ): string[] {
    const members = new Map<string, string>();
    for (const key of files) {
      const file = this.files.get(key);
      if (file !== undefined) members.set(key, file);
    }
    if (directories.size !== 0) {
      const covered = new Map<string, boolean>();
      for (const [key, file] of this.files) {
        const directory = path.dirname(file);
        let holds = covered.get(directory);
        if (holds === undefined) {
          holds = directories.has(this.pathKey(directory));
          covered.set(directory, holds);
        }
        if (holds) members.set(key, file);
      }
    }
    return [...members.values()];
  }

  /**
   * Narrow a plan's changes to tracked files whose bytes actually moved.
   *
   * The event named each candidate, so its bytes are read even when its time
   * and size stayed still. A rename can leave a watch on the old file. On macOS
   * a change can do the same. An early hint may have consumed the new owner
   * before the stream named a new link (#3226).
   *
   * @param strong Whether to read the bytes whatever the metadata says.
   */
  private compilerChangesToReport(
    changes: readonly string[],
    rename: boolean,
    strong: boolean,
  ): string[] {
    if (changes.length === 0) return [];
    if (rename) this.rearmFileWatchers(changes);
    const checkLinks = !rename && this.backend.platform === "darwin";
    if (checkLinks) this.settleLinks();
    let rearm: string[] | undefined;
    const reported = changes.filter((file) => {
      const movement = this.compilerFileMovement(file, strong);
      if (checkLinks) {
        const key = this.pathKey(file);
        if (
          movement.owner ||
          this.wantsFileWatcher(key) !== this.fileWatchers.has(key)
        )
          (rearm ??= []).push(file);
      }
      return this.compilerMovementReports(file, movement);
    });
    if (rearm !== undefined) this.rearmFileWatchers(rearm, true);
    return reported;
  }

  private wantsFileWatcher(key: string): boolean {
    return (
      this.linkedFiles.has(key) || this.secondSource?.members.has(key) === true
    );
  }

  /**
   * Let a selected project input consume its compiler content notification.
   * Both lanes watch a resolveJsonModule file, but its project fingerprint
   * decides the resident update once whichever backend hears the edit first. A
   * missing compiler member instead reconciles Program membership before a
   * stale file-watch notification can schedule a second build.
   */
  private reportCompilerFileChange(location: string): void {
    if (isPackageManifest(location)) this.silentImports.manifestChanged();
    // A path no listing names, such as a config, can move every project. For
    // one project both outcomes are identical, so skip the index (#3113).
    this.listingOwners.invalidate(
      this.compilerListings.size > 1
        ? (this.resolved!.members.keys.get(location) ?? this.pathKey(location))
        : undefined,
    );
    let kind = this.classifyCompilerInput(location);
    if (kind === "compiler") {
      if (fs.existsSync(location)) {
        if (this.projectInputMatches.size !== 0) {
          const key = this.lexicalIdentities.resolve(location).key;
          if (this.projectInputMatches.has(key)) {
            if (this.refreshProjectInputs(path.dirname(location), location))
              return;
            kind = this.classifyCompilerInput(location);
          }
        }
      } else {
        this.requestMembership([
          { changed: location, location: path.dirname(location) },
        ]);
        // A settlement in progress reports it.
        if (
          this.membershipSettlement !== undefined ||
          !this.files.has(this.pathKey(location))
        )
          return;
        kind = this.classifyCompilerInput(location);
      }
    }
    if (kind === "config") this.reportConfigChange(location, "compiler");
    else this.callbacks.onInputChange({ kind, path: location });
  }

  /**
   * A new project baseline already covers earlier compiler deliveries. The
   * compiler watcher can still owe a delivery for a project announcement, even
   * after the project withdrew that file. A new baseline observing different
   * bytes or a different owner supersedes that announcement too.
   */
  private reconcileConfigAnnouncements(): void {
    for (const [key, pending] of this.announcedConfigStates) {
      if (pending.lane === "project") {
        const location = this.reloadFiles.get(key)!;
        const stamp = this.projectInputFileSnapshots.get(
          this.projectInputIdentities().resolve(location).key,
        );
        if (
          stamp === undefined ||
          configAnnouncementState(location, stamp) === pending.state
        )
          continue;
      }
      this.announcedConfigStates.delete(key);
    }
  }

  /**
   * Suppress only the other lane's delivery of the same config write.
   *
   * The file is compared by physical owner and bytes, never by metadata alone:
   * a replacement with the same bytes is a new owner that can move resolution,
   * and a coarse timestamp can hide a second write. A reload that also moved
   * the project-input population is reported regardless, and still records the
   * file it named.
   */
  private reportConfigChange(
    location: string,
    lane: "compiler" | "project",
    always = false,
  ): void {
    const key = this.pathKey(location);
    if (this.reloadFiles.has(key)) {
      const stamp =
        lane === "compiler"
          ? this.compilerFileSnapshots.get(key)
          : this.projectInputFileSnapshots.get(
              this.projectInputIdentities().resolve(location).key,
            );
      const state = configAnnouncementState(location, stamp);
      const pending = this.announcedConfigStates.get(key);
      if (state === undefined) this.announcedConfigStates.delete(key);
      else if (
        !always &&
        pending !== undefined &&
        pending.lane !== lane &&
        pending.state === state
      ) {
        this.announcedConfigStates.delete(key);
        return;
      } else this.announcedConfigStates.set(key, { lane, state });
    }
    this.callbacks.onInputChange({ kind: "config", path: location });
  }

  private rearmFileWatchers(
    files: readonly string[],
    skipMissing = false,
  ): void {
    if (files.length === 0) return;
    const watched = this.watchedFiles();
    if (watched.size === 0 && this.fileWatchers.size === 0) return;
    const rearm = new Map<string, string>();
    for (const file of files) {
      const key = this.pathKey(file);
      this.retireWatch(this.fileWatchers, key, file);
      const tracked = watched.get(key);
      if (tracked !== undefined && (!skipMissing || fs.existsSync(tracked)))
        rearm.set(key, tracked);
    }
    const registered = this.syncFileWatchers(rearm);
    if (registered.length !== 0) {
      this.scheduleCompilerPostRegistrationReconciliation(
        new Map(),
        undefined,
        true,
        true,
        registered,
      );
    }
  }

  /**
   * Watch every directory of every plugin input, and report what a directory
   * that appeared below an input already watched holds by now.
   *
   * Each directory has a watcher of its own, and a directory created below a
   * plugin module is heard through its parent's; its own watcher is added only
   * here, when that notification is decided (`decidePluginNotifications`) or by
   * a refresh that follows a changed input or a watch that failed. A file
   * written into it in between reaches no watcher on a platform whose watcher
   * reports a directory's direct entries alone, and a build may have read the
   * directory before the file landed. So once its watcher is registered, each
   * entry it holds is noted as a plugin notification, as `@ttsc/unplugin`'s
   * observer announces a directory it starts watching, and reported when it
   * moved what a build reads. The directories of an input new to this sync are
   * not reported: the load reports its inputs before any build reads them. A
   * POSIX symlink can name bytes that cannot be represented as a string. Scoped
   * native subscriptions keep those paths as buffers and feed the same batched
   * plugin decision.
   */
  private syncExtraWatchers(retryRacedAlias = true): void {
    try {
      this.watchExtraInputs(retryRacedAlias);
    } catch (error) {
      // What stayed unread is listed again by the next sync.
      this.pluginDirectoriesSettled = false;
      throw error;
    }
  }

  private watchExtraInputs(retryRacedAlias: boolean): void {
    const directories = new Map<string, string>();
    const registrations = new Map<string, PluginRegistration>();
    const networks = new Map<string, boolean>();
    const appeared: [string, string][] = [];
    let racedAliases: Set<string> | undefined;
    // Withdrawn below by an input that is missing or moved while it was read,
    // by a watch that is new, so that the next sync lists what it missed, and by
    // one that fails, already while they are opened.
    this.pluginDirectoriesSettled = true;
    for (const input of this.extraInputs) {
      const inputKey = this.pathKey(input);
      const watchByteEntry = (entry: Buffer): void => {
        const separator = entry.lastIndexOf(0x2f);
        const directory = entry.subarray(0, Math.max(1, separator));
        const name = entry.subarray(separator + 1);
        const key = JSON.stringify([
          "byte-entry",
          inputKey,
          entry.toString("hex"),
        ]);
        directories.set(key, input);
        registrations.set(key, { directory, name });
      };
      const watchedBefore = this.watchedExtraInputs.has(inputKey);
      let physical = watcherRegistrationPath(input);
      let identity = directoryIdentity(physical);
      let entries = new Set<string>();
      let byteRoot: Buffer | undefined;
      if (physical !== input || identity === undefined) {
        let endpoint: string | undefined;
        entries = new Set(
          pluginInputAliasEntries([input], {
            directory: (target) => {
              endpoint = target;
            },
            rawEntry: watchByteEntry,
          }),
        );
        // The same link traversal owns the watched entries and the current
        // target. A dangling replacement must retire the previous tree.
        physical =
          endpoint === undefined ? input : watcherRegistrationPath(endpoint);
        if (endpoint === input && physical !== input) {
          byteRoot = pluginWatchBytePath(input);
          if (byteRoot !== undefined) physical = input;
        }
        identity =
          endpoint === undefined
            ? undefined
            : directoryIdentity(byteRoot ?? physical);
      }
      let targets =
        identity === undefined
          ? []
          : collectPluginSourceDirectories(physical, this.readDirectory);
      if (
        identity !== undefined &&
        (physical !== input || byteRoot !== undefined) &&
        directoryIdentity(input) !== identity
      ) {
        // The scanned tree can stay intact while the declaration retargets.
        // Keep the topology subscriptions and give the new target one fresh
        // reconciliation after those subscriptions are live.
        targets = [];
        (racedAliases ??= new Set()).add(input);
      }
      if (targets.length === 0) this.pluginDirectoriesSettled = false;
      for (const target of targets) {
        const directory =
          physical === input
            ? target
            : path.resolve(input, path.relative(physical, target));
        const lexicalKey = this.pathKey(directory);
        const byteTarget =
          byteRoot === undefined
            ? undefined
            : target === input
              ? byteRoot
              : Buffer.concat([
                  byteRoot,
                  Buffer.from(`/${path.relative(input, target)}`),
                ]);
        const key = JSON.stringify([
          lexicalKey,
          byteTarget === undefined
            ? target
            : ["byte", byteTarget.toString("hex")],
          identity,
        ]);
        directories.set(key, directory);
        registrations.set(
          key,
          byteTarget === undefined
            ? { target, tree: physical }
            : { directory: byteTarget },
        );
        if (watchedBefore && !this.extraWatchers.has(key)) {
          appeared.push([key, directory]);
        }
      }
      if (targets.length !== 0) {
        if (byteRoot !== undefined) watchByteEntry(byteRoot);
        else if (path.dirname(physical) !== physical) entries.add(physical);
      }
      for (const entry of entries) {
        const parent = watcherRegistrationPath(path.dirname(entry));
        const name = path.basename(entry);
        const key = JSON.stringify([
          "entry",
          this.pathKey(input),
          parent,
          name,
        ]);
        directories.set(key, input);
        registrations.set(key, { target: parent, tree: parent, entry: name });
      }
    }
    retainWatchRetries(this.endedWatches.plugin, directories);
    syncWatchers(
      this.extraWatchers,
      directories,
      (location, key, current) => {
        // Nothing heard what appeared in it since it was listed above.
        this.pluginDirectoriesSettled = false;
        return this.openPluginWatch(
          location,
          current,
          registrations.get(key)!,
          networks,
        );
      },
      this.pluginWatchFailed.bind(this),
      () => !this.closed,
    );
    this.watchedExtraInputs = new Set(
      this.extraInputs.map((input) => this.pathKey(input)),
    );
    for (const [key, directory] of appeared) {
      // Only a directory now watched: one whose registration failed was
      // reported through `onError`, and one gone meanwhile holds nothing.
      if (!this.extraWatchers.has(key)) continue;
      let entries: string[];
      try {
        entries = fs.readdirSync(directory);
      } catch {
        continue;
      }
      for (const name of entries) {
        const entry = path.join(directory, name);
        if (this.isPluginInput(entry)) this.notePluginNotification(entry);
      }
    }
    if (racedAliases !== undefined && retryRacedAlias)
      this.schedulePluginAliasRetry(racedAliases);
  }

  /** Keep only this registration's entry or byte spelling (#3528). */
  private openPluginWatch(
    location: string,
    current: () => boolean,
    plan: PluginRegistration,
    networks: Map<string, boolean>,
  ): DirectoryWatcher {
    // Only Windows has such drives, and it never needs the names as bytes.
    if ("directory" in plan)
      return this.openFileWatch(
        plan.directory,
        { encoding: "buffer", persistent: true },
        (_event, filename) => {
          if (!current()) return;
          this.endedWatches.plugin.delete(location);
          this.beginLexicalTransaction();
          if (filename === null || plan.name !== undefined) {
            if (filename === null || plan.name?.equals(filename))
              this.notePluginNotification(location);
            return;
          }
          const name = filename.toString();
          if (!Buffer.from(name).equals(filename)) {
            this.notePluginNotification(location);
            return;
          }
          const changed = path.resolve(location, name);
          if (this.isPluginInput(changed)) this.notePluginNotification(changed);
        },
      );
    const { target: registration, entry: topologyEntry } = plan;
    // An entry is watched through its parent, which can go after it. The input
    // itself also leaves when the directory that holds it does.
    const parent =
      topologyEntry === undefined
        ? undefined
        : { location: registration, identity: directoryIdentity(registration) };
    const lookAgain = () =>
      this.lookAgain("plugin", location, () =>
        this.notePluginNotification(location),
      );
    const { network, watcher } = this.openFolderWatch(
      "plugin",
      false,
      { location, parent, registration },
      {
        current,
        hear: ({ filename }, { network }) => {
          this.beginLexicalTransaction();
          if (filename === null) {
            this.notePluginNotification(location);
            if (network) lookAgain();
            return;
          }
          if (topologyEntry !== undefined) {
            if (
              this.lexicalIdentities.lexicalMatches(
                path.join(registration, topologyEntry),
                path.join(registration, filename),
              )
            )
              this.notePluginNotification(location, network);
            return;
          }
          const changed = path.resolve(location, filename);
          // The one decision every watcher that hears a plugin path shares;
          // here it drops the entry of a directory the build passes over.
          if (this.isPluginInput(changed))
            this.notePluginNotification(changed, network);
        },
      },
      () => {
        // No link is followed below the top of a tree, so one question answers
        // for all of it. A drive can hold a folder of another computer.
        const served = networks.get(plan.tree) ?? this.isServed(plan.tree);
        networks.set(plan.tree, served);
        return served;
      },
    );
    if (network) lookAgain();
    return watcher;
  }

  private pluginWatchFailed(
    location: string,
    error: unknown,
    _missing?: (key: string) => boolean,
    _ended?: true,
    watcher?: DirectoryWatcher,
  ): void {
    this.pluginDirectoriesSettled = false;
    if (watcher !== undefined) {
      // The decision opens it again before it compares the input.
      // An input has several watches, which end together with it, and one
      // decision stands for all of them.
      const gone = this.endedWithDirectory(watcher, error);
      this.reopenLater("plugin");
      if (this.reopensEnded("plugin", location) || gone) {
        this.beginLexicalTransaction();
        this.notePluginNotification(location);
      }
      if (gone) return;
    }
    this.lose(location, error, true, "watch");
  }

  /** Coalesce refused aliases into one owned reconciliation turn. */
  private schedulePluginAliasRetry(aliases: Set<string>): void {
    const pending = this.pluginAliasRetry;
    if (pending !== undefined) {
      for (const input of aliases) pending.aliases.add(input);
      return;
    }
    const immediate = setImmediate(() => {
      this.pluginAliasRetry = undefined;
      if (this.closed) return;
      this.attempt(
        () => {
          this.beginLexicalTransaction();
          // A link move can precede the new subscription and leave no child
          // entries to replay. Compare the declaration against its old state.
          for (const input of this.extraInputs)
            if (aliases.has(input)) this.recordPluginNotification(input, input);
          if (
            this.pluginNotificationsScheduled ||
            this.pendingPluginNotifications.size === 0
          )
            return;
          this.pluginNotificationsScheduled = true;
          this.decidePluginNotifications(false);
        },
        undefined,
        true,
      );
    });
    this.pluginAliasRetry = { aliases, immediate };
  }

  /** Only a failed registration needs to inspect the reload plans (#3218). */
  private projectInputWatchFailed(
    location: string,
    error: unknown,
    lane: "root" | "entry" | "link",
    lost: (key: string) => boolean,
  ): void {
    const reload =
      this.attempt(() => this.losesReloadInput(lane, lost), location) ?? true;
    this.lose(location, error, reload || undefined, "watch");
  }

  /** Whether a failed registration hears a declared reload input. */
  private losesReloadInput(
    lane: "root" | "entry" | "link",
    lost: (key: string) => boolean,
  ): boolean {
    for (const kind of ["reload", "reload-directory"] as const)
      for (const file of this.projectInputDeclarations(kind)) {
        const plan = this.projectInputWatchPlans.get(
          projectInputDeclarationKey(kind, file),
        );
        if (plan?.key === undefined) continue;
        // Link watches hear the declaring parent, independently of the
        // recursive root or immediate entry that observes the declaration.
        let key = plan.key;
        if (lane === "link") {
          if (!plan.link) continue;
          key = this.projectInputIdentities().resolve(plan.target).key;
        } else if (lane !== (plan.root === undefined ? "entry" : "root"))
          continue;
        if (lost(key)) return true;
      }
    return false;
  }

  /** Resolve a rejection in the current transaction, even for an old watch. */
  private projectInputRootFailed(
    location: string,
    error: unknown,
    lost: (key: string) => boolean,
    key: string | undefined,
    ended?: boolean,
  ): void {
    // A system limit also refuses the fallback ancestors. Retry on the
    // next sync without rejecting every remaining root in turn (#3325).
    if (key === undefined)
      return this.projectInputWatchFailed(location, error, "root", lost);
    const firstFailure = !this.projectInputRejectedWatchRoots.has(key);
    this.projectInputRejectedWatchRoots.add(key);
    if (ended === true) this.projectInputEndedWatchRoots.add(key);
    this.projectInputWatchFailed(location, error, "root", lost);
    if (firstFailure && !this.closed)
      this.scheduleProjectInputWatcherRecovery();
  }

  /** Let the next sync ask for every root again, also for one that ended. */
  private expireProjectInputRejections(): void {
    this.projectInputEndedWatchRoots.clear();
    this.projectInputRejectedWatchRoots.clear();
  }

  private syncProjectInputWatchers(
    skipUnobservedProjectInputWatchRoots = false,
  ): void {
    if (this.closed) return;
    const retryPending =
      skipUnobservedProjectInputWatchRoots && !this.projectInputWatchersReady;
    this.projectInputWatchersReady = false;
    const identities = this.projectInputIdentities();
    const desired = new Map<string, string>();
    const required = new Map<string, string>();
    // Declarations no recursive root may observe, by the directory whose
    // immediate entries observe them instead. Globs never join it.
    const entries = {
      coverage: new Map<string, string>(),
      directories: new Map<string, string>(),
    };
    this.projectInputWatchPlans = new Map();
    for (const kind of ["file", "reload", "reload-directory"] as const)
      for (const location of this.projectInputDeclarations(kind)) {
        const plan = this.projectInputWatchPlan(
          { kind, path: location },
          identities,
        );
        this.projectInputWatchPlans.set(
          projectInputDeclarationKey(kind, location),
          plan,
        );
        if (plan.key === undefined) continue;
        this.retainProjectInputWatchRoot(
          required,
          desired,
          identities,
          plan.root,
          plan.target,
          skipUnobservedProjectInputWatchRoots,
          entries,
        );
      }
    for (const glob of this.projectInputDeclarations("glob")) {
      const root = literalGlobRoot(glob);
      if (this.isProjectInputCompilerOutput(root, identities, "directory")) {
        continue;
      }
      const location = this.projectInputWatchRoot("glob", glob, root);
      this.retainProjectInputWatchRoot(
        required,
        desired,
        identities,
        location,
        root,
        skipUnobservedProjectInputWatchRoots,
      );
    }
    const active = new Map<string, string>();
    for (const location of projectInputActiveWatchDirectories(
      desired.values(),
      identities,
    )) {
      const identity = identities.resolve(location);
      active.set(identity.key, identity.path);
    }
    this.projectInputRequiredWatchRoots = required;
    this.projectInputEntryCoverage = entries.coverage;
    const roots = this.syncInputDirectories(
      this.projectInputWatchers,
      active,
      "project-input",
      true,
      this.projectInputRootFailed.bind(this),
    );
    if (this.closed) return;
    this.projectInputWatchersReady =
      roots.complete && !this.projectInputRecoveryScheduled && !retryPending;
    const entryRegistered = this.syncProjectInputEntryWatchers(
      entries.directories,
    );
    if (this.closed) return;
    if (!this.projectInputRecoveryScheduled) {
      this.reportUnobservedProjectInputWatchRoots(required);
    }
    const linkRegistered = this.syncProjectInputLinkWatchers(
      identities,
      entries.directories,
    );
    if (this.projectInputUnobservedWatchRoots.size !== 0)
      this.projectInputWatchersReady = false;
    const watcherRegistered =
      roots.registered || entryRegistered || linkRegistered;
    if (watcherRegistered) {
      this.scheduleProjectInputPostRegistrationReconciliation();
    }
    this.callbacks.onProjectInputWatchRoots?.(
      [...this.projectInputWatchers.keys()]
        .map((key) => active.get(key) ?? identities.resolve(key).path)
        .sort(),
    );
  }

  /**
   * Watch the immediate entries of each directory that observes a declaration
   * no recursive root may cover.
   *
   * Such a directory holds the project, so a recursive watch there would
   * displace the project's own root; a plain directory watch hears only its
   * entries, which is all an exact file or a reload directory can change
   * through. These are not roots: they are never reported as watch roots and
   * never merged with them. A failure is reported as a watch error and leaves
   * the declarations it covered unobserved until the next sync retries it.
   */
  private syncProjectInputEntryWatchers(
    directories: ReadonlyMap<string, string>,
  ): boolean {
    return this.syncInputDirectories(
      this.projectInputEntryWatchers,
      directories,
      "project-input",
      false,
      (location, error, lost) => {
        this.projectInputWatchFailed(location, error, "entry", lost);
        if (!this.closed && !this.projectInputRecoveryScheduled)
          this.reportUnobservedProjectInputWatchRoots(
            this.projectInputRequiredWatchRoots,
          );
      },
      () => this.scheduleProjectInputWatcherRecovery(),
    ).registered;
  }

  /**
   * Watch the directory that holds a declaration which is itself a link.
   *
   * A recursive watcher cannot report the link being replaced. The backend that
   * keys its handles by path skips an entry it already knows, and the handle it
   * put on the entry followed the link to the target's inode, which unlinking
   * and recreating the link never touches. A plain directory watch has neither
   * property: it reports the entry by name the moment it moves. These are kept
   * apart from the recursive roots because they are not roots — they observe
   * one directory, they are never reported as watch roots, and an ancestor
   * covering them does not make them redundant.
   */
  private syncProjectInputLinkWatchers(
    identities: ProjectInputPathIdentityContext,
    entries: ReadonlyMap<string, string>,
  ): boolean {
    const desired = new Map<string, string>();
    for (const kind of ["file", "reload"] as const) {
      for (const declaration of this.projectInputDeclarations(kind)) {
        const declared = path.resolve(declaration);
        // The test is whether the declaration is itself a link, not whether its
        // spelling is canonical. Comparing against the resolved identity would
        // admit every declaration whose ancestor is aliased — which on macOS is
        // every declaration under the system temporary directory — and it would
        // still miss the retarget, because the watcher goes below the link.
        if (
          !this.projectInputWatchPlans.get(
            projectInputDeclarationKey(kind, declaration),
          )?.link
        )
          continue;
        const parent = WatchPaths.nearestExistingDirectory(
          path.dirname(declared),
        );
        if (parent === undefined) continue;
        desired.set(identities.resolve(parent).key, parent);
      }
    }
    retainWatchRetries(this.endedWatches["project-input"], desired, entries);
    return this.syncInputDirectories(
      this.projectInputLinkWatchers,
      desired,
      "project-input",
      false,
      (location, error, lost) =>
        this.projectInputWatchFailed(location, error, "link", lost),
      () => this.scheduleProjectInputWatcherRecovery(),
    ).registered;
  }

  /** Drop the watcher that just reported a directory replacement. */
  private retireProjectInputWatcher(
    location: string,
    identities: ProjectInputPathIdentityContext,
  ): void {
    const key = identities.resolve(location).key;
    // A plain directory watcher binds an inode, so a replacement strands it
    // exactly as it strands a recursive root. Both maps are keyed the same way,
    // so both are retired together and the next sync reinstalls whichever the
    // declarations still call for.
    for (const watchers of [
      this.projectInputWatchers,
      this.projectInputEntryWatchers,
      this.projectInputLinkWatchers,
    ])
      this.retireWatch(watchers, key, location);
  }

  private retainProjectInputWatchRoot(
    required: Map<string, string>,
    desired: Map<string, string>,
    identities: ProjectInputPathIdentityContext,
    location: string | undefined,
    target: string,
    skipUnobservedProjectInputWatchRoots: boolean,
    entries?: {
      coverage: Map<string, string>;
      directories: Map<string, string>;
    },
  ): void {
    const requiredIdentity = identities.resolve(location ?? target);
    required.set(requiredIdentity.key, requiredIdentity.path);
    if (skipUnobservedProjectInputWatchRoots) {
      const retainedActiveRoot = [...this.projectInputWatchers.keys()].find(
        (root) => isProjectInputPathIdentityWithin(root, requiredIdentity.key),
      );
      if (retainedActiveRoot !== undefined) {
        desired.set(retainedActiveRoot, retainedActiveRoot);
        return;
      }
    }
    if (
      skipUnobservedProjectInputWatchRoots &&
      this.projectInputUnobservedWatchRoots.has(requiredIdentity.key)
    ) {
      return;
    }
    if (location === undefined) {
      // Every recursive candidate holds the project. A declaration that
      // changes only through one directory's immediate entries is observed
      // there without a recursive watch; a glob, which passes no plan, stays
      // unobserved and is reported.
      if (entries === undefined) return;
      const directory =
        ProjectInputWatchRules.projectInputEntryWatchDirectory(target);
      if (directory === undefined) return;
      const identity = identities.resolve(directory);
      entries.directories.set(identity.key, identity.path);
      entries.coverage.set(requiredIdentity.key, identity.key);
      return;
    }
    const available = projectInputAvailableWatchDirectory(
      location,
      this.projectInputRejectedWatchRoots,
      identities,
      this.projectInputs.root,
    );
    if (available === undefined) return;
    const identity = identities.resolve(available);
    desired.set(identity.key, identity.path);
  }

  /**
   * Retry a failed root on the next reconciliation instead of retiring it for
   * the session.
   *
   * This immediate recovery pass still honors the rejected root so it can
   * install a safe ancestor where one exists. Only the recovery fixpoint
   * reports a genuinely uncovered lane; transient gaps between fallback
   * candidates are not user-visible. The rejection then expires. A later
   * compiler refresh or an unchanged project-input republication can retry the
   * original root, while a permanently failing backend costs at most one
   * attempt per sync. The rejection of a root whose watch ended stays, since
   * opening it proves nothing: it ends again after the sync
   * (`projectInputEndedWatchRoots`).
   */
  private scheduleProjectInputWatcherRecovery(): void {
    if (this.projectInputRecoveryScheduled) return;
    this.projectInputRecoveryScheduled = true;
    queueMicrotask(() => {
      this.attempt(() => {
        this.beginLexicalTransaction();
        let previousRejectionCount = -1;
        while (
          this.closed === false &&
          previousRejectionCount !== this.projectInputRejectedWatchRoots.size
        ) {
          previousRejectionCount = this.projectInputRejectedWatchRoots.size;
          this.syncProjectInputWatchers();
        }
      }, this.projectInputs.root);
      for (const key of this.projectInputRejectedWatchRoots)
        if (!this.projectInputEndedWatchRoots.has(key))
          this.projectInputRejectedWatchRoots.delete(key);
      this.projectInputRecoveryScheduled = false;
      if (!this.closed)
        this.reportUnobservedProjectInputWatchRoots(
          this.projectInputRequiredWatchRoots,
        );
    });
  }

  /**
   * Reconcile the snapshot-to-watcher handoff after the caller's current turn.
   *
   * A recursive watcher can return before its backend is ready to deliver the
   * first event. The publication baseline is necessarily captured before that
   * watcher exists, so an input materialized synchronously after
   * `setProjectInputs()` would otherwise depend entirely on that startup event.
   * The ordinary fingerprint update makes this scan and a real backend event
   * race safely: whichever arrives first records the new population and the
   * other becomes a no-op.
   */
  private scheduleProjectInputPostRegistrationReconciliation(): void {
    if (
      this.closed ||
      this.projectInputPostRegistrationReconciliationScheduled
    ) {
      return;
    }
    this.projectInputPostRegistrationReconciliationScheduled = true;
    queueMicrotask(() => {
      this.projectInputPostRegistrationReconciliationScheduled = false;
      if (this.closed) return;
      this.attempt(() => {
        this.beginLexicalTransaction();
        const moved = this.refreshPublishedProjectInputIdentities();
        this.refreshProjectInputs(this.projectInputs.root, undefined, !moved);
      }, this.projectInputs.root);
    });
  }

  /**
   * Re-resolve declarations after watcher registration.
   *
   * A missing path can become a symlink before the handoff scan. The retained
   * normalized snapshot still names the pre-link spelling in that case, so a
   * scan can find the first target file without installing the physical owner
   * that must observe later target changes. A moved project root requires fresh
   * admission even for a still-active recursive ancestor.
   *
   * @returns Whether the project root moved.
   */
  private refreshPublishedProjectInputIdentities(): boolean {
    const identities = this.projectInputIdentities();
    const next = normalizeProjectInputSnapshot(
      this.declaredProjectInputs,
      identities,
    );
    const change = this.replaceProjectInputSnapshot(next);
    if (change === "same") return false;
    if (change === "root") this.expireProjectInputRejections();
    this.resetProjectInputDeclarations();
    this.reconcileProjectInputDeclarations(false);
    return change === "root";
  }

  /**
   * A recursive owner is chosen under the project's root ceiling (#3364).
   * Compare the two normalized roots as captured. Resolving an old name again
   * after its replacement could give it the new identity.
   */
  private replaceProjectInputSnapshot(
    next: ITtscProjectInputSnapshot,
  ): "same" | "inputs" | "root" {
    const previous = this.projectInputs;
    const moved =
      filesystemPathIdentityKey(previous.root) !==
      filesystemPathIdentityKey(next.root);
    if (moved) this.projectInputWatchRoots.clear();
    else if (
      projectInputPathsEqual(previous, next) &&
      JSON.stringify(previous.reloadDirectoryEntries) ===
        JSON.stringify(next.reloadDirectoryEntries)
    )
      return "same";
    this.projectInputs = next;
    return moved ? "root" : "inputs";
  }

  /**
   * Keep root choices for current declarations. A full scan rebuilds match
   * ownership itself. When only spellings changed, a new alias can share the
   * last observation of its physical name without sampling the file again.
   */
  private reconcileProjectInputDeclarations(reuseMatches: boolean): void {
    const declarations = new Set<string>();
    for (const kind of ["file", "glob", "reload", "reload-directory"] as const)
      for (const location of this.projectInputDeclarations(kind)) {
        const id = projectInputDeclarationKey(kind, location);
        declarations.add(id);
        if (
          !reuseMatches ||
          kind === "glob" ||
          this.projectInputMatchKeys.has(id)
        )
          continue;
        const physical = this.projectInputIdentities().resolve(location).path;
        const owner = projectInputDeclarationKey(kind, physical);
        this.holdProjectInputMatch(id, this.projectInputMatchKeys.get(owner));
      }
    for (const key of this.projectInputWatchRoots.keys()) {
      if (!declarations.has(key)) this.projectInputWatchRoots.delete(key);
    }
    if (reuseMatches)
      for (const id of this.projectInputMatchKeys.keys())
        if (!declarations.has(id)) this.holdProjectInputMatch(id, undefined);
  }

  /** Report only newly uncovered project-input roots as an observation loss. */
  private reportUnobservedProjectInputWatchRoots(
    required: ReadonlyMap<string, string>,
  ): void {
    const active = [...this.projectInputWatchers.keys()];
    const unavailable = new Map(
      [...required].filter(([key]) => {
        const entry = this.projectInputEntryCoverage.get(key);
        if (entry !== undefined && this.projectInputEntryWatchers.has(entry))
          return false;
        return active.every(
          (root) => !isProjectInputPathIdentityWithin(root, key),
        );
      }),
    );
    const newlyUnavailable = [...unavailable]
      .filter(
        ([key]) =>
          !this.projectInputUnobservedWatchRoots.has(key) &&
          // One that opens for a moment in every attempt is told once.
          this.isNewLoss(`unobserved\0${key}`),
      )
      .map(([, location]) => location)
      .sort();
    this.projectInputUnobservedWatchRoots = unavailable;
    if (newlyUnavailable.length !== 0) {
      this.callbacks.onProjectInputWatchUnavailable?.(newlyUnavailable);
    }
  }

  /** Only publication and registration handoff replace declaration spellings. */
  private resetProjectInputDeclarations(): void {
    this.declarationSpellings.clear();
    this.projectInputEntries = undefined;
    this.projectInputIndexCurrent = false;
  }

  /**
   * One snapshot holding every spelling of every declaration.
   *
   * Consumers that decide from a population rather than from a single path have
   * to see both, or half of them answer from the file a link pointed at when
   * the snapshot was published while the event they are judging resolved to the
   * file it points at now.
   */
  private projectInputPopulation(): ITtscProjectInputSnapshot {
    return {
      files: this.projectInputDeclarations("file"),
      globs: this.projectInputDeclarations("glob"),
      reloadDirectories: this.projectInputDeclarations("reload-directory"),
      reloadDirectoryEntries: {
        ...this.declaredProjectInputs.reloadDirectoryEntries,
        ...this.projectInputs.reloadDirectoryEntries,
      },
      reloadFiles: this.projectInputDeclarations("reload"),
      root: this.projectInputs.root,
    };
  }

  /**
   * Every spelling of one declaration that has to be anchored separately.
   *
   * The retained snapshot is normalized to physical identities, which is what
   * every comparison needs but not what every watcher needs: a declaration
   * reached through a symlink resolves to its target's directory, so anchoring
   * the normalized form alone watches the bytes and never the link. Retargeting
   * or replacing the link then goes unobserved, even though it is exactly what
   * decides which bytes the declaration names next. Both spellings are planned
   * through the same root selection, so the project-root hoist and the
   * nearest-existing-ancestor boundary still bound each of them, and the active
   * set drops one again whenever they coincide or share an ancestor.
   */
  private projectInputDeclarations(
    kind: "file" | "glob" | "reload" | "reload-directory",
  ): string[] {
    const known = this.declarationSpellings.get(kind);
    if (known !== undefined) return known;
    const select = (snapshot: ITtscProjectInputSnapshot): readonly string[] =>
      kind === "file"
        ? snapshot.files
        : kind === "glob"
          ? snapshot.globs
          : kind === "reload"
            ? (snapshot.reloadFiles ?? [])
            : (snapshot.reloadDirectories ?? []);
    const seen = new Set<string>();
    const declarations: string[] = [];
    for (const entry of [
      ...select(this.projectInputs),
      ...select(this.declaredProjectInputs),
    ]) {
      const key = resolveProjectInputPath(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      declarations.push(entry);
    }
    this.declarationSpellings.set(kind, declarations);
    return declarations;
  }

  private projectInputWatchRoot(
    kind: "file" | "glob" | "reload" | "reload-directory",
    declaration: string,
    target: string,
  ): string | undefined {
    const key = projectInputDeclarationKey(kind, declaration);
    const retained = this.projectInputWatchRoots.get(key);
    if (retained !== undefined && WatchPaths.isDirectory(retained))
      return retained;
    const resolved = ProjectInputWatchRules.projectInputRecursiveWatchRoot(
      target,
      this.projectInputs.root,
      this.projectInputIdentities(),
    );
    if (resolved !== undefined) this.projectInputWatchRoots.set(key, resolved);
    return resolved;
  }

  /** The index of the current exact declarations, in both their spellings. */
  private declaredInputIndex(): ProjectInputDeclarationIndex {
    if (
      this.projectInputIndex === undefined ||
      !this.projectInputIndexCurrent
    ) {
      this.projectInputIndex = new ProjectInputDeclarationIndex(
        (["file", "reload", "reload-directory"] as const).flatMap((kind) =>
          this.projectInputDeclarations(kind).map((location) => ({
            kind,
            path: location,
          })),
        ),
        this.snapshots.stat,
        this.projectInputIndex,
      );
      this.projectInputIndexCurrent = true;
    }
    return this.projectInputIndex;
  }

  /**
   * The exact declarations one named event can have moved, with the matches
   * they and the named file produced last, or undefined when the event needs
   * every declaration (#2148).
   *
   * A population of a thousand declared directories otherwise pays for every
   * one of them when an unrelated file appears. The event still needs them all
   * when its path does not tell which it concerns, when watchers are missing
   * and something unheard can have moved, and when a glob has to be walked.
   */
  private relatedProjectInputs(
    changed: string,
    contentEvent: boolean,
    identities: ProjectInputPathIdentityContext,
  ): RelatedProjectInputs | undefined {
    if (!this.projectInputWatchersReady) return undefined;
    const previous = this.projectInputMatches;
    const selected = this.declaredInputIndex().select(
      changed,
      contentEvent,
      ({ kind, path: location }) =>
        this.projectInputMatchKeys.has(
          projectInputDeclarationKey(kind, location),
        ),
    );
    if (selected === undefined) return undefined;
    const before = new Map<string, string>();
    const retain = (key: string): void => {
      const location = previous.get(key);
      if (location !== undefined) before.set(key, location);
    };
    const population = {
      files: [] as string[],
      globs: this.projectInputDeclarations("glob"),
      reloadDirectories: [] as string[],
      reloadDirectoryEntries: {} as Record<string, readonly string[]>,
      reloadFiles: [] as string[],
      root: this.projectInputs.root,
    };
    for (const { kind, path: location } of selected) {
      (kind === "file"
        ? population.files
        : kind === "reload"
          ? population.reloadFiles
          : population.reloadDirectories
      ).push(location);
      if (kind === "reload-directory") {
        const names =
          this.projectInputs.reloadDirectoryEntries?.[location] ??
          this.declaredProjectInputs.reloadDirectoryEntries?.[location];
        if (names !== undefined)
          population.reloadDirectoryEntries[location] = names;
      }
      const key = this.projectInputMatchKeys.get(
        projectInputDeclarationKey(kind, location),
      );
      if (key !== undefined) retain(key);
    }
    const changedKey = identities.resolve(changed).key;
    const parentKey = identities.resolve(path.dirname(changed)).key;
    // An edit of a file a glob matched adds and removes none (#2113).
    if (
      this.projectInputGlobKeys.has(changedKey) &&
      isExistingRegularFile(changed)
    )
      retain(changedKey);
    else if (population.globs.length !== 0) {
      const globs = {
        files: [],
        globs: population.globs,
        root: population.root,
      };
      if (
        createProjectInputMatcher(globs, identities)(changed) ||
        projectInputTopologyMayAffect(globs, changed, previous, identities)
      )
        return undefined;
    }
    // A match no selected declaration accounts for was reached some other way.
    if (
      (previous.has(changedKey) || previous.has(parentKey)) &&
      !before.has(changedKey) &&
      !before.has(parentKey)
    )
      return undefined;
    return { before, population, selected };
  }

  /**
   * Match the selected declarations again and carry every other match over.
   *
   * @returns The matches and fingerprints of the affected part alone.
   */
  private scanRelatedProjectInputs(
    related: RelatedProjectInputs,
    named: string | undefined,
    identities: ProjectInputPathIdentityContext,
  ): {
    next: Map<string, string>;
    scanned: ReturnType<typeof fingerprintProjectInputMatches>;
    commit(): void;
  } {
    const next = new Map<string, string>();
    const keys = new Map<string, string | undefined>();
    const index = this.declaredInputIndex();
    for (const declaration of related.selected) {
      const id = projectInputDeclarationKey(declaration.kind, declaration.path);
      // A link above the declaration can lead somewhere else by now, and later
      // events name the place it leads to.
      const identity = identities.resolve(declaration.path);
      if (
        identity.path.toLowerCase() !==
        path.resolve(declaration.path).toLowerCase()
      )
        index.add(declaration, identity.path);
      const matched = this.matchesProjectInput(declaration, identities);
      keys.set(id, matched ? identity.key : undefined);
      if (matched) next.set(identity.key, identity.path);
    }
    const holders = projectInputMatchHolders(
      this.projectInputMatchHolders,
      keys,
    );
    for (const [key, location] of related.before)
      if (
        !next.has(key) &&
        (this.projectInputGlobKeys.has(key) || holders.retained(key))
      )
        next.set(key, location);
    const scanned = fingerprintProjectInputMatches(
      next,
      this.readDirectory,
      this.snapshots,
      { named, snapshots: this.projectInputFileSnapshots },
      this.matchedDirectoryEntries(this.projectInputGlobKeys, holders.of),
    );
    const readAt = Date.now();
    return {
      next,
      scanned,
      commit: () => {
        for (const [id, key] of keys) this.holdProjectInputMatch(id, key);
        for (const key of related.before.keys())
          if (!next.has(key)) {
            this.projectInputMatches.delete(key);
            this.projectInputFingerprints.delete(key);
            this.projectInputReadAt.delete(key);
            this.projectInputFileSnapshots.delete(key);
          }
        for (const [key, location] of next) {
          this.projectInputMatches.set(key, location);
          this.projectInputFingerprints.set(
            key,
            scanned.fingerprints.get(key)!,
          );
          this.projectInputReadAt.set(key, readAt);
          const snapshot = scanned.snapshots.get(key);
          if (snapshot === undefined)
            this.projectInputFileSnapshots.delete(key);
          else this.projectInputFileSnapshots.set(key, snapshot);
        }
      },
    };
  }

  /** Record the match key a declaration produces now. */
  private holdProjectInputMatch(id: string, key: string | undefined): void {
    const last = this.projectInputMatchKeys.get(id);
    if (last === key) return;
    const holders = this.projectInputMatchHolders;
    if (last !== undefined) {
      const ids = holders.get(last)!;
      ids.delete(id);
      if (ids.size === 0) holders.delete(last);
    }
    if (key === undefined) this.projectInputMatchKeys.delete(id);
    else {
      this.projectInputMatchKeys.set(id, key);
      const ids = holders.get(key);
      if (ids === undefined) holders.set(key, new Set([id]));
      else ids.add(id);
    }
  }

  /**
   * The entries that count in a matched directory. A glob, an exact file
   * declaration or an unrestricted contributor counts the whole directory.
   * Index only the immediate parents of glob roots. Resolving the roots once
   * avoids a physical path query for every entry of every listed directory.
   */
  private matchedDirectoryEntries(
    globKeys: ReadonlySet<string>,
    holders?: (key: string) => Iterable<string>,
  ): (key: string) => ProjectDirectoryEntries {
    let roots: Map<string, Set<string>> | undefined;
    return (key) => {
      const ids = holders?.(key) ?? this.projectInputMatchHolders.get(key);
      const known = this.reloadDirectoryEntries();
      const united = new ReloadDirectoryEntries();
      let reload = false;
      for (const id of ids ?? []) {
        if (id.startsWith("reload-directory\0")) reload = true;
        united.add("", known.of(id));
      }
      const names = globKeys.has(key) ? undefined : united.of("");
      if (!reload) return { names };
      const globs = this.projectInputDeclarations("glob");
      if (globs.length === 0) return { names };
      if (roots === undefined) {
        roots = new Map();
        const identities = this.projectInputIdentities();
        for (const glob of globs) {
          const root = identities.resolve(literalGlobRoot(glob));
          const parent = identities.resolve(path.dirname(root.path));
          if (parent.key === root.key) continue;
          let names = roots.get(parent.key);
          if (names === undefined) roots.set(parent.key, (names = new Set()));
          names.add(path.basename(root.path));
        }
      }
      const children = roots.get(key);
      if (children === undefined) return { names };
      return {
        names,
        isData: (location, name) => {
          if (children.has(name)) return true;
          // Only an explicit probe can use another case spelling of a real
          // directory. A listing already supplies its native entry names.
          if (names === undefined) return false;
          const identities = this.projectInputIdentities();
          const target = identities.resolve(path.join(location, name)).path;
          return (
            identities.resolve(path.dirname(target)).key === key &&
            children.has(path.basename(target))
          );
        },
      };
    };
  }

  /** The entries that count in each declared reload directory, by declaration. */
  private reloadDirectoryEntries(): ReloadDirectoryEntries {
    if (this.projectInputEntries === undefined) {
      const entries = new ReloadDirectoryEntries();
      for (const directory of this.projectInputDeclarations("reload-directory"))
        entries.add(
          projectInputDeclarationKey("reload-directory", directory),
          // The normalized spelling already unites what its aliases name.
          this.projectInputs.reloadDirectoryEntries?.[directory] ??
            this.declaredProjectInputs.reloadDirectoryEntries?.[directory],
        );
      this.projectInputEntries = entries;
    }
    return this.projectInputEntries;
  }

  /** Whether an exact declaration stands for an input that exists now. */
  private matchesProjectInput(
    declaration: ProjectInputDeclarationIndex.Declaration,
    identities: ProjectInputPathIdentityContext,
  ): boolean {
    const stats = this.snapshots.stat(declaration.path);
    return (
      stats !== undefined &&
      (declaration.kind !== "reload-directory" || stats.isDirectory()) &&
      !this.isProjectInputCompilerOutput(
        declaration.path,
        identities,
        declaration.kind === "reload-directory" ? "directory" : undefined,
      )
    );
  }

  /** Where one declaration is observed now. */
  private projectInputWatchPlan(
    { kind, path: declaration }: ProjectInputDeclarationIndex.Declaration,
    identities: ProjectInputPathIdentityContext,
  ): ProjectInputWatchPlan {
    const target =
      kind === "reload-directory" ? declaration : path.dirname(declaration);
    if (
      this.isProjectInputCompilerOutput(
        declaration,
        identities,
        kind === "reload-directory" ? "directory" : undefined,
      )
    )
      return { key: undefined, link: false, root: undefined, target };
    const root = this.projectInputWatchRoot(kind, declaration, target);
    return {
      key: identities.resolve(
        root ??
          ProjectInputWatchRules.projectInputEntryWatchDirectory(target) ??
          target,
      ).key,
      link:
        kind !== "reload-directory" &&
        isSymbolicLink(path.resolve(declaration)),
      root,
      target,
    };
  }

  private refreshProjectInputs(
    location: string,
    changed?: string,
    skipUnobservedProjectInputWatchRoots = false,
    batch?: ProjectInputBatch,
    contentEvent = false,
    notification?: PendingNotification,
  ): boolean {
    // Only consecutive notifications of the same poll that acted on nothing can
    // share observations. Drop the view before any scan, rebind or callback
    // (#2118).
    const admission = batch?.admission;
    if (batch) batch.admission = undefined;
    if (!admission) this.beginLexicalTransaction();
    try {
      const previous = this.projectInputMatches;
      const identities = this.projectInputIdentities();
      const related =
        changed === undefined
          ? undefined
          : this.relatedProjectInputs(changed, contentEvent, identities);
      // Admission and reload classification must use the same declarations.
      const population =
        related?.population ??
        admission?.full?.population ??
        this.projectInputPopulation();
      const matches =
        (related === undefined ? admission?.full?.matches : undefined) ??
        createProjectInputMatcher(population, identities);
      const changedKey =
        changed === undefined ? undefined : identities.resolve(changed).key;
      const tracked =
        changed !== undefined &&
        (previous.has(changedKey!) ||
          // A removed child can no longer be statted, but changes its parent.
          previous.has(identities.resolve(path.dirname(changed)).key));
      const directlyMatched =
        tracked || (changed !== undefined && matches(changed));
      const topologyMatched =
        changed !== undefined &&
        (!directlyMatched || this.debugs) &&
        projectInputTopologyMayAffect(
          population,
          changed,
          previous,
          identities,
        );
      if (changed !== undefined && !directlyMatched && !topologyMatched) {
        if (batch)
          batch.admission =
            related === undefined
              ? { full: { population, matches } }
              : (admission ?? {});
        return false;
      }
      if (
        changed !== undefined &&
        this.isProjectInputCompilerOutput(changed, identities)
      )
        return false;
      // Rearm before snapshotting. A watcher that has to be replaced stops
      // delivering the moment it is closed, so a scan taken first would become
      // the baseline for a window in which nothing was watched, and anything
      // written there would never be announced again. Reinstalling first makes
      // the scan below observe whatever the gap swallowed.
      const strandsWatchers =
        changed !== undefined &&
        projectInputReplacementStrandsWatchers(
          population,
          changed,
          identities,
          this.backend.platform,
        );
      if (strandsWatchers) {
        this.retireProjectInputWatcher(location, identities);
        this.syncProjectInputWatchers();
      }
      // A second look reads only what its metadata shows to have moved.
      const named = notification?.again === true ? undefined : changedKey;
      const fingerprintOptions = {
        named,
        snapshots: this.projectInputFileSnapshots,
      };
      // When a named event hits an already-tracked regular non-symlink file
      // (e.g. an in-place edit or atomic rename-over-file) and does not strand
      // watchers, editing that file cannot add or remove glob members on its
      // own (#2113). Check explicit declarations and carry over previously
      // matched glob files instead of walking every glob directory tree; if any
      // carried-over glob file vanished or changed kind, fall back to the full
      // glob walk immediately.
      let next: Map<string, string>;
      let nextGlobKeys = this.projectInputGlobKeys;
      let scanned: ReturnType<typeof fingerprintProjectInputMatches>;
      let before: ReadonlyMap<string, string> = previous;
      let commit: (() => void) | undefined;
      if (related !== undefined) {
        // Nothing else can have moved, so every other match stays as it is.
        before = related.before;
        ({ commit, next, scanned } = this.scanRelatedProjectInputs(
          related,
          named,
          identities,
        ));
      } else if (
        changed !== undefined &&
        changedKey !== undefined &&
        !strandsWatchers &&
        population.globs.length !== 0 &&
        previous.has(changedKey) &&
        isExistingRegularFile(changed)
      ) {
        const explicit = this.collectExplicitProjectInputMatches(identities);
        next = new Map(explicit);
        for (const key of this.projectInputGlobKeys) {
          const entry = previous.get(key);
          if (entry !== undefined && !next.has(key)) next.set(key, entry);
        }
        scanned = fingerprintProjectInputMatches(
          next,
          this.readDirectory,
          this.snapshots,
          fingerprintOptions,
          this.matchedDirectoryEntries(nextGlobKeys),
        );
        let carriedEntryChangedKind = false;
        for (const key of this.projectInputGlobKeys) {
          if (
            !explicit.has(key) &&
            next.has(key) &&
            (scanned.snapshots.get(key)?.content ?? "") === ""
          ) {
            carriedEntryChangedKind = true;
            break;
          }
        }
        if (carriedEntryChangedKind) {
          const full = this.collectProjectInputMatches(identities);
          next = full.matches;
          nextGlobKeys = full.globKeys;
          scanned = fingerprintProjectInputMatches(
            next,
            this.readDirectory,
            this.snapshots,
            fingerprintOptions,
            this.matchedDirectoryEntries(nextGlobKeys),
          );
        }
      } else {
        const full = this.collectProjectInputMatches(identities);
        next = full.matches;
        nextGlobKeys = full.globKeys;
        // Every admitted event needs a scan, and reads only what moved.
        scanned = fingerprintProjectInputMatches(
          next,
          this.readDirectory,
          this.snapshots,
          fingerprintOptions,
          this.matchedDirectoryEntries(nextGlobKeys),
        );
      }
      const nextFingerprints = scanned.fingerprints;
      const readAt = Date.now();
      const { changedInputs, membershipChanged, selectionChanged } =
        projectInputDelta({
          next,
          nextFingerprints,
          previous: before,
          previousFingerprints: this.projectInputFingerprints,
        });
      const contentChanged = changedInputs.length !== 0;
      const reconciledChange = reconcileProjectInputChange({
        changed,
        changedInputs,
        globs: population.globs,
        selectionChanged,
        identities,
        next,
        previous: before,
        reloadDirectories: population.reloadDirectories ?? [],
        reloadDirectoryEntries: population.reloadDirectoryEntries,
      });
      // Both spellings classify the event. The normalized form names the file a
      // link pointed at when the snapshot was published, so after a retarget it
      // names the wrong one; only the declared form resolves to what the link
      // points at now, which is the selection this lane exists to protect.
      const reloadInput = {
        changed: reconciledChange,
        changedInputs,
        selectionChanged,
        globs: population.globs,
        reloadDirectories: population.reloadDirectories ?? [],
        reloadDirectoryEntries: population.reloadDirectoryEntries,
        reloadFiles: population.reloadFiles ?? [],
      };
      const reload = projectInputReloadEventShouldNotify(
        reloadInput,
        identities,
      );
      const invalidate = projectInputMembershipInvalidatesProgram({
        changed: reconciledChange,
        changedInputs,
        contentChanged,
        next,
        previous: before,
      });
      if (commit !== undefined) commit();
      else {
        this.projectInputMatches = next;
        this.projectInputGlobKeys = nextGlobKeys;
        this.adoptProjectInputFingerprints(nextFingerprints, readAt);
        this.projectInputFileSnapshots = scanned.snapshots;
      }
      // Only a declaration that is observed elsewhere now moves a watcher.
      if (
        related === undefined ||
        [...related.selected].some((declaration) => {
          const known = this.projectInputWatchPlans.get(
            projectInputDeclarationKey(declaration.kind, declaration.path),
          );
          const plan = this.projectInputWatchPlan(declaration, identities);
          return known?.key !== plan.key || known?.link !== plan.link;
        })
      )
        this.syncProjectInputWatchers(skipUnobservedProjectInputWatchRoots);
      // A JSON/TS/JS project-input member can simultaneously enter or leave
      // the compiler Program. Reconcile the compiler watch snapshot before
      // scheduling its resident invalidation, so runWatch's post-cycle refresh
      // does not rediscover the same delta as a broader execution reload.
      // A launcher whose builds report their membership learns it from the
      // build this starts, whose refresh passes over what this lane consumed.
      if (invalidate) {
        if (this.callbacks.onMembershipCandidates === undefined)
          this.refreshCompilerInputs(
            false,
            skipUnobservedProjectInputWatchRoots,
          );
        else this.markReferencedListingsStale();
      }
      const notify =
        projectInputEventShouldNotify({
          contentChanged,
          directlyMatched,
          membershipChanged,
        }) &&
        (reconciledChange === undefined ||
          this.isProjectInputCompilerOutput(reconciledChange, identities) ===
            false);
      this.reportProjectInputDecision({
        source: "project-input",
        location,
        namedChange: changed ?? null,
        ...reloadInput,
        directlyMatched,
        topologyMatched,
        membershipChanged,
        contentChanged,
        reload,
        invalidate,
        notify,
      });
      if (notify) {
        if (reload && reconciledChange !== undefined)
          this.reportConfigChange(
            reconciledChange,
            "project",
            membershipChanged,
          );
        else if (reload)
          this.callbacks.onInputChange({
            kind: "config",
            path: reconciledChange,
          });
        else {
          const change: WatchInputChange = {
            ...(invalidate ? { invalidate: true } : {}),
            kind: "project",
            path: reconciledChange,
          };
          if (reconciledChange === undefined)
            this.callbacks.onInputChange(change);
          else
            this.reportLoadInput(
              change,
              reconciledChange,
              WatchFileSnapshot.changedAt(
                this.snapshots.stat(reconciledChange),
              ),
            );
        }
      }
      // It did not move, or left, by an answer that can be old.
      if (
        notification?.changed !== undefined &&
        (!notify || (before.has(changedKey!) && !next.has(changedKey!)))
      )
        this.askAgain(notification);
      return true;
    } catch (error) {
      // A rename can invalidate the old filesystem object before the
      // replacement is readable. Rebind ancestor ownership even when the
      // population scan races that transient gap, so a later create cannot be
      // stranded without a watcher.
      this.attempt(
        () =>
          this.syncProjectInputWatchers(skipUnobservedProjectInputWatchRoots),
        location,
      );
      this.lose(location, error);
      return false;
    }
  }

  private collectExplicitProjectInputMatches(
    identities: ProjectInputPathIdentityContext,
  ): Map<string, string> {
    const matches = new Map<string, string>();
    this.projectInputMatchKeys.clear();
    this.projectInputMatchHolders.clear();
    // Both spellings are scanned, and each is resolved here rather than when
    // the snapshot arrived. A declaration reached through a symlink otherwise
    // keeps the identity it had when it was published, so retargeting the link
    // moves no key, changes no fingerprint, and the cycle never learns that the
    // bytes it depends on are now a different file.
    for (const kind of ["file", "reload", "reload-directory"] as const)
      for (const location of this.projectInputDeclarations(kind)) {
        const declaration = { kind, path: location };
        if (!this.matchesProjectInput(declaration, identities)) continue;
        const identity = identities.resolve(location);
        matches.set(identity.key, identity.path);
        this.holdProjectInputMatch(
          projectInputDeclarationKey(kind, location),
          identity.key,
        );
      }
    return matches;
  }

  private collectProjectInputMatches(
    identities: ProjectInputPathIdentityContext = this.projectInputIdentities(),
  ): { matches: Map<string, string>; globKeys: Set<string> } {
    const matches = this.collectExplicitProjectInputMatches(identities);
    const globKeys = new Set<string>();
    const globRoots = new Map<
      string,
      { root: string; patterns: CompiledProjectInputGlob[] }
    >();
    for (const glob of this.projectInputDeclarations("glob")) {
      const root = literalGlobRoot(glob);
      if (
        WatchPaths.isDirectory(root) === false ||
        this.isProjectInputCompilerOutput(root, identities, "directory")
      ) {
        continue;
      }
      const compiled = compileProjectInputGlob(glob, identities);
      const group = globRoots.get(compiled.rootKey) ?? {
        root: compiled.rootPath,
        patterns: [],
      };
      group.patterns.push(compiled);
      globRoots.set(compiled.rootKey, group);
    }
    // One native walk serves all patterns below a physical ancestor. Per-file
    // matching compiles each pattern once and prunes subtrees no pattern can
    // reach, avoiding per-entry `realpathSync` and `RegExp` allocations (#2113).
    for (const root of projectInputActiveWatchDirectories(
      [...globRoots.values()].map((group) => group.root),
      identities,
    )) {
      const rootSensitive = identities.caseSensitive(root);
      const patterns = [...globRoots.values()]
        .filter((group) => identities.isWithin(root, group.root))
        .flatMap((group) => {
          const relativeRoot = path.relative(root, group.root);
          const prefix =
            relativeRoot === "" ? [] : relativeRoot.split(path.sep);
          const prefixLower =
            rootSensitive !== true
              ? prefix.map((segment) => segment.toLowerCase())
              : undefined;
          return group.patterns.map((compiled) => ({
            compiled,
            prefix,
            prefixLower,
          }));
        });
      const stack: Array<{ directory: string; parts: readonly string[] }> = [
        { directory: root, parts: [] },
      ];
      while (stack.length !== 0) {
        const { directory: current, parts } = stack.pop()!;
        let entries: fs.Dirent[];
        try {
          entries = this.readDirectory(current, { withFileTypes: true });
        } catch (error) {
          if (isMissingPathError(error)) continue;
          throw error;
        }
        for (const entry of entries) {
          const location = path.join(current, entry.name);
          if (entry.isDirectory()) {
            const childParts = [...parts, entry.name];
            if (
              !patterns.some((item) =>
                globMayMatchBelow(
                  item.compiled,
                  item.prefix,
                  item.prefixLower,
                  rootSensitive,
                  childParts,
                ),
              )
            )
              continue;
            if (
              this.outputs.size !== 0 &&
              this.isProjectInputCompilerOutput(
                location,
                identities,
                "directory",
              )
            )
              continue;
            stack.push({ directory: location, parts: childParts });
          } else if (entry.isFile()) {
            const childParts = [...parts, entry.name];
            if (
              !patterns.some((item) =>
                globMatchesRelative(
                  item.compiled,
                  item.prefix,
                  item.prefixLower,
                  rootSensitive,
                  childParts,
                ),
              )
            )
              continue;
            if (this.isProjectInputCompilerOutput(location, identities))
              continue;
            const identity = identities.resolve(location);
            matches.set(identity.key, identity.path);
            globKeys.add(identity.key);
          }
        }
      }
    }
    return { matches, globKeys };
  }

  /**
   * Refresh compiler membership once for every directory a decision asked
   * about. A failed refresh still reports, once each, the reload inputs every
   * requested change names.
   *
   * A replacement can be delivered under only its vanished temporary name,
   * including when its malformed bytes prevent refresh. Reconcile active
   * reload-file snapshots on either outcome, deduplicate failed-refresh
   * recovery against actual reported movement, and preserve the original
   * refresh error after recovery. Batch moved owners through the existing rearm
   * operation before notifying, because a POSIX per-file handle still owns the
   * old inode. Unchanged snapshots stay quiet unless the existing
   * failed-refresh selector explicitly names or cannot find the reload input.
   */
  private refreshFromDirectories(
    refreshes: readonly DirectoryRefresh[],
    skipUnobservedProjectInputWatchRoots = false,
  ): void {
    // Background listings already opened these watches before reading.
    if (this.backgroundListings === undefined) {
      const arrivals: CreatedDirectory[] = [];
      for (const { changed, own } of refreshes)
        if (
          changed !== undefined &&
          own !== true &&
          WatchPaths.isDirectory(changed) &&
          !this.isCompilerOutputDirectory(changed)
        )
          arrivals.push(this.readArrival(changed));
      this.watchArrivals(arrivals);
    }
    let refreshFailure: { error: unknown } | undefined;
    let reportedReloads: Set<string> | undefined;
    try {
      reportedReloads = this.refreshCompilerInputs(
        true,
        skipUnobservedProjectInputWatchRoots,
      );
    } catch (error) {
      refreshFailure = { error };
    }
    try {
      if (this.closed) return;
      const reported = reportedReloads ?? this.reconcileCompilerReloadFiles();
      if (refreshFailure !== undefined) {
        for (const { changed } of refreshes) {
          for (const reload of reloadInputsForFailedTopologyRefresh(
            this.reloadFiles.values(),
            changed,
            this.lexicalIdentities,
          )) {
            if (this.closed) return;
            const key = this.pathKey(reload);
            if (reported.has(key)) continue;
            reported.add(key);
            this.callbacks.onInputChange({ kind: "config", path: reload });
          }
        }
      }
    } catch (error) {
      this.lose(refreshes[0]!.location, error);
    } finally {
      if (refreshFailure !== undefined)
        this.lose(refreshes[0]!.location, refreshFailure.error);
    }
  }

  /** Consume changed reload baselines and rearm replaced file owners. */
  private reconcileCompilerReloadFiles(strong = false): Set<string> {
    const changed: string[] = [];
    const rearm: string[] = [];
    const reported = new Set<string>();
    for (const reload of this.reloadFiles.values()) {
      if (this.closed) return reported;
      const movement = this.compilerFileMovement(reload, strong);
      if (movement.owner) rearm.push(reload);
      if (this.compilerMovementReports(reload, movement)) changed.push(reload);
    }
    if (rearm.length !== 0) this.rearmFileWatchers(rearm, true);
    for (const reload of changed) {
      if (this.closed) break;
      reported.add(this.pathKey(reload));
      this.reportCompilerFileChange(reload);
    }
    return reported;
  }

  /**
   * The keys of every member's directory and its ancestors, computed once per
   * set of directories holding members.
   */
  private memberAncestors(): ReadonlySet<string> {
    if (this.memberAncestorKeys !== undefined) return this.memberAncestorKeys;
    const keys = new Set<string>();
    const known = this.resolved?.members.directoryKeys;
    for (const directory of this.resolved?.holders ?? [])
      for (let current = directory; ; ) {
        const key = known?.get(current) ?? this.pathKey(current);
        if (keys.has(key)) break;
        keys.add(key);
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
      }
    this.memberAncestorKeys = keys;
    return keys;
  }

  private isCompilerOutputDirectory(location: string): boolean {
    // An output such as "." or "src" can also hold compiler inputs. Match
    // the event planner's member-free output rule when arming watches.
    for (const [key, output] of this.outputs)
      if (
        WatchPaths.isPathWithin(output, location, this.lexicalIdentities) &&
        !this.memberAncestors().has(key)
      )
        return true;
    return false;
  }

  private isProjectInputCompilerOutput(
    location: string,
    identities: ProjectInputPathIdentityContext,
    kind: "file" | "directory" = "file",
  ): boolean {
    return projectInputCompilerOutputContains({
      compilerInputs: this.files,
      cache: this.projectInputOutputs,
      identities,
      location,
      outputFiles: kind === "file" ? this.outputFiles : undefined,
      outputs: this.outputs,
      projectRoot: this.projectInputs.root,
    });
  }

  private classifyCompilerInput(
    location: string,
  ): "compiler" | "config" | "plugin" {
    if (this.isPluginInput(location)) return "plugin";
    return this.reloadFiles.has(this.pathKey(location)) ? "config" : "compiler";
  }

  /**
   * Note a notification at `location` against the plugin inputs it may have
   * moved, to be decided once the delivery it came in has reached every
   * listener (`decidePluginNotifications`).
   *
   * A watcher reports more than an edit. Windows reports a directory's entry as
   * changed when only its metadata moved, such as its access time after a build
   * enumerated it, and a notification taken at its word restarted the resident
   * check host for a plugin whose sources nobody edited. An input is decided by
   * what its build reads, which is every one of its source files, so the
   * notifications of one delivery are decided together: an install or a
   * checkout brings hundreds, and each input they name is read once. A location
   * no input covers, such as a directory above one, names every input.
   *
   * @param network Whether the event came from a network drive, where an input
   *   that did not seem to move is compared again.
   */
  private notePluginNotification(location: string, network = false): void {
    const resolved = path.resolve(location);
    const covering = this.extraInputs.filter((input) =>
      pluginSourceCovers(input, resolved, "entry"),
    );
    for (const input of covering.length === 0 ? this.extraInputs : covering) {
      this.recordPluginNotification(input, location);
      if (network) this.doubtedPlugins.add(this.pathKey(input));
    }
    if (this.pluginNotificationsScheduled) return;
    this.pluginNotificationsScheduled = true;
    // A watcher backend hands one delivery to its listeners within one turn
    // of the event loop, so the check phase after that turn holds all of it.
    setImmediate(() => this.decidePluginNotifications());
  }

  /** Retain one reportable location for an input's pending comparison. */
  private recordPluginNotification(input: string, location: string): void {
    const key = this.pathKey(input);
    const locations = this.pendingPluginNotifications.get(key) ?? new Set();
    locations.add(location);
    this.pendingPluginNotifications.set(key, locations);
  }

  /**
   * Report every location noted for a plugin input whose state moved, once
   * each, and record the state it moved to. A notification that moved no input
   * is dropped.
   *
   * Whether a build must rerun and what must be watched are separate questions.
   * A delivery can name a directory created below an input: while it is empty
   * it moves nothing a build reads, yet it needs a watcher of its own before a
   * file lands in it, or on a platform whose watcher reports a directory's
   * direct entries alone that file reaches no watcher. So the watchers are
   * synced first, and what a directory they start watching already holds is
   * noted into this same decision (`syncExtraWatchers`). A directory that took
   * the place of a watched one is such a directory too.
   */
  private decidePluginNotifications(retryRacedAlias = true): void {
    if (this.closed) {
      this.pendingPluginNotifications = new Map();
      this.pluginNotificationsScheduled = false;
      return;
    }
    this.attempt(() => {
      this.beginLexicalTransaction();
      this.retireReplacedWatchers(
        this.extraWatchers,
        [
          ...new Set(
            [...this.pendingPluginNotifications.values()].flatMap(
              (locations) => [...locations],
            ),
          ),
        ].filter(WatchPaths.isDirectory),
      );
      // Still scheduled while syncing, so what the sync notes joins this
      // decision instead of scheduling another.
      this.syncExtraWatchers(retryRacedAlias);
    });
    this.pluginNotificationsScheduled = false;
    const pending = this.pendingPluginNotifications;
    this.pendingPluginNotifications = new Map();
    const doubted = new Set(this.doubtedPlugins);
    this.doubtedPlugins.clear();
    const reported = new Set<string>();
    const decide = (input: string): void => {
      const key = this.pathKey(input);
      const locations = pending.get(key);
      if (locations === undefined) return;
      const state = pluginInputState(
        input,
        this.pluginInputIdentities,
        this.lexicalIdentities,
      );
      const previous = this.pluginInputStates.get(key);
      this.pluginInputStates.set(key, state);
      const moved = previous?.signature !== state.signature;
      if (
        doubted.has(key) &&
        (!moved || ![...locations].every((location) => fs.existsSync(location)))
      )
        this.lookAgain("plugin", input, () =>
          this.notePluginNotification(input),
        );
      if (!moved) return;
      for (const location of locations) {
        if (reported.has(location)) continue;
        reported.add(location);
        this.callbacks.onInputChange({ kind: "plugin", path: location });
      }
    };
    // What was noted for an input that fails is gone, so its plugin is loaded
    // again. The others are still compared.
    for (const input of this.extraInputs)
      this.attempt(() => decide(input), input, true);
  }

  /**
   * Whether a path is one a plugin build keys on: the plugin input itself, or a
   * path below it outside every directory the build passes over
   * (`pluginSourceCovers`). A write in a plugin module's `node_modules` or
   * `.git` is not one, whatever watcher heard it.
   *
   * Windows can report writes inside a pruned directory at its own entry.
   * Ignore those unless the directory replaced a selected file, is itself a
   * selected root or has no usable baseline (#3192).
   */
  private isPluginInput(location: string): boolean {
    if (this.extraInputs.length === 0) return false;
    const resolved = path.resolve(location);
    if (
      prunesPluginSourceDirectory(path.basename(resolved)) &&
      WatchPaths.isDirectory(resolved)
    ) {
      const entry = this.pathKey(resolved);
      return this.extraInputs.some((input) => {
        if (!pluginSourceCovers(input, resolved, "entry")) return false;
        const key = this.pathKey(input);
        const previous = this.pluginInputStates.get(key);
        return (
          key === entry ||
          previous === undefined ||
          previous.unreadable === true ||
          previous.prunableFiles?.has(entry) === true
        );
      });
    }
    return this.extraInputs.some((input) =>
      pluginSourceCovers(input, resolved, "entry"),
    );
  }
  private writeDebug(text: string): void {
    if (this.callbacks.onDebug !== undefined) this.callbacks.onDebug(text);
    else process.stdout.write(text);
  }

  /** Tell what a directory watch did, with the time, for a watch that is quiet. */
  private reportWatch(what: string, detail: Record<string, unknown>): void {
    const at = new Date().toISOString();
    this.writeDebug(
      `[ttsc:debug] watch ${what} ${JSON.stringify({ at, ...detail })}\n`,
    );
  }

  private reportProjectInputDecision(decision: Record<string, unknown>): void {
    if (!this.debugs) return;
    this.writeDebug(
      `[ttsc:debug] project-input decision ${JSON.stringify(decision)}\n`,
    );
  }
}

type WatchTopologyOptions = Pick<
  TtscBuildOptions,
  | "binary"
  | "cacheDir"
  | "compilerArgsCwd"
  | "compilerProjectSelections"
  | "emit"
  | "env"
  | "outDir"
  | "passthrough"
  | "projectRoot"
  | "tsconfig"
> & {
  cwd: string;
  files: readonly string[];
  pinCompilerProject?: boolean;
};

type WatchTopologyCallbacks = {
  /** Group delivery during one synchronous decision loop. Return its flush. */
  beginNotificationBatch?(): () => void;
  onDebug?(text: string): void;
  /** Lost configuration or plugin coverage requires execution selection (#3218). */
  onError(location: string, error: unknown, reload?: true): void;
  /**
   * An input changed. `changedAt` and `seenAt` have the meaning of `onRewrite`.
   * They stand only at an input that a plugin or a package names, since the
   * load of a build can have written it.
   */
  onInputChange(
    change: WatchInputChange,
    changedAt?: number,
    seenAt?: number,
  ): void;
  /**
   * Ask the resident host whether paths that appeared, left or changed outside
   * the Program can move its membership. `unknown` when no host can tell. With
   * this callback every build reports its membership, so one that moves starts
   * a build in place of a listing.
   */
  onMembershipCandidates?(
    paths: readonly string[],
  ): Promise<WatchMembershipAnswer>;
  onProjectInputWatchUnavailable?(roots: readonly string[]): void;
  onProjectInputWatchRoots?(roots: readonly string[]): void;
  /**
   * A tracked file was written again with the bytes last observed, at
   * `changedAt` in epoch milliseconds. It concerns only a build that ran then.
   * On a network drive `seenAt` is the latest moment of the writing by the
   * clock of this computer (`LocalEntryTimes`).
   */
  onRewrite?(
    change: WatchInputChange,
    changedAt: number,
    seenAt?: number,
  ): void;
  onTopologyChange(): void;
  /**
   * Ask the host that answered the last build where the compiler looks for what
   * its Program could not resolve. Undefined when no host can tell.
   */
  onUnresolvedLookups?(): Promise<ResidentCheckLookups | undefined>;
};

/** The notification rules of the directory and file watches of a topology. */
type WatchBackend = {
  platform: NodeJS.Platform;

  /** Whether macOS directory watches announce the events they lose. */
  streams: () => boolean;

  /**
   * Whether the system may answer for a directory from what a server said
   * earlier although another machine wrote there. No directory by default.
   */
  network?: (directory: string) => boolean;

  /**
   * What the server that holds a project says the time is, in nanoseconds by
   * device (`LocalEntryTimes.readClock`). Without it no server is asked.
   */
  clock?: (project: string) => ReadonlyMap<bigint, bigint>;
};

const NATIVE_BACKEND: WatchBackend = {
  clock: LocalEntryTimes.readClock,
  platform: process.platform,
  streams: () => FseventsStreams.shared() !== undefined,
  // On other systems a watch hears only what this machine wrote. A folder out
  // of reach has lost its watch too, which is opened again later.
  network: (directory) => isNetworkFolder(directory),
};

/** What the topology asks of everything that waits at places of its own. */
type PlaceOwner = {
  close: () => void;
  /** Ask every place again, as after lost names. */
  hear: () => unknown;
  /** Whether a place is unknown or not heard. */
  readonly incomplete: boolean;
  /** What is still to be decided, as a promise where something else answers. */
  readonly pending: Promise<void> | boolean | undefined;
  /** Open what failed again, and tell whether anything was closed. */
  reopen: () => boolean;
};

/** The attempts to open what the system ended (`reopenLater`). */
type Reopening = {
  /** Calls the next look off. */
  cancel?: () => void;
  /** Milliseconds until the next look. */
  delay: number;
  /** The lanes that tell by a flag of their own whether everything is open. */
  lanes: Set<"plugin" | PendingNotification["lane"]>;
  /**
   * The locations and errors that were told since the last refresh began, each
   * with whether it was told as a loss of what selects the execution.
   */
  told: Map<string, boolean>;
  /** Whether one is under way, or what it asked for is. */
  trying: boolean;
};

type ResolvedWatchTopology = {
  analysisOnly: boolean;
  /** Selection and options, with ordered input snapshots compared separately. */
  basis: string;
  /** Which sources of the root project import without a word. */
  imports: UnspokenImports;
  inputs: readonly (readonly string[])[];
  /** Suffixes the selected configs' content mappers admit, in lower case. */
  mapped: string[];
  directories: Map<string, string>;
  files: Map<string, string>;
  /** The directories that directly hold one of `files`. */
  holders: ReadonlySet<string>;
  /**
   * Build info and positional outputs determined by options, without
   * membership.
   */
  fixedOutputFiles: Map<string, string>;
  products: CompilerOutputFiles;
  outputs: Map<string, string>;
  reloadFiles: Map<string, string>;
  members: WatchTopologyMembers;
};

/** What decides whether a project input is a compiler output. */
type CompilerOutputs = {
  compilerInputs: ReadonlyMap<string, string>;
  outputFiles: ReadonlyMap<string, string>;
  outputs: ReadonlyMap<string, string>;
};

/** What the next topology needs to key only the members that moved (#2149). */
type WatchTopologyMembers = {
  /** The path key of each listed compiler input by resolved spelling. */
  keys: Map<string, string>;
  /** Directory keys used by the walk from holders to project roots. */
  directoryKeys: Map<string, string>;
  /** How many listed inputs lie directly in each directory. */
  directories: Map<string, number>;
  /** Keys a config, a response file or a positional file holds on its own. */
  pinned: ReadonlySet<string>;
  /** The projects, with the emit options their outputs were inferred from. */
  projects: readonly {
    emit: EffectiveCompilerEmit | undefined;
    project: ITtscParsedProjectConfig;
  }[];
  /** Whether two spellings share one key, so removing one may not free it. */
  aliased: boolean;
};

type ProjectInputBatch = {
  /**
   * The current transaction began after the batch arrived and nothing was acted
   * on since, so its observations still stand.
   */
  admission?: {
    /** Every declaration, when an event needed them all. */
    full?: {
      population: ITtscProjectInputSnapshot;
      matches: (location: string) => boolean;
    };
  };
  /** Whether lost names already asked every place that is waited at. */
  asked?: true;
  /** The names in each folder a differing event name made the batch read. */
  listed?: Map<string, readonly string[]>;
};

/**
 * Where one exact declaration is observed: the directory that holds it or
 * stands above it (`target`), the recursive root chosen for that, if any, and
 * the identity of the directory its events come from, absent for an output.
 * `link` tells that the declaration is itself a link.
 */
type ProjectInputWatchPlan = {
  key: string | undefined;
  link: boolean;
  root: string | undefined;
  target: string;
};

/** The part of the declared inputs one named event can have moved. */
type RelatedProjectInputs = {
  /** The matches that part produced last. */
  before: Map<string, string>;
  population: ITtscProjectInputSnapshot & { reloadDirectories: string[] };
  selected: ReadonlySet<ProjectInputDeclarationIndex.Declaration>;
};

type PendingNotification = {
  changed: string | undefined;
  gap: boolean;
  lane: "compiler" | "project-input";
  location: string;
  /** The second look on a network drive (`lookAgain`), which asks for none. */
  again?: true;
  /** Whether the watch that told it lies on a network drive. */
  network?: boolean;
  /** The watched directory itself was named, and it stands where it stood. */
  own?: true;
  rename: boolean;
};

type DirectoryRefresh = {
  changed: string | undefined;
  location: string;
  /** Ask about the watched directory's own name, and not about what it holds. */
  own?: true;
  /** The entry under a stored name that is new to the watch. */
  respelled?: string;
  /** Leave project-input roots no watcher could observe to their own retry. */
  skipUnobserved?: boolean;
};

type MembershipQuestion = {
  /** The directories the events named, as they are now. */
  arrivals: CreatedDirectory[];
  /** Each path not announced yet in this state, by key. */
  candidates: Map<string, { path: string; state: string }>;
  /** Whether a member is gone. */
  moved: boolean;
  /** Whether the events name everything that changed. */
  named: boolean;
};

type BackgroundListing = { question: string; since: number } & (
  | { inputs: string[] }
  | { error: unknown }
);

type WatchTopologySnapshots = Pick<
  typeof WatchFileSnapshot,
  "read" | "readAsync" | "stat" | "statAsync"
> & {
  /** Compiler directory observations at registration and on arrival. */
  readEntries?: (directory: string) => fs.Dirent[];
  entryChangedAt?: (file: string) => number | undefined;
  /** Inspect entries themselves, including links whose targets may be gone. */
  entries?: {
    lstat(file: string, options: { bigint: true }): Promise<fs.BigIntStats>;
    readdir(
      directory: string,
      options: { withFileTypes: true },
    ): Promise<fs.Dirent[]>;
  };
};

/** Milliseconds between two readings of workspace metadata. */
const METADATA_POLL_MS = 200;

/** Milliseconds until closed watches are looked for, first and at most. */
const FIRST_REOPENING_MS = 1_000;
const LONGEST_REOPENING_MS = 60_000;

/**
 * Milliseconds for which Windows keeps an answer about a file or folder of a
 * network drive by default, and a spare for what asks beside a running timer.
 */
const NETWORK_CACHE_MS = 10_000;
const NETWORK_SPARE_MS = 1_000;

/** How many metadata lookups one scan keeps waiting on the disk. */
const SCAN_LANES = 32;

/** How many files one scan reads at once (`WatchFileSnapshot.seed`). */
const READ_LANES = 4;

/** More names than this are one question about the whole Program. */
const MAX_LOST_NAMES = 1_024;

function isPackageManifest(location: string): boolean {
  return path.basename(location).toLowerCase() === "package.json";
}

/**
 * When a path's content or metadata last changed, in epoch milliseconds: the
 * later of its modification and change times. A read that only updates the
 * last-access time moves neither (#2018).
 */
function compilerContentChangedAt(location: string): number | undefined {
  return WatchFileSnapshot.changedAt(WatchFileSnapshot.stat(location));
}

/** A candidate's metadata and owner from the observation of its kind. */
function candidateState(stats: fs.BigIntStats | undefined): string {
  const { content, owner } = WatchFileSnapshot.stamp(stats, "");
  return `${content}/${owner}`;
}

type CompilerListing = {
  /** Immutable snapshot shared across equal listings. */
  inputs: readonly string[];
  /** Fully rooted compiler spellings before native separator normalization. */
  spellings?: readonly string[];
  question: string;
  /** The parsed config the listing was asked under. */
  selection: string;
  /**
   * Whether these inputs stand in for a root project nothing listed yet: a
   * reporting build follows the refresh that registered its watchers, and its
   * report answers the first membership in place of a startup listing.
   */
  pending?: true;
  /**
   * When the first refresh that left this root project waiting ran, in epoch
   * milliseconds. The build whose report it awaits began after it, so a member
   * changed since then may be one that build never read.
   */
  pendingSince?: number;
  /**
   * When the compiler read behind these inputs started, in epoch milliseconds.
   * A build's report carries the time the caller's membership revision last
   * moved, which precedes the build's reads. A report without that time keeps
   * the time of the most recent listing, which precedes the build's reads
   * unless a listing ran during the build; then a report that differs from that
   * listing notifies and rebuilds, and a matching one only makes the time more
   * conservative. Absent when no read of this topology has a known start.
   */
  since?: number;
  /** Whether one of its files or a config changed since the compiler answered. */
  stale: boolean;
};

/**
 * One compiler request for all references. A response file can change while its
 * token stays the same. An own undefined override masks an inherited variable
 * and would disappear from a serialized object (#3492).
 */
function listingQuestion({
  options,
  selection,
}: ReturnType<typeof resolveWatchProjects>): string {
  return JSON.stringify([
    options.binary ?? null,
    options.compilerArgsCwd ?? null,
    Object.entries(options.env ?? {}),
    options.passthrough ?? null,
    options.pinCompilerProject ?? null,
    [...selection.observations],
  ]);
}

/** Include the inherited declarations that merged compiler options omit. */
function listingSelection(project: ITtscParsedProjectConfig): string {
  return JSON.stringify([project, [...(project.configFiles ?? [])]]);
}

/**
 * One folder of a plugin or the entry that names it, with raw names where
 * decoding loses bytes. `tree` is the folder that tells where all of it lies.
 */
type PluginRegistration =
  | { target: string; tree: string; entry?: string }
  | { directory: Buffer; name?: Buffer };

/** What a live watch keeps of the directory it was opened on. */
type WatchedDirectory = {
  identity: string | undefined;
  location: string;
  parent?: { identity: string | undefined; location: string };
  /** The physical path a directory's own watch was opened under. */
  registration?: string;
};

/** What the system tells of a watched folder; `gap` tells that names were lost. */
type FolderEvent = {
  event: "change" | "rename";
  filename: string | null;
  gap: boolean;
};

/**
 * A folder as its watch found it, the path the system watches, and whether a
 * server holds it.
 */
type OpenedFolder = {
  identity: string | undefined;
  network: boolean;
  registration: string;
};

/**
 * A watch limit leaves several places uncovered, so no single key applies.
 * `ended` tells a watch that was open from one the system refused.
 */
type InputDirectoryFailure = (
  location: string,
  error: unknown,
  lost: (key: string) => boolean,
  key: string | undefined,
  ended?: boolean,
) => void;

type CompilerFileMovement = {
  content: boolean;
  owner: boolean;
};

/** The projects a watch lists, root first, and the options it lists them with. */
function resolveWatchProjects(
  options: WatchTopologyOptions,
  identities: ProjectInputPathIdentityContext,
): {
  options: WatchTopologyOptions;
  projects: ITtscParsedProjectConfig[];
  selection: ReturnType<typeof CompilerProjectSelection.read>;
} {
  const selection = CompilerProjectSelection.read(options);
  if (selection.inspectionError !== undefined) throw selection.inspectionError;
  return {
    options: {
      ...options,
      compilerArgsCwd: selection.compilerArgsCwd,
      pinCompilerProject: selection.projectGuard.length !== 0,
    },
    // A positional file is emitted by building its whole project, so the
    // project's Program and references are its inputs as in project mode, as
    // tsc's watch of a file follows its imports.
    projects: readReferencedProjects(selection.project, identities),
    selection,
  };
}

function resolveWatchTopology(
  options: WatchTopologyOptions,
  identities: ProjectInputPathIdentityContext,
  getCompilerInputs: (
    project: ITtscParsedProjectConfig,
    options: WatchTopologyOptions,
    question: string,
    selection: string,
    checkListing?: () => void,
  ) => readonly string[],
  previous?: ResolvedWatchTopology,
): ResolvedWatchTopology {
  const selected = resolveWatchProjects(options, identities);
  const { projects, selection } = selected;
  options = selected.options;
  const question = listingQuestion(selected);
  const selections = projects.map(listingSelection);
  // Check a synchronous compiler call before proceeding to another project.
  // Reports and cached answers execute no compiler. Check the response files
  // once for the whole batch, including any last compiler call (#3493).
  const check = () => CompilerProjectSelection.assertCurrent(selection);
  const inputs = projects.map((project, index) =>
    getCompilerInputs(
      project,
      options,
      question,
      selections[index]!,
      index + 1 < projects.length ? check : undefined,
    ),
  );
  check();
  // JSON strings escape newlines, so the parts need no second encoding.
  const basis = [
    JSON.stringify([
      options.cwd,
      options.files,
      options.emit,
      options.outDir,
      options.tsconfig,
    ]),
    question,
    ...selections,
  ].join("\n");
  // Equal listings share their arrays. Keep the project order without
  // serializing every source path on every warm build (#2118).
  if (
    previous?.basis === basis &&
    inputs.every((files, i) => files === previous.inputs[i])
  )
    return previous;
  if (previous?.basis === basis) {
    const revised = reviseWatchTopology(previous, inputs, identities);
    if (revised !== undefined) return revised;
  }
  const files = new Map<string, string>();
  const fixedOutputFiles = new Map<string, string>();
  const products: CompilerOutputFiles = { files: new Map(), shared: new Map() };
  const addOutput = (file: string) =>
    updateCompilerOutput(products, file, identities, 1);
  const outputs = new Map<string, string>();
  const reloadFiles = new Map<string, string>();
  const roots: string[] = [];
  const listed = new Map<string, string>();
  const emits: (EffectiveCompilerEmit | undefined)[] = [];
  const { assignments, observations } = selection;
  const analysisOnly =
    passthroughBooleanOption(assignments, "--noEmit") ??
    (options.emit === undefined
      ? selection.project.compilerOptions.noEmit === true
      : options.emit === false);
  for (const [index, project] of projects.entries()) {
    const compilerInputs = inputs[index]!;
    roots.push(project.root);
    addPaths(files, project.configPaths, identities);
    addPaths(reloadFiles, project.configPaths, identities);
    if (index === 0) {
      addPaths(files, observations.keys(), identities);
      addPaths(reloadFiles, observations.keys(), identities);
    }
    addPaths(files, compilerInputs, identities, listed);
    // A positional build writes into a private directory and copies out one
    // file, so the project's own outputs are not its products.
    if (options.files.length !== 0) continue;
    const emit = effectiveCompilerEmit(project, options, assignments);
    if (!analysisOnly && (emit.javascript || emit.declaration))
      emits[index] = emit;
    const compilerOutputs = resolveCompilerOutputs(project, emit);
    addPaths(fixedOutputFiles, compilerOutputs.files, identities);
    for (const file of compilerOutputs.files) addOutput(file);
    if (emits[index] !== undefined) {
      visitCompilerOutputs(
        project,
        emit,
        new Set(compilerInputs),
        identities,
        addOutput,
      );
      addPaths(outputs, compilerOutputs.directories, identities);
    }
  }
  if (options.files.length !== 0) {
    const project = selection.project;
    const positionalInputs = options.files.map((file) =>
      path.resolve(options.cwd, file),
    );
    if (
      positionalInputs.length === 1 &&
      CompilerProjectSelection.fileEmit(selection, options.emit) === "copy"
    ) {
      const output = resolveSingleFileOutput(
        {
          cliOutDir: options.outDir,
          cwd: options.cwd,
          file: positionalInputs[0]!,
          tsconfig: options.tsconfig,
        },
        project,
        assignments,
      );
      addPaths(fixedOutputFiles, [output], identities);
      addOutput(output);
    }
    addPaths(files, positionalInputs, identities);
  }
  CompilerProjectSelection.assertCurrent(selection);
  const pinned = new Set(reloadFiles.keys());
  for (const file of options.files)
    pinned.add(WatchPaths.pathKey(path.resolve(options.cwd, file), identities));
  const aliased = hasWatchMemberAliases(listed, files, reloadFiles);
  const members = new Map<string, number>();
  for (const location of listed.keys()) countMember(members, location, 1);
  const holders = aliased
    ? new Set([...files.values()].map((file) => path.dirname(file)))
    : memberDirectories(files, pinned, members);
  const { directories, keys: directoryKeys } = collectTopologyDirectories(
    holders,
    roots,
    identities,
  );
  return {
    analysisOnly,
    basis,
    imports: unspokenImports(selection),
    inputs,
    mapped: contentMapperSuffixes(projects),
    directories,
    files,
    holders,
    fixedOutputFiles,
    products,
    outputs,
    reloadFiles,
    members: {
      keys: listed,
      directoryKeys,
      directories: members,
      pinned,
      projects: projects.map((project, index) => ({
        emit: emits[index],
        project,
      })),
      aliased,
    },
  };
}

/**
 * The directories that directly hold a tracked file, where every file has one
 * spelling: those of the files a config, a response file or a positional file
 * names, and those the listed inputs were counted in.
 */
function memberDirectories(
  files: ReadonlyMap<string, string>,
  pinned: ReadonlySet<string>,
  listed: ReadonlyMap<string, number>,
): Set<string> {
  const directories = new Set<string>();
  for (const key of pinned) {
    const file = files.get(key);
    if (file !== undefined) directories.add(path.dirname(file));
  }
  for (const directory of listed.keys()) directories.add(directory);
  return directories;
}

function countMember(
  members: Map<string, number>,
  location: string,
  step: 1 | -1,
): void {
  const directory = path.dirname(location);
  const count = (members.get(directory) ?? 0) + step;
  if (count === 0) members.delete(directory);
  else members.set(directory, count);
}

/**
 * Derive the topology of a moved membership from the last one under the same
 * selection: the members in both keep their keys, the departed leave, and only
 * the arrivals, their outputs and directories nothing held are keyed (#2149).
 * Comparing the listings costs one walk of their names and no filesystem call.
 *
 * @returns Undefined when one key has several spellings, before or after, where
 *   a departure does not tell whether its key is free. The caller then resolves
 *   the whole topology.
 */
function reviseWatchTopology(
  previous: ResolvedWatchTopology,
  inputs: readonly (readonly string[])[],
  identities: ProjectInputPathIdentityContext,
): ResolvedWatchTopology | undefined {
  const { members } = previous;
  if (members.aliased) return undefined;
  const current = new Set<string>();
  for (const listing of inputs)
    for (const location of listing) current.add(location);
  const before = members.keys;
  const files = new Map(previous.files);
  const keys = new Map(members.keys);
  const counts = new Map(members.directories);
  let directoriesMoved = false;
  for (const location of before.keys()) {
    if (current.has(location)) continue;
    const key = keys.get(location)!;
    keys.delete(location);
    if (!members.pinned.has(key)) files.delete(key);
    countMember(counts, location, -1);
    directoriesMoved ||= !counts.has(path.dirname(location));
  }
  for (const location of current) {
    if (before.has(location)) continue;
    const key = WatchPaths.pathKey(location, identities);
    const held = files.get(key);
    if (held !== undefined && held !== location) return undefined;
    directoriesMoved ||= !counts.has(path.dirname(location));
    files.set(key, location);
    keys.set(location, key);
    countMember(counts, location, 1);
  }
  let products = previous.products;
  const update = (file: string, step: 1 | -1) => {
    if (products === previous.products) {
      products = { files: new Map(products.files), shared: new Map() };
      for (const [key, names] of previous.products.shared)
        products.shared.set(key, new Map(names));
    }
    updateCompilerOutput(products, file, identities, step);
  };
  for (const [index, { emit, project }] of members.projects.entries()) {
    if (emit === undefined || inputs[index] === previous.inputs[index])
      continue;
    const was = inputs.length === 1 ? before : new Set(previous.inputs[index]);
    const now = inputs.length === 1 ? current : new Set(inputs[index]);
    visitCompilerOutputs(
      project,
      emit,
      was.keys(),
      identities,
      (file) => update(file, -1),
      now,
    );
    visitCompilerOutputs(
      project,
      emit,
      now,
      identities,
      (file) => update(file, 1),
      was,
    );
  }
  const holders = directoriesMoved
    ? memberDirectories(files, members.pinned, counts)
    : previous.holders;
  const { directories, keys: directoryKeys } = directoriesMoved
    ? collectTopologyDirectories(
        holders,
        members.projects.map(({ project }) => project.root),
        identities,
        members.directoryKeys,
      )
    : { directories: previous.directories, keys: members.directoryKeys };
  return {
    ...previous,
    inputs,
    directories,
    files,
    holders,
    products,
    members: { ...members, directories: counts, keys, directoryKeys },
  };
}

type UnspokenImports = {
  /** Synthetic imports and candidate order for this selection. */
  redirected: ReturnType<typeof SourceImports.redirects>;
  /** Whether the compiler reports no import of a source without declarations. */
  unchecked: (file: string) => boolean;
};

/**
 * Tell which sources the compiler lets import an untyped module silently.
 *
 * `noImplicitAny` follows `strict`, which is on unless it is turned off. A
 * JavaScript source counts as unchecked without `checkJs`; one that asks for
 * the check itself only costs the scan of its imports.
 */
function unspokenImports(
  selection: ReturnType<typeof CompilerProjectSelection.read>,
): UnspokenImports {
  const { assignments: values, project } = selection;
  const option = (name: string): unknown =>
    values.has(name) ? values.get(name) : project.compilerOptions[name];
  const implicitAny = option("noImplicitAny");
  const loose =
    option("noCheck") === true ||
    (typeof implicitAny === "boolean"
      ? !implicitAny
      : option("strict") === false);
  const scripts = option("checkJs") !== true;
  const declarations = option("skipLibCheck") === true;
  return {
    redirected: SourceImports.redirects(selection),
    unchecked: (file) =>
      loose ||
      (scripts && /\.[cm]?jsx?$/i.test(file)) ||
      (declarations && isDeclarationFile(file)),
  };
}

/**
 * The suffixes the projects' content mappers admit, over every config in their
 * chains: an overridden declaration only costs a listing more. They come from
 * the bytes each project was read from, since every build's report resolves the
 * projects again and one reading of a config serves it (samchon/ttsc#2484).
 */
function contentMapperSuffixes(
  projects: readonly ITtscParsedProjectConfig[],
): string[] {
  const suffixes = new Set<string>();
  const configs = new Map<string, Readonly<Record<string, unknown>>>();
  for (const project of projects)
    for (const config of project.configPaths) {
      const parsed = project.configFiles?.get(config);
      if (parsed !== undefined) configs.set(config, parsed);
    }
  for (const { contentMappers: mappers } of configs.values()) {
    for (const mapper of Array.isArray(mappers) ? mappers : [])
      if (isRecord(mapper) && Array.isArray(mapper.extensions))
        for (const suffix of mapper.extensions)
          if (typeof suffix === "string" && suffix.length !== 0)
            suffixes.add(suffix.toLowerCase());
  }
  return [...suffixes].sort();
}

function resolveCompilerOutputs(
  project: ITtscParsedProjectConfig,
  emit: EffectiveCompilerEmit,
): { directories: string[]; files: string[] } {
  const directories = new Set<string>();
  const files = new Set<string>();
  if (
    emit.outDir !== undefined &&
    (emit.javascript || (emit.declaration && emit.declarationDir === undefined))
  ) {
    directories.add(emit.outDir);
  }
  if (emit.declaration && emit.declarationDir !== undefined) {
    directories.add(emit.declarationDir);
  }
  if (emit.incremental) {
    files.add(defaultTsBuildInfoFile(project, emit));
  }
  return {
    directories: [...directories],
    files: [...files],
  };
}

/** Only a destination with multiple producers needs counts by spelling. */
type CompilerOutputFiles = {
  files: Map<string, string>;
  shared: Map<string, Map<string, number>>;
};

/**
 * A fixed product and each distinct source in each project contribute once.
 * Different stems can map to the same destination (#3187). Keep an actual
 * surviving spelling for physical lookups after either producer leaves.
 */
function updateCompilerOutput(
  products: CompilerOutputFiles,
  file: string,
  identities: ProjectInputPathIdentityContext,
  step: 1 | -1,
): void {
  const location = path.resolve(file);
  const key = WatchPaths.pathKey(location, identities);
  if (step === 1) {
    const held = products.files.get(key);
    if (held !== undefined) {
      let names = products.shared.get(key);
      if (names === undefined) {
        names = new Map([[held, 1]]);
        products.shared.set(key, names);
      }
      names.set(location, (names.get(location) ?? 0) + 1);
    }
    products.files.set(key, location);
    return;
  }
  const names = products.shared.get(key);
  if (names === undefined) {
    products.files.delete(key);
    return;
  }
  const count = names.get(location)!;
  if (count === 1) names.delete(location);
  else names.set(location, count - 1);
  if (count === 1 && products.files.get(key) === location)
    products.files.set(key, names.keys().next().value!);
  if (names.size === 1 && names.values().next().value === 1)
    products.shared.delete(key);
}

/** Visit each product once per source, skipping unchanged members. */
function visitCompilerOutputs(
  project: ITtscParsedProjectConfig,
  emit: EffectiveCompilerEmit,
  inputs: Iterable<string>,
  identities: ProjectInputPathIdentityContext,
  visit: (file: string) => void,
  unchanged?: Pick<ReadonlySet<string>, "has">,
): void {
  // TypeScript-Go 7 requires an explicit rootDir when output layout would
  // otherwise need inference. While reporting TS5011 it still emits relative
  // to the config directory, so the watch model must use that same recovery
  // layout rather than the legacy common-source-directory rule.
  const sourceRoot = emit.rootDir ?? project.root;
  for (const input of inputs) {
    if (unchanged?.has(input)) continue;
    const extension = path.extname(input).toLowerCase();
    if (isDeclarationFile(input)) continue;
    const stem = input.slice(0, -extension.length);
    const mappedStem = (
      directory: string | undefined,
      adjacentWhenOutside: boolean,
    ): string | undefined => {
      if (directory === undefined) return stem;
      if (!WatchPaths.isPathWithin(sourceRoot, input, identities)) {
        return adjacentWhenOutside ? stem : undefined;
      }
      return path.resolve(directory, path.relative(sourceRoot, stem));
    };
    if (extension === ".json") {
      // The compiler copies every JSON member to `outDir`, whichever option
      // admitted it, but never onto itself, in whatever case `outDir` names it.
      if (emit.javascript && emit.outDir !== undefined) {
        const jsonStem = mappedStem(emit.outDir, false);
        if (
          jsonStem !== undefined &&
          WatchPaths.pathKey(`${jsonStem}.json`, identities) !==
            WatchPaths.pathKey(input, identities)
        )
          visit(`${jsonStem}.json`);
      }
      continue;
    }
    if (!ProjectInputWatchRules.isCompilerEmittableSourceExtension(extension))
      continue;
    if (
      emit.javascript &&
      (emit.outDir !== undefined ||
        !isJavaScriptSourceExtension(extension) ||
        (extension === ".jsx" && emit.jsx !== "preserve"))
    ) {
      const javascriptExtension =
        extension === ".mts" || extension === ".mjs"
          ? ".mjs"
          : extension === ".cts" || extension === ".cjs"
            ? ".cjs"
            : (extension === ".tsx" || extension === ".jsx") &&
                emit.jsx === "preserve"
              ? ".jsx"
              : ".js";
      const javascriptStem = mappedStem(emit.outDir, true);
      if (javascriptStem !== undefined) {
        const javascript = javascriptStem + javascriptExtension;
        visit(javascript);
        if (emit.sourceMap) visit(`${javascript}.map`);
      }
    }
    if (emit.declaration) {
      const declarationExtension =
        extension === ".mts" || extension === ".mjs"
          ? ".d.mts"
          : extension === ".cts" || extension === ".cjs"
            ? ".d.cts"
            : ".d.ts";
      const declarationStem = mappedStem(
        emit.declarationDir ?? emit.outDir,
        true,
      );
      if (declarationStem !== undefined) {
        const declaration = declarationStem + declarationExtension;
        visit(declaration);
        if (emit.declarationMap) visit(`${declaration}.map`);
      }
    }
  }
}

function isJavaScriptSourceExtension(extension: string): boolean {
  return [".cjs", ".js", ".jsx", ".mjs"].includes(extension);
}

type EffectiveCompilerEmit = {
  declaration: boolean;
  declarationDir?: string;
  declarationMap: boolean;
  incremental: boolean;
  javascript: boolean;
  jsx?: unknown;
  outDir?: string;
  rootDir?: string;
  sourceMap: boolean;
  tsBuildInfoFile?: string;
};

function effectiveCompilerEmit(
  project: ITtscParsedProjectConfig,
  options: WatchTopologyOptions,
  passthrough: ReadonlyMap<string, unknown>,
): EffectiveCompilerEmit {
  const compilerOptions = project.compilerOptions;
  const noEmit =
    passthroughBooleanOption(passthrough, "--noEmit") ??
    (options.emit === false
      ? true
      : options.emit === true
        ? false
        : compilerOptions.noEmit === true);
  const composite =
    passthroughBooleanOption(passthrough, "--composite") ??
    compilerOptions.composite === true;
  const incremental =
    composite ||
    (passthroughBooleanOption(passthrough, "--incremental") ??
      compilerOptions.incremental === true);
  const emitDeclarationOnly =
    passthroughBooleanOption(passthrough, "--emitDeclarationOnly") ??
    (options.emit === true
      ? false
      : compilerOptions.emitDeclarationOnly === true);
  const declaration =
    !noEmit &&
    (composite ||
      (passthroughBooleanOption(passthrough, "--declaration") ??
        compilerOptions.declaration === true));
  const javascript = !noEmit && !emitDeclarationOnly;
  const sourceMap =
    javascript &&
    (passthroughBooleanOption(passthrough, "--sourceMap") ??
      compilerOptions.sourceMap === true) &&
    !(
      passthroughBooleanOption(passthrough, "--inlineSourceMap") ??
      compilerOptions.inlineSourceMap === true
    );
  const declarationMap =
    declaration &&
    (passthroughBooleanOption(passthrough, "--declarationMap") ??
      compilerOptions.declarationMap === true);
  const cliOutDir = passthroughPathOption(passthrough, "--outDir");
  const cliDeclarationDir = passthroughPathOption(
    passthrough,
    "--declarationDir",
  );
  const cliRootDir = passthroughPathOption(passthrough, "--rootDir");
  const cliTsBuildInfoFile = passthroughPathOption(
    passthrough,
    "--tsBuildInfoFile",
  );
  // Presence carries explicit null/empty enum resets. A configured JSX string
  // follows JSON's lowercase-only contract, never the CLI whitespace trim.
  const rawJsx = passthrough.has("jsx")
    ? passthrough.get("jsx")
    : typeof compilerOptions.jsx === "string"
      ? normalizeCompilerEnumValue(compilerOptions.jsx, "json")
      : undefined;
  const jsx = typeof rawJsx === "string" ? rawJsx : undefined;
  const compilerCwd = options.compilerArgsCwd ?? project.root;
  return {
    declaration,
    declarationDir:
      cliDeclarationDir === null
        ? undefined
        : cliDeclarationDir !== undefined
          ? path.resolve(compilerCwd, cliDeclarationDir)
          : typeof compilerOptions.declarationDir === "string"
            ? path.resolve(compilerOptions.declarationDir)
            : undefined,
    declarationMap,
    incremental,
    javascript,
    outDir:
      cliOutDir === null
        ? undefined
        : cliOutDir !== undefined
          ? path.resolve(compilerCwd, cliOutDir)
          : options.outDir !== undefined
            ? path.resolve(options.cwd, options.outDir)
            : typeof compilerOptions.outDir === "string"
              ? path.resolve(compilerOptions.outDir)
              : undefined,
    rootDir:
      cliRootDir === null
        ? undefined
        : cliRootDir !== undefined
          ? path.resolve(compilerCwd, cliRootDir)
          : typeof compilerOptions.rootDir === "string"
            ? path.resolve(compilerOptions.rootDir)
            : undefined,
    sourceMap,
    tsBuildInfoFile:
      cliTsBuildInfoFile === null
        ? undefined
        : cliTsBuildInfoFile !== undefined
          ? path.resolve(compilerCwd, cliTsBuildInfoFile)
          : typeof compilerOptions.tsBuildInfoFile === "string"
            ? path.resolve(compilerOptions.tsBuildInfoFile)
            : undefined,
    jsx,
  };
}

function defaultTsBuildInfoFile(
  project: ITtscParsedProjectConfig,
  emit: EffectiveCompilerEmit,
): string {
  if (emit.tsBuildInfoFile !== undefined) return emit.tsBuildInfoFile;
  const configWithoutExtension = replaceOutputExtension(project.path, "");
  if (emit.outDir === undefined) return `${configWithoutExtension}.tsbuildinfo`;
  const relative =
    emit.rootDir === undefined
      ? path.basename(configWithoutExtension)
      : path.relative(emit.rootDir, configWithoutExtension);
  return path.resolve(emit.outDir, `${relative}.tsbuildinfo`);
}

function replaceOutputExtension(location: string, extension: string): string {
  const current = path.extname(location);
  return current === ""
    ? `${location}${extension}`
    : `${location.slice(0, -current.length)}${extension}`;
}

function passthroughBooleanOption(
  values: ReadonlyMap<string, unknown>,
  name: string,
): boolean | undefined {
  const value = values.get(name.slice(2));
  return typeof value === "boolean"
    ? value
    : value === null
      ? false
      : undefined;
}

function passthroughPathOption(
  values: ReadonlyMap<string, unknown>,
  name: string,
): string | null | undefined {
  const value = values.get(name.slice(2));
  return typeof value === "string" || value === null ? value : undefined;
}

/** Preserve a POSIX physical pathname that cannot round-trip through UTF-8. */
function pluginWatchBytePath(input: string): Buffer | undefined {
  if (process.platform === "win32") return undefined;
  try {
    const physical = fs.realpathSync.native(input, { encoding: "buffer" });
    if (!Buffer.from(physical.toString()).equals(physical)) return physical;
  } catch {
    // The target disappeared between the link walk and canonical lookup.
  }
  return undefined;
}

function addPaths(
  target: Map<string, string>,
  paths: Iterable<string>,
  identities: ProjectInputPathIdentityContext,
  keys?: Map<string, string>,
): void {
  for (const location of paths) {
    const resolved = path.resolve(location);
    const key = WatchPaths.pathKey(resolved, identities);
    target.set(key, resolved);
    keys?.set(resolved, key);
  }
}

function uniqueExistingPaths(
  paths: readonly string[],
  identities: ProjectInputPathIdentityContext,
): string[] {
  const unique = new Map<string, string>();
  for (const location of paths) {
    if (location.length === 0) continue;
    const resolved = path.resolve(location);
    unique.set(WatchPaths.pathKey(resolved, identities), resolved);
  }
  return [...unique.values()];
}

function normalizeProjectInputSnapshot(
  snapshot: ITtscProjectInputSnapshot,
  identities: ProjectInputPathIdentityContext,
): ITtscProjectInputSnapshot {
  const files = new Map<string, string>();
  const globs = new Map<string, string>();
  const reloadDirectories = new Map<string, string>();
  const reloadFiles = new Map<string, string>();
  const entries = new ReloadDirectoryEntries();
  for (const file of snapshot.files) {
    const identity = identities.resolve(file);
    files.set(identity.key, identity.path);
  }
  for (const glob of snapshot.globs) {
    const identity = identities.resolve(glob);
    globs.set(identity.key, identity.path.split(path.sep).join("/"));
  }
  for (const file of snapshot.reloadFiles ?? []) {
    const identity = identities.resolve(file);
    reloadFiles.set(identity.key, identity.path);
  }
  for (const directory of snapshot.reloadDirectories ?? []) {
    const identity = identities.resolve(directory);
    reloadDirectories.set(identity.key, identity.path);
    entries.add(identity.key, snapshot.reloadDirectoryEntries?.[directory]);
  }
  return {
    files: [...files.values()].sort(),
    globs: [...globs.values()].sort(),
    reloadDirectories: [...reloadDirectories.values()].sort(),
    ...entries.publish((key) => reloadDirectories.get(key)!),
    reloadFiles: [...reloadFiles.values()].sort(),
    root: identities.resolve(snapshot.root).path,
  };
}

function projectInputPathsEqual(
  left: ITtscProjectInputSnapshot,
  right: ITtscProjectInputSnapshot,
): boolean {
  return (
    arraysEqual(left.files, right.files) &&
    arraysEqual(left.globs, right.globs) &&
    arraysEqual(left.reloadDirectories ?? [], right.reloadDirectories ?? []) &&
    arraysEqual(left.reloadFiles ?? [], right.reloadFiles ?? [])
  );
}

function projectInputDeclarationKey(
  kind: "file" | "glob" | "reload" | "reload-directory",
  declaration: string,
): string {
  return `${kind}\0${resolveProjectInputPath(declaration)}`;
}

function isSymbolicLink(location: string): boolean {
  try {
    return fs.lstatSync(location).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Whether `location` is an existing regular non-symlink file on disk. */
function isExistingRegularFile(location: string): boolean {
  try {
    return fs.lstatSync(location, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}

/**
 * Match locations against one project-input snapshot within one identity
 * transaction. Exact-file keys, non-recursive reload directories and compiled
 * glob patterns are indexed once on the first query, so a membership change of
 * C compiler files against N declared files costs O(C + N) lookups instead of
 * O(C × N). For non-symlink regular files, parent-directory resolution rejects
 * files outside every declared directory or glob root without calling
 * `realpathSync` per file (#2113).
 */
function createProjectInputMatcher(
  snapshot: ITtscProjectInputSnapshot,
  identities: ProjectInputPathIdentityContext,
): (location: string) => boolean {
  let prepared:
    | {
        readonly empty: boolean;
        readonly fileParentKeys: ReadonlySet<string>;
        readonly files: ReadonlySet<string>;
        readonly globs: readonly CompiledProjectInputGlob[];
        readonly reloadDirectoryKeys: ReadonlySet<string>;
      }
    | undefined;
  const parentDirectoryMayMatch = new Map<string, boolean>();
  return (location) => {
    if (prepared === undefined) {
      const exactFiles = [...snapshot.files, ...(snapshot.reloadFiles ?? [])];
      const reloadDirs = snapshot.reloadDirectories ?? [];
      const globs = snapshot.globs.map((glob) =>
        compileProjectInputGlob(glob, identities),
      );
      if (
        exactFiles.length === 0 &&
        reloadDirs.length === 0 &&
        globs.length === 0
      ) {
        prepared = {
          empty: true,
          fileParentKeys: new Set(),
          files: new Set(),
          globs: [],
          reloadDirectoryKeys: new Set(),
        };
      } else {
        const files = new Set<string>();
        const fileParentKeys = new Set<string>();
        for (const file of exactFiles) {
          const resolved = identities.resolve(file);
          files.add(resolved.key);
          fileParentKeys.add(
            identities.resolve(path.dirname(resolved.path)).key,
          );
        }
        const reloadDirectoryKeys = new Set(
          reloadDirs.map((directory) => identities.resolve(directory).key),
        );
        prepared = {
          empty: false,
          fileParentKeys,
          files,
          globs,
          reloadDirectoryKeys,
        };
      }
    }
    if (prepared.empty) return false;
    const resolvedLocation = path.resolve(location);
    const parentDir = path.dirname(resolvedLocation);
    if (
      parentDir !== resolvedLocation &&
      isExistingRegularFile(resolvedLocation)
    ) {
      let mayMatch = parentDirectoryMayMatch.get(parentDir);
      if (mayMatch === undefined) {
        const parentKey = identities.resolve(parentDir).key;
        mayMatch =
          prepared.fileParentKeys.has(parentKey) ||
          prepared.reloadDirectoryKeys.has(parentKey) ||
          prepared.globs.some((glob) =>
            isProjectInputPathIdentityWithin(glob.rootKey, parentKey),
          );
        parentDirectoryMayMatch.set(parentDir, mayMatch);
      }
      if (!mayMatch) return false;
    }
    const candidate = identities.resolve(resolvedLocation);
    if (prepared.files.has(candidate.key)) return true;
    if (prepared.reloadDirectoryKeys.size !== 0) {
      if (
        prepared.reloadDirectoryKeys.has(candidate.key) ||
        prepared.reloadDirectoryKeys.has(identities.resolve(parentDir).key) ||
        prepared.reloadDirectoryKeys.has(
          identities.resolve(path.dirname(candidate.path)).key,
        )
      )
        return true;
    }
    return prepared.globs.some((glob) =>
      matchesCompiledProjectInputGlob(glob, candidate),
    );
  };
}

/**
 * Attribute a complete population scan to the changes it actually observed.
 *
 * Observer attention can arrive late for bytes already admitted while another
 * member has changed. Such a name must not consume that member's delta under
 * the wrong path or select execution reload for unchanged selection bytes. A
 * directory event remains a valid cause when it contains every changed member.
 * Ancestor resolution-directory digests accompany those members rather than
 * replace their identity; unrelated directory deltas remain separate. When only
 * those digests changed, an untracked native name can still explain an
 * immediate-entry change whose member was not selected, but not another
 * directory's independent delta.
 */
function reconcileProjectInputChange(input: {
  changed?: string;
  changedInputs: readonly string[];
  globs: readonly string[];
  selectionChanged: boolean;
  identities: ProjectInputPathIdentityContext;
  next: ReadonlyMap<string, string>;
  previous: ReadonlyMap<string, string>;
  reloadDirectories: readonly string[];
  reloadDirectoryEntries?: Readonly<Record<string, readonly string[]>>;
}): string | undefined {
  const directories = new Set(
    input.reloadDirectories.map(
      (location) => input.identities.resolve(location).key,
    ),
  );
  const members = input.changedInputs.filter(
    (location) => !directories.has(input.identities.resolve(location).key),
  );
  const memberAncestors = new Set<string>();
  for (const member of members) {
    let ancestor = path.dirname(input.identities.resolve(member).path);
    while (true) {
      const identity = input.identities.resolve(ancestor);
      if (memberAncestors.has(identity.key)) break;
      memberAncestors.add(identity.key);
      const parent = path.dirname(identity.path);
      if (parent === identity.path) break;
      ancestor = parent;
    }
  }
  const observed = input.changedInputs.filter((location) => {
    const key = input.identities.resolve(location).key;
    return (
      input.selectionChanged ||
      !directories.has(key) ||
      !memberAncestors.has(key)
    );
  });
  const changed = input.changed;
  if (changed !== undefined) {
    const key = input.identities.resolve(changed).key;
    if (
      observed.every((location) =>
        input.identities.isWithin(changed, location),
      ) ||
      (members.length === 0 &&
        !input.previous.has(key) &&
        !input.next.has(key) &&
        // A late glob-root event cannot name a different entry's change.
        (!input.selectionChanged ||
          !input.globs.some(
            (glob) =>
              input.identities.resolve(literalGlobRoot(glob)).key === key,
          )) &&
        observed.every(
          (location) =>
            input.identities.resolve(location).key ===
            input.identities.resolve(path.dirname(changed)).key,
        ) &&
        // An entry that does not count there explains nothing (#2146).
        input.reloadDirectories.some(
          (directory) =>
            input.identities.resolve(directory).key ===
              input.identities.resolve(path.dirname(changed)).key &&
            reloadDirectoryEntryCounts(
              foldReloadDirectoryEntries(
                input.reloadDirectoryEntries?.[directory],
              ),
              changed,
            ),
        ))
    ) {
      return changed;
    }
  }
  return observed.length === 1 ? observed[0] : undefined;
}

/**
 * Each snapshot has one fingerprint per match. A new spelling of the same
 * identity changes membership alone. Keep removals and edits in previous order,
 * followed by additions in current order.
 */
function projectInputDelta(input: {
  next: ReadonlyMap<string, string>;
  nextFingerprints: ReadonlyMap<string, ProjectInputFingerprint>;
  previous: ReadonlyMap<string, string>;
  previousFingerprints: ReadonlyMap<string, ProjectInputFingerprint>;
}): {
  changedInputs: string[];
  membershipChanged: boolean;
  selectionChanged: boolean;
} {
  const { next, nextFingerprints, previous, previousFingerprints } = input;
  const changedInputs: string[] = [];
  let retained = 0;
  let membershipChanged = previous.size !== next.size;
  let selectionChanged = false;
  for (const [key, before] of previous) {
    const after = next.get(key);
    if (before !== after) membershipChanged = true;
    if (after === undefined) {
      changedInputs.push(before);
      if (typeof previousFingerprints.get(key) === "object")
        selectionChanged = true;
      continue;
    }
    retained++;
    const left = previousFingerprints.get(key);
    const right = nextFingerprints.get(key);
    if (left === right) continue;
    if (typeof left === "object" || typeof right === "object") {
      if (
        typeof left !== "object" ||
        typeof right !== "object" ||
        left.selection !== right.selection
      )
        selectionChanged = true;
      else if (left.data === right.data) continue;
    }
    changedInputs.push(after);
  }
  if (retained < next.size)
    for (const [key, location] of next)
      if (!previous.has(key)) {
        changedInputs.push(location);
        if (typeof nextFingerprints.get(key) === "object")
          selectionChanged = true;
      }
  return { changedInputs, membershipChanged, selectionChanged };
}

function compilerMembershipChange(
  previous: ReadonlyMap<string, string>,
  next: ReadonlyMap<string, string>,
): string[] {
  const changed = new Map<string, string>();
  for (const [key, location] of previous) {
    if (next.has(key) === false) changed.set(key, location);
  }
  for (const [key, location] of next) {
    if (previous.has(key) === false) changed.set(key, location);
  }
  return [...changed.values()].sort();
}

function projectInputCompilerMembershipChange(
  snapshot: ITtscProjectInputSnapshot,
  changed: readonly string[],
  identities: ProjectInputPathIdentityContext,
): string[] {
  if (
    changed.length === 0 ||
    (snapshot.files.length === 0 &&
      snapshot.globs.length === 0 &&
      (snapshot.reloadFiles?.length ?? 0) === 0 &&
      (snapshot.reloadDirectories?.length ?? 0) === 0)
  ) {
    return [];
  }
  const matches = createProjectInputMatcher(snapshot, identities);
  return changed.filter(
    (location) =>
      ProjectInputWatchRules.projectInputPathMayAffectProgram(location) &&
      matches(location),
  );
}

/**
 * Name a compiler-membership transition as the recursive project watcher does.
 *
 * Creating the first member below a missing glob root makes Windows report the
 * root directory before it reports the member. Reload-directory fingerprints
 * must see that same causal path: the new root then explains its ancestor's
 * immediate-entry delta instead of turning ordinary project data into a cold
 * selection reload. The deepest matching glob owns the most specific delivery.
 */
function projectInputCompilerMembershipProjectChanges(
  locations: readonly string[],
  globs: readonly string[],
  identities: ProjectInputPathIdentityContext,
): string[] {
  const roots = globs.map((glob) => identities.resolve(literalGlobRoot(glob)));
  const changes = new Map<string, string>();
  for (const location of locations) {
    const candidate = identities.resolve(location);
    let root: (typeof roots)[number] | undefined;
    for (const entry of roots) {
      if (
        identities.isWithin(entry.path, candidate.path) &&
        (root === undefined || entry.path.length > root.path.length)
      ) {
        root = entry;
      }
    }
    const change = root ?? candidate;
    changes.set(change.key, change.path);
  }
  return [...changes.values()].sort();
}

type ProjectDirectoryEntries = {
  names: ReadonlySet<string> | undefined;
  isData?: (location: string, name: string) => boolean;
};

type ProjectInputFingerprint = string | { data: string; selection: string };

/**
 * Fingerprint every matched project input: a directory by its entries, a file
 * by its bytes.
 *
 * A file keeps its previous digest while its metadata and physical owner hold,
 * unless it is the `named` path, whose bytes are always read: a notification
 * that names a file is the one whose same-size rewrite within a timestamp tick
 * metadata cannot show.
 *
 * `entriesOf` names the entries that count in a directory. Only those are then
 * looked at, so neither a log file beside a config nor the size of a
 * `node_modules` directory reaches the digest (#2146).
 */
function fingerprintProjectInputMatches(
  matches: ReadonlyMap<string, string>,
  readDirectory: typeof fs.readdirSync,
  files: Pick<WatchTopologySnapshots, "read" | "stat">,
  previous: {
    named: string | undefined;
    snapshots: ReadonlyMap<string, WatchFileSnapshot.Stamp>;
  },
  entriesOf: (key: string) => ProjectDirectoryEntries,
): {
  fingerprints: Map<string, ProjectInputFingerprint>;
  snapshots: Map<string, WatchFileSnapshot.Stamp>;
} {
  const fingerprints = new Map<string, ProjectInputFingerprint>();
  const snapshots = new Map<string, WatchFileSnapshot.Stamp>();
  for (const [key, location] of matches) {
    const before = previous.snapshots.get(key);
    if (before !== undefined && key !== previous.named) {
      const stats = files.stat(location);
      if (stats?.isDirectory()) {
        fingerprints.set(
          key,
          fingerprintProjectInputDirectory(
            location,
            readDirectory,
            entriesOf(key),
          ),
        );
        continue;
      }
      if (WatchFileSnapshot.holds(before, stats)) {
        fingerprints.set(key, before.fingerprint);
        snapshots.set(key, before);
        continue;
      }
    }
    const read = files.read(location);
    if (read.stats?.isDirectory()) {
      fingerprints.set(
        key,
        fingerprintProjectInputDirectory(
          location,
          readDirectory,
          entriesOf(key),
        ),
      );
      continue;
    }
    const snapshot = WatchFileSnapshot.stamp(read.stats, read.fingerprint);
    fingerprints.set(key, snapshot.fingerprint);
    snapshots.set(key, snapshot);
  }
  return { fingerprints, snapshots };
}

/**
 * A reload file's physical owner and bytes, or its absence. A directory has no
 * comparable state: a reload naming one stands for any change of its entries.
 */
function configAnnouncementState(
  location: string,
  stamp: WatchFileSnapshot.Stamp | undefined,
): string | undefined {
  // Use the observation that triggered the reload. Only a named entry of a
  // reload directory can lack its own project file snapshot.
  if (stamp !== undefined) {
    if (stamp.owner === "") return "";
    if (stamp.fingerprint === "") return undefined;
    return `${stamp.owner}:${stamp.fingerprint}`;
  }
  const { stats, fingerprint } = WatchFileSnapshot.read(location);
  if (stats === undefined) return "";
  if (!stats.isFile()) return undefined;
  return `${stats.dev}:${stats.ino}:${fingerprint}`;
}

function fingerprintProjectInputFile(location: string): string {
  return WatchFileSnapshot.read(location).fingerprint;
}

function fingerprintProjectInputDirectory(
  location: string,
  readDirectory: typeof fs.readdirSync,
  { names, isData }: ProjectDirectoryEntries,
): ProjectInputFingerprint {
  try {
    // A single notification can observe both the new data directory and a
    // new selection entry beside it (#3394). Separate them in the original
    // scan. Files and links can affect resolution even under a glob's name.
    const selection: string[] = [];
    const data: string[] | undefined = isData === undefined ? undefined : [];
    const add = (name: string, entry: fs.Dirent | fs.Stats): void => {
      const record = directoryEntryRecord(location, name, entry);
      if (data !== undefined && entry.isDirectory() && isData?.(location, name))
        data.push(record);
      else selection.push(record);
    };
    if (names === undefined) {
      for (const entry of readDirectory(location, { withFileTypes: true }))
        add(entry.name, entry);
    } else {
      for (const name of names) {
        const entry = fs.lstatSync(path.join(location, name), {
          throwIfNoEntry: false,
        });
        if (entry !== undefined) add(name, entry);
      }
    }
    const digest = (entries: string[]): string =>
      crypto
        .createHash("sha256")
        .update(entries.sort().join("\0"))
        .digest("hex");
    return data === undefined
      ? digest(selection)
      : { data: data.length ? digest(data) : "", selection: digest(selection) };
  } catch {
    return "";
  }
}

/** One directory entry's name, kind and link target. */
function directoryEntryRecord(
  directory: string,
  name: string,
  entry: Pick<fs.Dirent, "isDirectory" | "isFile" | "isSymbolicLink">,
): string {
  const kind = entry.isDirectory()
    ? "directory"
    : entry.isFile()
      ? "file"
      : entry.isSymbolicLink()
        ? "symlink"
        : "other";
  let target = "";
  if (entry.isSymbolicLink()) {
    try {
      target = fs.readlinkSync(path.join(directory, name));
    } catch {
      target = "<unreadable>";
    }
  }
  return name + "\0" + kind + "\0" + target;
}

type CompiledGlobSegment =
  | { readonly kind: "globstar" }
  | { readonly kind: "literal"; readonly value: string }
  | { readonly kind: "pattern"; readonly pattern: string };

interface CompiledProjectInputGlob {
  readonly caseInsensitive?: readonly CompiledGlobSegment[];
  readonly caseSensitive?: readonly CompiledGlobSegment[];
  readonly hasGlobstar: boolean;
  readonly rootKey: string;
  readonly rootPath: string;
  readonly sensitive: boolean | undefined;
}

function compileProjectInputGlob(
  pattern: string,
  identities: ProjectInputPathIdentityContext,
): CompiledProjectInputGlob {
  const root = identities.resolve(literalGlobRoot(pattern));
  const sensitive = identities.caseSensitive(root.path);
  const patternParts = path
    .relative(root.path, identities.resolve(pattern).path)
    .split(path.sep);
  const hasGlobstar = patternParts.includes("**");
  return {
    caseInsensitive:
      sensitive !== true
        ? patternParts.map((segment) =>
            compileProjectInputGlobSegment(segment.toLowerCase()),
          )
        : undefined,
    caseSensitive:
      sensitive !== false
        ? patternParts.map(compileProjectInputGlobSegment)
        : undefined,
    hasGlobstar,
    rootKey: root.key,
    rootPath: root.path,
    sensitive,
  };
}

function matchesCompiledProjectInputGlob(
  compiled: CompiledProjectInputGlob,
  candidate: { readonly key: string; readonly path: string },
): boolean {
  if (!isProjectInputPathIdentityWithin(compiled.rootKey, candidate.key))
    return false;
  const candidateParts = path
    .relative(compiled.rootPath, candidate.path)
    .split(path.sep);
  return matchesCompiledGlobParts(compiled, candidateParts);
}

function matchesCompiledGlobParts(
  compiled: CompiledProjectInputGlob,
  candidateParts: readonly string[],
): boolean {
  // Unknown capability is an observation-routing question, not an identity
  // proof: admit either interpretation so an unproven case policy cannot hide
  // a possible declared input. The resolver retains distinct physical keys.
  if (
    compiled.caseSensitive !== undefined &&
    matchCompiledProjectInputGlobParts(
      compiled.caseSensitive,
      candidateParts,
      compiled.hasGlobstar,
    )
  )
    return true;
  if (
    compiled.caseInsensitive !== undefined &&
    matchCompiledProjectInputGlobParts(
      compiled.caseInsensitive,
      candidateParts.map((segment) => segment.toLowerCase()),
      compiled.hasGlobstar,
    )
  )
    return true;
  return false;
}

function prefixSegmentsMatch(
  prefix: readonly string[],
  prefixLower: readonly string[] | undefined,
  rootSensitive: boolean | undefined,
  parts: readonly string[],
  length: number,
): boolean {
  if (length === 0) return true;
  if (rootSensitive !== false) {
    let exact = true;
    for (let index = 0; index < length; index++) {
      if (prefix[index] !== parts[index]) {
        exact = false;
        break;
      }
    }
    if (exact) return true;
  }
  if (prefixLower !== undefined) {
    for (let index = 0; index < length; index++) {
      if (prefixLower[index] !== parts[index]!.toLowerCase()) return false;
    }
    return true;
  }
  return false;
}

function globMayMatchBelow(
  compiled: CompiledProjectInputGlob,
  prefix: readonly string[],
  prefixLower: readonly string[] | undefined,
  rootSensitive: boolean | undefined,
  dirParts: readonly string[],
): boolean {
  if (dirParts.length <= prefix.length) {
    return prefixSegmentsMatch(
      prefix,
      prefixLower,
      rootSensitive,
      dirParts,
      dirParts.length,
    );
  }
  if (
    !prefixSegmentsMatch(
      prefix,
      prefixLower,
      rootSensitive,
      dirParts,
      prefix.length,
    )
  )
    return false;
  const subParts =
    prefix.length === 0 ? dirParts : dirParts.slice(prefix.length);
  if (
    compiled.caseSensitive !== undefined &&
    compiledGlobMayMatchBelow(compiled.caseSensitive, subParts)
  )
    return true;
  if (
    compiled.caseInsensitive !== undefined &&
    compiledGlobMayMatchBelow(
      compiled.caseInsensitive,
      subParts.map((segment) => segment.toLowerCase()),
    )
  )
    return true;
  return false;
}

function globMatchesRelative(
  compiled: CompiledProjectInputGlob,
  prefix: readonly string[],
  prefixLower: readonly string[] | undefined,
  rootSensitive: boolean | undefined,
  fileParts: readonly string[],
): boolean {
  if (fileParts.length <= prefix.length) return false;
  if (
    !prefixSegmentsMatch(
      prefix,
      prefixLower,
      rootSensitive,
      fileParts,
      prefix.length,
    )
  )
    return false;
  const subParts =
    prefix.length === 0 ? fileParts : fileParts.slice(prefix.length);
  return matchesCompiledGlobParts(compiled, subParts);
}

function compiledGlobMayMatchBelow(
  pattern: readonly CompiledGlobSegment[],
  dirParts: readonly string[],
): boolean {
  const visit = (patternIndex: number, dirIndex: number): boolean => {
    if (dirIndex === dirParts.length) return patternIndex < pattern.length;
    if (patternIndex === pattern.length) return false;
    const segment = pattern[patternIndex]!;
    if (segment.kind === "globstar") return true;
    return (
      matchCompiledGlobSegment(segment, dirParts[dirIndex]!) &&
      visit(patternIndex + 1, dirIndex + 1)
    );
  };
  return visit(0, 0);
}

function matchCompiledProjectInputGlobParts(
  pattern: readonly CompiledGlobSegment[],
  candidate: readonly string[],
  hasGlobstar: boolean,
): boolean {
  if (!hasGlobstar) {
    if (pattern.length !== candidate.length) return false;
    for (let index = 0; index < pattern.length; index++) {
      if (!matchCompiledGlobSegment(pattern[index]!, candidate[index]!))
        return false;
    }
    return true;
  }
  const stride = candidate.length + 1;
  const memo = new Map<number, boolean>();
  const visit = (patternIndex: number, candidateIndex: number): boolean => {
    const key = patternIndex * stride + candidateIndex;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    let matched: boolean;
    if (patternIndex === pattern.length) {
      matched = candidateIndex === candidate.length;
    } else if (pattern[patternIndex]!.kind === "globstar") {
      matched =
        visit(patternIndex + 1, candidateIndex) ||
        (candidateIndex !== candidate.length &&
          visit(patternIndex, candidateIndex + 1));
    } else {
      matched =
        candidateIndex !== candidate.length &&
        matchCompiledGlobSegment(
          pattern[patternIndex]!,
          candidate[candidateIndex]!,
        ) &&
        visit(patternIndex + 1, candidateIndex + 1);
    }
    memo.set(key, matched);
    return matched;
  };
  return visit(0, 0);
}

function compileProjectInputGlobSegment(pattern: string): CompiledGlobSegment {
  if (pattern === "**") return { kind: "globstar" };
  if (!pattern.includes("*") && !pattern.includes("?")) {
    return { kind: "literal", value: pattern };
  }
  return { kind: "pattern", pattern };
}

function matchCompiledGlobSegment(
  segment: CompiledGlobSegment,
  candidate: string,
): boolean {
  if (segment.kind === "literal") return segment.value === candidate;
  if (segment.kind === "pattern")
    return matchesGlobSegment(segment.pattern, candidate);
  return true;
}

function arraysEqual(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length && left.every((value, i) => value === right[i])
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

type PluginInputState = {
  signature: string;
  /** Files whose names would be pruned if they became directories. */
  prunableFiles?: ReadonlySet<string>;
  unreadable?: boolean;
};

/**
 * What a plugin build keys a plugin input on: the digest of the files its build
 * reads from a source directory (`pluginSourceDigest`), or a file's bytes. An
 * input that cannot be read has a state of its own, so the change that made it
 * unreadable is reported and the build names the failure. A directory's digest
 * comes from the load's record store while the selected files' metadata holds
 * there (#1728), and from the files otherwise.
 */
function pluginInputState(
  input: string,
  identities: PluginContentIdentities.Store | undefined,
  lexical: ProjectInputPathIdentityContext,
): PluginInputState {
  try {
    if (!WatchPaths.isDirectory(input))
      return { signature: `file:${fingerprintProjectInputFile(input)}` };
    const physical = nativeRealpath(input);
    const bytes = physical.includes("\uFFFD")
      ? pluginWatchBytePath(input)
      : undefined;
    const root = bytes === undefined ? physical : input;
    let prunableFiles: Set<string> | undefined;
    const digest = PluginContentIdentities.sourceDirectory(
      identities,
      root,
      undefined,
      (file) => {
        if (!prunesPluginSourceDirectory(path.basename(file).toLowerCase()))
          return;
        const entry = path.resolve(input, path.relative(root, file));
        (prunableFiles ??= new Set()).add(WatchPaths.pathKey(entry, lexical));
      },
    );
    return {
      signature: JSON.stringify([
        "directory",
        bytes === undefined ? physical : ["byte", bytes.toString("hex")],
        digest,
      ]),
      prunableFiles,
    };
  } catch (error) {
    return {
      signature: `unreadable:${error instanceof Error ? error.message : String(error)}`,
      unreadable: true,
    };
  }
}

/**
 * Resolve the spelling a filesystem watcher must be registered under.
 *
 * A watch declaration keeps its lexical spelling, because classification,
 * containment, and notification are all expressed in the caller's own paths.
 * The backend needs the canonical spelling instead. libuv stores the directory
 * string it was handed, expands each delivered event that still exists on disk
 * to its long path, and then requires the stored string to be that expansion's
 * prefix. A short (8.3) component makes the two disagree, and the resulting
 * assertion aborts the whole process (libuv issue 5010; upstream now returns an
 * error instead, but the bundled libuv every supported Node ships still
 * asserts). `os.tmpdir()` routinely yields such a path, so ordinary projects
 * reach it, not only tests. macOS matches events against the watched path
 * resolved through symlinks, so `/var` and `/private/var` must not be mixed
 * either. Resolving here keeps every backend comparing two canonical spellings
 * while callers keep resolving events against what they declared.
 *
 * A location that does not resolve keeps its declared spelling. A vanished
 * target makes `fs.watch` throw anyway, which `syncWatchers` routes to the
 * error path; one below an unreadable ancestor is better watched under its
 * declared spelling than not watched at all.
 */
function watcherRegistrationPath(location: string): string {
  return realPath(location);
}
