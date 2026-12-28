import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { keepDrive } from "../../../internal/pathIdentity/keepDrive";
import { DiscoveryManifestProjection } from "../../../plugin/internal/load/DiscoveryManifestProjection";
import { HostInputObservationPhase } from "../../../plugin/internal/load/HostInputObservationPhase";
import { hashHostInputPaths } from "../../../plugin/internal/load/hashHostInputPaths";
import { pluginInputAliasEntries } from "../../../plugin/internal/load/pluginInputAliasEntries";
import { realpathHostInputPaths } from "../../../plugin/internal/load/realpathHostInputPaths";
import { GoSourceInputs } from "../../../plugin/internal/source/GoSourceInputs";
import { PluginBuildEnvironmentWitness } from "../../../plugin/internal/source/PluginBuildEnvironmentWitness";
import { collectPluginSourceFiles } from "../../../plugin/internal/source/collectPluginSourceFiles";
import { pluginSourceStateHolds } from "../../../plugin/internal/source/pluginSourceStateHolds";
import { isMissingPathError } from "../../../system/path/isMissingPathError";
import { RuntimeFilesystem } from "../runtime/RuntimeFilesystem";
import type { ILSPPluginSelectionInputs } from "./ILSPPluginSelectionInputs";
import { LSPProjectInputDigest } from "./LSPProjectInputDigest";

/**
 * The inputs a `ttscserver` session's plugin selection was loaded from, which
 * the native host watches for the life of the session, or `undefined` when one
 * of them no longer holds the state the load proved.
 *
 * A session runs the sidecar binaries and the capabilities one plugin load
 * resolved at startup. The load read the descriptors and the files they
 * resolved (`hostInputs`), and it built each binary from the Go sources of its
 * `pluginSources`; a change to any of them selects other plugins, or builds
 * another binary, which only a new session loads. The host ends the session
 * through its reload path when one changes, and the editor starts the next. The
 * shape each travels in is `ILSPPluginSelectionInputs`.
 *
 * What selects the plugins is among them: the project's config chain, whose
 * `compilerOptions.plugins` names them, and the manifests plugin discovery
 * reads. A change there is a selection change, as `ttsc --watch` treats it,
 * rather than only a Program refresh. Left out is a plugin's `configFile` that
 * no descriptor read, which its plugin declares among its own project inputs.
 * The project manifest that discovery alone read changes the selection only
 * when a member discovery reads changes, as a plugin load holds it
 * (`DiscoveryManifestProjection`): this capture accepts it so, and names it
 * with those members for the native host to hold the same way.
 *
 * A regular file cannot confirm a directory proof. For a file with a recorded
 * content proof, one read supplies both the digest and the proof. Other
 * non-deferred inputs are fingerprinted before the recorded proofs and plugin
 * source states are checked. Only paths with a recorded proof participate.
 * These sequential observations reject detected drift; unavailable markers or
 * changes between reads are not a proof that the complete filesystem stayed
 * fixed throughout capture.
 *
 * @param loaded The plugin load of the session, with the project whose plugin
 *   cache proves its plugin sources from records.
 * @param sourceHolds Whether a plugin source directory still has the state the
 *   load reported, which asks the Go tool.
 * @returns The inputs, or `undefined` when the load no longer describes the
 *   filesystem and the selection has to be loaded again.
 * @evidence contracts/common.md#principled-implementation The manifest groups candidate and source digests by directory and carries POSIX byte paths separately. The known regular file kind rules out a directory proof before any byte comparison. The remaining observations check content, physical targets, source states and workspace witnesses. Discovery manifests use the member projection recorded at load.
 * @evidence contracts/common.md#clear-and-simple-design Candidate filtering, source enumeration and proof comparison remain separate; the private recorder owns basename insertion into prototype-free maps, including names such as __proto__.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Source omission rules come from the binary builder's shared constants; stale proofs return undefined instead of replacing a loaded selection with guessed current evidence.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain selection versus program refresh, deferred config inputs and the startup race; parameter/result documentation and separated tags follow the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Native path operations retain declared spellings, including encoded POSIX physical bytes. Volume roots have no basename and are left out of file-entry maps. Native realpath observations detect retargeting independently of content equality.
 * @evidence contracts/performance.md#efficient-algorithms Workspace observations share a metadata row per path and operation. A single witness comparison checks each distinct fallback's file bytes or sorted listing and the wire carries its original digest. Descriptor filtering and source walks retain candidate arrays, digest maps and temporary read buffers. Source-state proof retains its own native and toolchain costs.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This capture validates a particular completed load against current filesystem state; retained plugin/binary reuse belongs to that load's owner, and cached post-load readings would miss drift.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returned maps transfer to the session builder. Supported readers and source-state helpers own their native acquisition/release boundaries; this mapper stores no cross-call capture or running task, and local output has no independent population or byte ceiling.
 */
export function captureLSPPluginSelectionInputs(
  loaded: {
    /** The state each file had just before the compiler's selection read it. */
    compilerInputs?: PluginBuildEnvironmentWitness.Record;
    deferredHostInputs: readonly string[];
    discoveryManifestProjections?: Readonly<Record<string, string>>;
    hostInputHashes: Readonly<Record<string, string | null>>;
    hostInputRealpaths: Readonly<Record<string, string | null>>;
    hostInputs: readonly string[];
    pluginSources: Readonly<Record<string, string>>;
    workspaceInputs?: ReturnType<
      typeof PluginBuildEnvironmentWitness.watchInputs
    >;
    project?: { root: string };
  },
  sourceHolds: typeof pluginSourceStateHolds = pluginSourceStateHolds,
): ILSPPluginSelectionInputs | undefined {
  const excluded = new Set(
    loaded.deferredHostInputs.map((file) => path.resolve(file)),
  );
  const descriptorInputs = loaded.hostInputs
    .map((file) => path.resolve(file))
    .filter((file) => !excluded.has(file));
  // Native watches need both spellings: directory notifications can be
  // reported at the physical target, and replacing a link changes selection
  // even when the old target still has the same contents.
  const files = new Set(descriptorInputs);
  const aliases: string[] = [];
  const targets = new Set<string>();
  const rawDescriptorFiles: Record<string, string> = {};
  const recordRaw = (file: Buffer): void => {
    rawDescriptorFiles[file.toString("base64")] ??=
      LSPProjectInputDigest.lspProjectInputFileDigest(file);
  };
  for (const file of files) {
    const reported = loaded.hostInputRealpaths[file];
    if (reported === undefined) continue;
    const physical = reported === null ? null : keepDrive(file, reported);
    if (physical === file) continue;
    if (physical !== null) {
      const raw = RuntimeFilesystem.rawRealpath(physical);
      if (raw !== undefined) recordRaw(raw);
      else if (!physical.includes("\0")) targets.add(physical);
    }
    aliases.push(file);
  }
  for (const target of targets) files.add(target);
  for (const entry of pluginInputAliasEntries(aliases, {
    endpoint: "linked",
    rawEntry: recordRaw,
  }))
    files.add(entry);
  const proven = descriptorInputs.filter((file) =>
    Object.prototype.hasOwnProperty.call(loaded.hostInputHashes, file),
  );
  // A proven regular file is digested from the very bytes its proof below
  // compares, so the native host's baseline is the content the load was proven
  // against rather than another read that a change and its revert could
  // separate from the proof.
  const provenBytes = new Map<string, Buffer>();
  for (const file of proven)
    try {
      if (!fs.lstatSync(file).isFile()) continue;
      // The marker bytes themselves can occur in a regular file (#3415).
      const hash = loaded.hostInputHashes[file];
      if (hash === HostInputObservationPhase.DIRECTORY_HASH) return undefined;
      const bytes = RuntimeFilesystem.readObservedRegularFile(file, true);
      if (bytes !== undefined) provenBytes.set(file, bytes);
    } catch {
      // Its proof and digest read it apart, as any other input's do.
    }
  const descriptorFiles: Record<string, Record<string, string>> = {};
  for (const file of files) {
    const bytes = provenBytes.get(file);
    if (bytes === undefined) record(descriptorFiles, file);
    else recordDigest(descriptorFiles, file, sha256("file\0", bytes));
  }
  const sourceFiles: Record<string, Record<string, string>> = {};
  for (const source of Object.keys(loaded.pluginSources)) {
    const resolvedSource = path.resolve(source);
    let isDirectory = false;
    try {
      isDirectory = fs.statSync(resolvedSource).isDirectory();
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
    }
    if (!isDirectory) continue;
    for (const file of collectPluginSourceFiles(resolvedSource, (directory) => {
      sourceFiles[directory] ??= Object.create(null);
    }))
      record(sourceFiles, file);
  }
  const observationPhase = HostInputObservationPhase.create();
  const current = hashHostInputPaths(
    proven.filter((file) => !provenBytes.has(file)),
    observationPhase,
  );
  for (const [file, bytes] of provenBytes) current[file] = sha256("", bytes);
  // A manifest discovery alone read holds while what discovery reads does.
  const projections = loaded.discoveryManifestProjections ?? {};
  const discoveryManifests = descriptorInputs.filter((file) =>
    Object.prototype.hasOwnProperty.call(projections, file),
  );
  const projectionHolds = (file: string): boolean => {
    const bytes = provenBytes.get(file);
    return bytes === undefined
      ? DiscoveryManifestProjection.holds(file, projections[file]!)
      : DiscoveryManifestProjection.of(bytes) === projections[file];
  };
  if (
    proven.some(
      (file) =>
        current[file] !== loaded.hostInputHashes[file] &&
        !(
          Object.prototype.hasOwnProperty.call(projections, file) &&
          projectionHolds(file)
        ),
    )
  )
    return undefined;
  const physicalInputs = descriptorInputs.filter((file) =>
    Object.prototype.hasOwnProperty.call(loaded.hostInputRealpaths, file),
  );
  const currentRealpaths = realpathHostInputPaths(
    physicalInputs,
    observationPhase,
  );
  if (
    physicalInputs.some(
      (file) => currentRealpaths[file] !== loaded.hostInputRealpaths[file],
    )
  )
    return undefined;
  // The load's project names the plugin cache whose records prove the sources
  // and the SDK, so a session start does not read them again (#1725).
  for (const [directory, state] of Object.entries(loaded.pluginSources))
    if (!sourceHolds(directory, state, { projectRoot: loaded.project?.root }))
      return undefined;
  const workspaceFiles = capturePolledFiles(
    Object.values(loaded.workspaceInputs ?? {}).flatMap(
      ({ entries }) => entries,
    ),
  );
  if (workspaceFiles === undefined) return undefined;
  const compilerFiles = capturePolledFiles([...(loaded.compilerInputs ?? [])]);
  if (compilerFiles === undefined) return undefined;
  // Another project that links the same store file moves its change time.
  for (const file of compilerFiles) delete file.changed;
  return {
    omittedNames: GoSourceInputs.OMITTED_SOURCE_FILE_NAMES,
    omittedSuffixes: GoSourceInputs.OMITTED_SOURCE_FILE_SUFFIXES,
    prunedDirectoryNames: GoSourceInputs.PRUNED_SOURCE_DIRECTORY_NAMES,
    descriptorFiles,
    ...(discoveryManifests.length !== 0 && {
      discoveryManifests,
      discoveryManifestMembers: [...DiscoveryManifestProjection.MEMBERS],
    }),
    ...(Object.keys(rawDescriptorFiles).length !== 0 && { rawDescriptorFiles }),
    ...(workspaceFiles.length !== 0 && { workspaceFiles }),
    ...(compilerFiles.length !== 0 && { compilerFiles }),
    sourceFiles,
  };
}

type PolledFile = NonNullable<
  ILSPPluginSelectionInputs["workspaceFiles"]
>[number];

/** Keep each required digest on the same polling row as its stat (#3382). */
function capturePolledFiles(
  entries: readonly (readonly [string, string])[],
): PolledFile[] | undefined {
  const snapshots = new Map<string, PolledFile>();
  for (const [key, recorded] of entries) {
    const entry = PluginBuildEnvironmentWitness.pathOf(key, recorded);
    if (entry === undefined) continue;
    const { file, kind } = entry;
    // Content and metadata witnesses share one native polling entry.
    const coordinate = kind === "stat" ? file : key;
    const prior = snapshots.get(coordinate);
    if (prior !== undefined) {
      if (entry.digest !== undefined) {
        if (prior.mode === undefined) return undefined;
        prior.digest = entry.digest;
      }
      continue;
    }
    const raw = RuntimeFilesystem.rawRealpath(file);
    if (raw === undefined && !path.isAbsolute(file)) continue;
    const native = raw ?? file;
    const snapshot: PolledFile = {
      path: Buffer.from(native).toString("base64"),
      kind,
    };
    if (entry.digest !== undefined) snapshot.digest = entry.digest;
    try {
      const stat =
        kind === "link"
          ? fs.lstatSync(native, { bigint: true })
          : fs.statSync(native, { bigint: true });
      if (kind === "directory" && !stat.isDirectory()) {
        snapshots.set(coordinate, snapshot);
        continue;
      }
      if (kind === "link")
        snapshot.target = fs
          .readlinkSync(native, { encoding: "buffer" })
          .toString("base64");
      if (kind === "directory") {
        const physical = RuntimeFilesystem.realpathWitness(native);
        snapshot.physical = Buffer.from(
          RuntimeFilesystem.rawRealpath(physical) ?? physical,
        ).toString("base64");
      }
      snapshot.mode = Number(stat.mode);
      if (kind !== "directory") {
        snapshot.modified = stat.mtimeNs.toString();
        if (kind !== "link" || process.platform !== "win32")
          snapshot.size = stat.size.toString();
        snapshot.changed = stat.ctimeNs.toString();
      }
      snapshot.device = stat.dev.toString();
      snapshot.inode = stat.ino.toString();
      if (kind === "directory") {
        snapshot.owner = stat.uid.toString();
        snapshot.group = stat.gid.toString();
      }
    } catch {
      if (snapshot.digest !== undefined) return undefined;
      // The original witness uses the same unavailable-state rule.
    }
    snapshots.set(coordinate, snapshot);
  }
  if (!PluginBuildEnvironmentWitness.holds(entries, undefined, new Map()))
    return undefined;
  return [...snapshots.values()];
}

/** Record `file`'s digest under its directory. */
function record(
  directories: Record<string, Record<string, string>>,
  file: string,
): void {
  recordDigest(
    directories,
    file,
    LSPProjectInputDigest.lspProjectInputFileDigest(file),
  );
}

/**
 * The SHA-256 of `bytes` after `frame`: the host-input hash with no frame, the
 * native host's regular-file digest with `file\0`.
 */
function sha256(frame: string, bytes: Buffer): string {
  return crypto.createHash("sha256").update(frame).update(bytes).digest("hex");
}

/** Record `digest` for `file` under its directory. */
function recordDigest(
  directories: Record<string, Record<string, string>>,
  file: string,
  digest: string,
): void {
  const name = path.basename(file);
  if (name === "") return;
  (directories[path.dirname(file)] ??= Object.create(null))[name] = digest;
}
