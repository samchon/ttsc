import type { SpawnSyncReturns } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import util from "node:util";

import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { spawnNative } from "../../../compiler/internal/spawnNative";
import { ConfigJsonText } from "../../../internal/ConfigJsonText";
import { E2ETrace } from "../../../internal/E2ETrace";
import { OwnedSynchronousProcess } from "../../../internal/OwnedSynchronousProcess";
import { GoSourceInputs } from "./GoSourceInputs";
import { SourceBuildCacheLayout } from "./SourceBuildCacheLayout";
import { goCommandFailure } from "./goCommandFailure";
import { spawnGoTool } from "./spawnGoTool";

/**
 * Select and prepare a local publisher package cache for an actual cold Go
 * build.
 *
 * The release package may pin an authenticated manifest digest. Explicit local
 * experiments may instead supply both a manifest path and its separately
 * trusted digest. Every candidate must match the selected stock-Go tuple, and
 * the Go client still decides hits from its complete ActionIDs. Preparation is
 * optional; a launched helper failure remains a terminal Go build failure.
 *
 * @evidence contracts/common.md#principled-implementation The selected release or explicit operator digest authenticates manifest bytes, a stock-Go tuple probe limits coverage to effective CGO=0, and Go's GOCACHEPROG retains final action authority.
 * @evidence contracts/common.md#clear-and-simple-design One cold-build selector owns opt-in, trust, tuple, preparation and program quoting, returning an environment copy only after complete admission.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An absent pack, user cache program, unsupported Go tuple or failed preparation selects ordinary Go before launch; an active helper error is never replayed as an apparent cache miss.
 * @evidence contracts/common.md#meaningful-documentation The comment distinguishes optional preparation from terminal active-helper failure and explains both trust sources.
 * @evidence contracts/portability.md#os-neutral-implementation Native path and platform package resolution choose the host helper; Go's quoted argument grammar is applied without shell expansion on Windows or POSIX.
 * @evidence contracts/performance.md#efficient-algorithms Only cold builds read at most 16 MiB of manifest bytes, hash the bounded value, probe the Go tool once, and request at most eight bounded packs; exact executable hits never call this selector.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Shared local pack admission is performed by the helper; this selector retains no memo that could outlive a changed effective environment.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The existing native task owns the bounded helper subprocess, and the lease of the Go cache keeps its artifact root from collection; the helper owns downloaded staging, while this call reads each command's output once from files that its capture owner removes.
 */
export namespace SourcePackageArtifacts {
  /**
   * Select the environment for a build after the lease supplies its cache.
   * Verify package ownership before any artifact preparation or recording.
   * Recheck the build's cache paths after each command before using them
   * again.
   *
   * @evidence contracts/common.md#principled-implementation The selected publisher or consumer overlay supplies the final build environment. Ownership is checked first.
   * @evidence contracts/common.md#clear-and-simple-design One choice between recording and consuming provides the environment and the receipt for subsequent reporting.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A publisher failure propagates and never selects ordinary Go instead.
   * @evidence contracts/common.md#meaningful-documentation The summary describes the lease boundary and order of the package checks.
   * @evidence contracts/portability.md#os-neutral-implementation The Go input owner resolves the SDK root and the caller supplies the native cache directory.
   * @evidence contracts/performance.md#efficient-algorithms The environment is copied once and the SDK layout is probed only when GOROOT is missing or empty. The build shares placement checks until a command runs.
   * @evidence contracts/performance.md#reuse-equivalent-work The package check, artifact selection and final build share one base environment within the current lease.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The result belongs to one build. No environment or artifact selection is retained across leases.
   */
  export function forBuild(
    opts: Parameters<typeof record>[0] &
      Parameters<typeof prepare>[0] & { goBuildCacheRoot: string },
    verifyPackages: (env: NodeJS.ProcessEnv) => void,
  ) {
    const env = GoSourceInputs.goBuildEnv(
      opts.goBinary,
      opts.goBuildCacheRoot,
      opts.env,
    );
    verifyPackages(env);
    opts.validatePlacement?.();
    const inputs = { ...opts, env };
    const recording = record(inputs);
    if (recording !== null) {
      opts.validatePlacement?.();
      return { recording, artifacts: null, env: recording.env };
    }
    const artifacts = prepare(inputs);
    return { recording, artifacts, env: artifacts.env };
  }

  /**
   * Record a cold build's real materialized Go package population for sealing.
   * The operator owns the explicit output root and the records retain local
   * paths until a release publisher consumes and removes them.
   *
   * @evidence contracts/common.md#principled-implementation Only an explicit absolute publisher root and an unused local cache program admit recording; Go list and the subsequent build inspect the same materialized workspace and effective environment.
   * @evidence contracts/common.md#clear-and-simple-design One record directory holds Go package receipts, the action graph and its private overlay, while ordinary builds receive null.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Go computes and records its own actions; this step never hashes package names into cache identities or replaces an existing caller program.
   * @evidence contracts/common.md#meaningful-documentation The comment names the explicit authority, sensitive local receipts and who cleans them after publication.
   * @evidence contracts/portability.md#os-neutral-implementation Native path construction and the shared Go command owner handle host quoting, working directories and native process completion.
   * @evidence contracts/performance.md#efficient-algorithms Only explicit publisher builds collect at most 256 MiB of Go package receipts before the actual build; ordinary and exact-executable paths do not run this mode.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Publisher output is exclusive for one cold attempt and cannot be reused as evidence for a different materialized workspace.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A byte cap bounds the saved Go output, and the operator owns the record directory and its eventual deletion after sealing.
   */
  export function record(opts: {
    cwd: string;
    entry: string;
    env: NodeJS.ProcessEnv;
    goBinary: string;
    key: string;
    pluginName: string;

    /** The project that asked for the build. No output of Go lands in it. */
    projectRoot: string;
    ttscVersion: string;

    /** The largest package listing to accept; 256 MiB by default. */
    maximumListingBytes?: number;
  }): {
    env: NodeJS.ProcessEnv;
    actionGraph: string;
    sealArgs: string[];
    helper: string;
    outputDir: string;
  } | null {
    const root = SidecarEnvironment.read(
      opts.env,
      "TTSC_PACKAGE_ARTIFACT_RECORD_DIR",
    );
    if (root === undefined) return null;
    if (!path.isAbsolute(root))
      throw new Error("ttsc: publisher record directory must be absolute");
    if (SidecarEnvironment.read(opts.env, "GOCACHEPROG"))
      throw new Error(
        "ttsc: publisher recording requires an unused GOCACHEPROG",
      );
    const helper = resolveHelper(opts.env);
    if (helper === null)
      throw new Error(
        "ttsc: publisher recording requires a prebuilt cache helper",
      );
    const sourceCommit = SidecarEnvironment.read(
      opts.env,
      "TTSC_PACKAGE_ARTIFACT_SOURCE_COMMIT",
    );
    const packURLBase = SidecarEnvironment.read(
      opts.env,
      "TTSC_PACKAGE_ARTIFACT_PACK_URL_BASE",
    );
    const packName = SidecarEnvironment.read(
      opts.env,
      "TTSC_PACKAGE_ARTIFACT_PACK_NAME",
    );
    if (
      !sourceCommit ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sourceCommit) ||
      !packURLBase ||
      !packName ||
      !/^[a-z0-9-]{1,80}$/.test(packName)
    )
      throw new Error(
        "ttsc: publisher recording needs a source commit, pack URL base and safe pack name",
      );
    const identity = crypto
      .createHash("sha256")
      .update(`${opts.pluginName}\0${opts.key}`)
      .digest("hex");
    fs.mkdirSync(root, { recursive: true });
    const directory = path.join(root, identity);
    fs.mkdirSync(directory);
    const packages = path.join(directory, "packages.json");
    const actionGraph = path.join(directory, "actiongraph.json");
    // The listing describes the build that follows, so it takes the same
    // artifact flags, which also keep Go away from an enclosing repository.
    const listed = spawnGoTool(
      opts.goBinary,
      ["list", ...GoSourceInputs.BUILD_FLAGS, "-deps", "-json", opts.entry],
      {
        cwd: opts.cwd,
        projectRoot: opts.projectRoot,
        encoding: "utf8",
        env: opts.env,
        windowsHide: true,
      },
    );
    OwnedSynchronousProcess.checkpoint();
    if (listed.error || listed.status !== 0)
      throw new Error(
        `ttsc: publisher package receipts failed: ${listed.error?.message ?? goCommandFailure(listed)}`,
      );
    if (
      Buffer.byteLength(listed.stdout, "utf8") >
      (opts.maximumListingBytes ?? 256 << 20)
    )
      throw new Error("ttsc: publisher package receipts exceed 256 MiB");
    fs.writeFileSync(packages, listed.stdout, { encoding: "utf8", flag: "wx" });
    const program = [helper, "-root", path.join(directory, "overlay")]
      .map(quoteGoArgument)
      .join(" ");
    process.stderr.write(
      `ttsc: recording Go package actions in ${directory}\n`,
    );
    const outputDir = path.join(directory, "sealed");
    return {
      env: { ...opts.env, GOCACHEPROG: program },
      actionGraph,
      helper,
      outputDir,
      sealArgs: [
        "-seal",
        "-root",
        path.join(directory, "overlay"),
        "-go",
        opts.goBinary,
        "-actiongraph",
        actionGraph,
        "-packages",
        packages,
        "-release",
        opts.ttscVersion,
        "-source-commit",
        sourceCommit,
        "-pack-url-base",
        packURLBase,
        "-pack-name",
        packName,
        "-out",
        outputDir,
      ],
    };
  }

  /**
   * Seal a successful publisher build before its materialized Go sources
   * retire. The explicit record owner keeps the resulting immutable pack and
   * digest.
   *
   * @evidence contracts/common.md#principled-implementation Sealing runs while the exact source workspace and Go receipts still exist, so source diagnostics come from the successful build rather than a reconstructed approximation.
   * @evidence contracts/common.md#clear-and-simple-design The recorded plan owns one helper invocation and one bounded release receipt.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Publisher failure is terminal for this explicit recording attempt; it cannot publish an unsealed executable while claiming artifact evidence.
   * @evidence contracts/common.md#meaningful-documentation The comment states the materialized-source lifetime requirement and output owner.
   * @evidence contracts/portability.md#os-neutral-implementation The prebuilt native helper receives separate arguments through the owned synchronous process seam.
   * @evidence contracts/performance.md#efficient-algorithms Sealing runs only after an explicitly recorded cold build and streams package bodies through the native helper.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work One successful build supplies one source/action population; its release receipt is not reused for another build.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The calling build keeps the source workspace until the helper exits; output retention transfers to the explicit publisher directory.
   */
  export function seal(recording: {
    helper: string;
    sealArgs: string[];
    env: NodeJS.ProcessEnv;
    outputDir: string;
  }): void {
    OwnedSynchronousProcess.checkpoint();
    const result = runHelper(
      recording.helper,
      recording.sealArgs,
      recording.env,
    );
    OwnedSynchronousProcess.checkpoint();
    if (result.error || result.status !== 0)
      throw new Error(
        `ttsc: publisher package sealing failed: ${result.error?.message ?? goCommandFailure(result, recording.helper)}`,
      );
    let receipt: unknown;
    try {
      receipt = JSON.parse(result.stdout);
    } catch {
      throw new Error("ttsc: publisher sealing returned an invalid receipt");
    }
    if (
      receipt === null ||
      typeof receipt !== "object" ||
      !("manifestSHA256" in receipt) ||
      typeof receipt.manifestSHA256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(receipt.manifestSHA256)
    )
      throw new Error(
        "ttsc: publisher sealing returned an invalid manifest digest",
      );
    process.stderr.write(
      `ttsc: sealed publisher package actions in ${recording.outputDir}; manifest SHA-256 ${receipt.manifestSHA256}\n`,
    );
  }

  /**
   * A cold source-build backend decision and its bounded transfer receipt.
   *
   * @evidence contracts/common.md#principled-implementation The environment is returned only after the selected helper has admitted its pack population; reason distinguishes ordinary fallback from local preparation.
   * @evidence contracts/common.md#clear-and-simple-design One value carries the invocation environment, decision and optional receipt without changing a cached binary's identity.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A receipt reports preparation, not Go package hits; actual ActionID matching remains with the Go client.
   * @evidence contracts/common.md#meaningful-documentation The comment separates transfer evidence from cache-hit claims.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Paths and environment names are interpreted by the selector, not this value.
   * @evidenceExclude contracts/performance.md#efficient-algorithms This shape chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The value itself coordinates no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The selector and native owner retain resources; the value owns no handle.
   */
  export interface Selection {
    env: NodeJS.ProcessEnv;
    reason: string;
    artifactRoot?: string;
    usageReceiptPath?: string;

    /** Identity of the helper's receipts directory before the build. */
    usageDirectory?: string;

    receipt?: {
      selectedPacks: string[];
      downloadedPacks: number;
      requests: number;
      compressedBytes: number;
      decodedBytes: number;
      downloadMillis: number;
      extractMillis: number;
      admissionMillis: number;
      totalMillis: number;
      storage: {
        baseBytes: number;
        overlayBytes: number;
        stagingBytes: number;
        pinnedBytes: number;
        baseFiles: number;
        overlayFiles: number;
        stagingFiles: number;
      };
    };
  }

  /**
   * Return the prepared helper environment, or the unchanged environment and a
   * bounded reason when the optional backend cannot be selected. A placement
   * failure stops the build because ordinary Go also uses the selected cache.
   *
   * @evidence contracts/common.md#principled-implementation Explicit opt-in, caller cache authority, release digest, matching Go tuple and a receipt consistent with the selected packs precede a GOCACHEPROG assignment.
   * @evidence contracts/common.md#clear-and-simple-design Optional refusals preserve the environment and report a reason. A cache placement error propagates. Successful preparation returns a copied environment and receipt.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A manifest supplied by an untrusted path cannot self-authenticate, and a failed preflight never starts Go under an unprepared helper.
   * @evidence contracts/common.md#meaningful-documentation The return contract identifies the ordinary path and the success path without implying package hits.
   * @evidence contracts/portability.md#os-neutral-implementation Node path resolution and environment-name identity work across platforms; Go's own quoted command arguments carry spaces without a shell.
   * @evidence contracts/performance.md#efficient-algorithms Validate names, lengths and action references before asking for the tuple and package graph. Two linear action passes reuse the parsed array. At most eight selected packs give at most 256 subsets to check against the transfer totals. A source build checks its cache destinations against its sources after each of at most three commands.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work No positive tuple or preparation result is memoized across source-build invocations.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The build's Go cache lease keeps the shared artifact root from collection while the helper runs; the child owner settles each synchronous process and the Go helper owns its staging cleanup.
   */
  export function prepare(opts: {
    artifactRoot: string;
    cwd: string;
    entry: string;
    env: NodeJS.ProcessEnv;
    goBinary: string;
    pluginName: string;

    /** The project that asked for the build. No output of Go lands in it. */
    projectRoot: string;
    quiet?: boolean;
    ttscVersion: string;

    /** The installed platform package; the one of this system by default. */
    installed?: InstalledPlatform;

    /** The source build's admission check. Helpers bypass the Go counter. */
    validatePlacement?: (after?: "untracked") => void;
  }): Selection {
    const optedIn =
      SidecarEnvironment.read(opts.env, "TTSC_PACKAGE_ARTIFACTS") === "1";
    const ordinary = (reason: string): Selection => {
      E2ETrace.capabilityResolution("plugin-package-artifacts", {
        pluginName: opts.pluginName,
        reason,
        selected: false,
      });
      if (optedIn && !opts.quiet)
        process.stderr.write(
          `ttsc: package artifacts unavailable (${reason}); using ordinary Go cache.\n`,
        );
      return { env: opts.env, reason };
    };
    if (!optedIn) return ordinary("disabled");
    if (SidecarEnvironment.read(opts.env, "GOCACHEPROG"))
      return ordinary("caller-gocacheprog");
    const helper = resolveHelper(opts.env, opts.installed);
    if (helper === null) return ordinary("helper-unavailable");
    const release = resolveManifest(opts.env, opts.installed);
    if (release === null) return ordinary("manifest-unavailable");
    let raw: Buffer;
    try {
      const info = fs.statSync(release.path);
      if (!info.isFile() || info.size === 0 || info.size > 16 << 20)
        return ordinary("manifest-size");
      raw = fs.readFileSync(release.path);
      if (raw.length !== info.size) return ordinary("manifest-changed");
    } catch {
      return ordinary("manifest-unreadable");
    }
    if (
      crypto.createHash("sha256").update(raw).digest("hex") !== release.digest
    )
      return ordinary("manifest-untrusted");
    let manifest: {
      release?: unknown;
      tuple?: unknown;
      packs?: unknown;
      actions?: unknown;
    };
    try {
      manifest = JSON.parse(raw.toString("utf8"));
    } catch {
      return ordinary("manifest-invalid");
    }
    if (manifest === null || typeof manifest !== "object")
      return ordinary("manifest-invalid");
    if (manifest.release !== opts.ttscVersion || !Array.isArray(manifest.packs))
      return ordinary("release-mismatch");
    if (manifest.packs.length === 0 || manifest.packs.length > 64)
      return ordinary("pack-selection-unsupported");
    const packs = new Map<string, { length: number; decodedBytes: number }>();
    const maxCompressed = 512 * 2 ** 20;
    const maxDecoded = 4 * 2 ** 30;
    for (const pack of manifest.packs) {
      const name: unknown = pack?.name;
      if (
        typeof name !== "string" ||
        !/^[a-z0-9-]{1,80}$/.test(name) ||
        packs.has(name)
      )
        return ordinary("pack-selection-unsupported");
      if (
        !Number.isSafeInteger(pack.length) ||
        pack.length <= 0 ||
        pack.length > maxCompressed ||
        !Number.isSafeInteger(pack.decodedBytes) ||
        pack.decodedBytes < 0 ||
        pack.decodedBytes > maxDecoded
      )
        return ordinary("manifest-invalid");
      packs.set(name, pack);
    }
    if (!Array.isArray(manifest.actions)) return ordinary("manifest-invalid");
    if (manifest.actions.length === 0) return ordinary("no-matching-packs");
    for (const action of manifest.actions)
      if (
        typeof action?.pack !== "string" ||
        !packs.has(action.pack) ||
        typeof action.packagePath !== "string" ||
        typeof action.modulePath !== "string" ||
        typeof action.moduleVersion !== "string" ||
        typeof action.moduleRole !== "string"
      )
        return ordinary("manifest-invalid");
    const tuple = runHelper(helper, ["-tuple", "-go", opts.goBinary], opts.env);
    opts.validatePlacement?.("untracked");
    if (tuple.status !== 0) return ordinary("go-tuple-unsupported");
    let reported: unknown;
    try {
      reported = JSON.parse(tuple.stdout);
    } catch {
      return ordinary("go-tuple-invalid");
    }
    if (!util.isDeepStrictEqual(reported, manifest.tuple))
      return ordinary("go-tuple-mismatch");
    const goVersion =
      reported !== null &&
      typeof reported === "object" &&
      "goVersion" in reported
        ? (reported as { goVersion: unknown }).goVersion
        : undefined;
    if (typeof goVersion !== "string") return ordinary("go-tuple-invalid");
    // The graph is the build's, so it takes the build's artifact flags, which
    // also keep Go away from a repository around the scratch.
    const listed = spawnGoTool(
      opts.goBinary,
      [
        "list",
        ...GoSourceInputs.BUILD_FLAGS,
        "-deps",
        "-f",
        "{{.ImportPath}}|{{if .Module}}{{.Module.Path}}|{{if .Module.Replace}}{{.Module.Replace.Version}}{{else}}{{.Module.Version}}{{end}}|{{.Module.Main}}{{else}}std||false{{end}}",
        opts.entry,
      ],
      {
        cwd: opts.cwd,
        projectRoot: opts.projectRoot,
        encoding: "utf8",
        env: opts.env,
        windowsHide: true,
      },
    );
    opts.validatePlacement?.();
    if (listed.status !== 0) return ordinary("package-graph-unavailable");
    const packages = new Set<string>();
    for (const line of listed.stdout.trimEnd().split(/\r?\n/)) {
      const fields = line.split("|");
      if (
        fields.length !== 4 ||
        !fields[0] ||
        !fields[1] ||
        (fields[3] !== "true" && fields[3] !== "false")
      )
        return ordinary("package-graph-invalid");
      const role =
        fields[1] === "std"
          ? "standard"
          : fields[3] === "true"
            ? "main"
            : "dependency";
      const version = role === "standard" ? goVersion : fields[2]!;
      packages.add([fields[0], fields[1], version, role].join("\0"));
    }
    const selected = new Set<string>();
    for (const record of manifest.actions) {
      if (
        packages.has(
          [
            record.packagePath,
            record.modulePath,
            record.moduleVersion,
            record.moduleRole,
          ].join("\0"),
        )
      )
        selected.add(record.pack);
    }
    const matching = [...packs.keys()].filter((name) => selected.has(name));
    if (matching.length === 0) return ordinary("no-matching-packs");
    if (matching.length > 8) return ordinary("pack-selection-unsupported");
    // The helper applies both limits to the entire selection, even when
    // another preparation has already supplied some packs (#3250).
    let compressed = 0;
    let decoded = 0;
    const selectedPacks = matching.map((name) => packs.get(name)!);
    for (const pack of selectedPacks) {
      compressed += pack.length;
      decoded += pack.decodedBytes;
    }
    if (compressed > maxCompressed || decoded > maxDecoded)
      return ordinary("pack-selection-unsupported");
    OwnedSynchronousProcess.checkpoint();
    const result = runHelper(
      helper,
      [
        "-root",
        opts.artifactRoot,
        "-manifest",
        release.path,
        "-manifest-sha256",
        release.digest,
        "-prepare",
        "-packs",
        matching.join(","),
      ],
      opts.env,
    );
    OwnedSynchronousProcess.checkpoint();
    opts.validatePlacement?.("untracked");
    if (result.status !== 0) return ordinary("preparation-failed");
    let receipt: Selection["receipt"];
    try {
      receipt = JSON.parse(result.stdout) as Selection["receipt"];
      const storage = receipt?.storage;
      if (
        receipt === undefined ||
        !Array.isArray(receipt.selectedPacks) ||
        receipt.selectedPacks.length !== matching.length ||
        receipt.selectedPacks.some((name, index) => name !== matching[index]) ||
        receipt.downloadedPacks > matching.length ||
        receipt.requests < receipt.downloadedPacks ||
        receipt.requests > 5 * receipt.downloadedPacks ||
        [
          receipt.downloadedPacks,
          receipt.requests,
          receipt.compressedBytes,
          receipt.decodedBytes,
          receipt.downloadMillis,
          receipt.extractMillis,
          receipt.admissionMillis,
          receipt.totalMillis,
        ].some((value) => !Number.isSafeInteger(value) || value < 0) ||
        receipt.downloadMillis +
          receipt.extractMillis +
          receipt.admissionMillis >
          (receipt.downloadedPacks === 0 ? 0 : receipt.totalMillis) ||
        !validStorage(storage) ||
        storage.pinnedBytes !== 0
      )
        return ordinary("preparation-receipt-invalid");
      // A peer can publish any subset. Both totals must describe the same
      // downloaded packs, whose names the aggregate receipt omits.
      const possible = (
        start: number,
        remaining: number,
        archive: number,
        bodies: number,
      ): boolean => {
        if (remaining === 0) return archive === 0 && bodies === 0;
        for (let i = start; i <= selectedPacks.length - remaining; ++i) {
          const pack = selectedPacks[i]!;
          if (
            pack.length <= archive &&
            pack.decodedBytes <= bodies &&
            possible(
              i + 1,
              remaining - 1,
              archive - pack.length,
              bodies - pack.decodedBytes,
            )
          )
            return true;
        }
        return false;
      };
      if (
        !possible(
          0,
          receipt.downloadedPacks,
          receipt.compressedBytes,
          receipt.decodedBytes,
        )
      )
        return ordinary("preparation-receipt-invalid");
    } catch {
      return ordinary("preparation-receipt-invalid");
    }
    try {
      SourceBuildCacheLayout.replaceCacheMetadataFile(
        path.join(opts.artifactRoot, ".last-used"),
        `${Date.now()}\n`,
      );
    } catch {
      // Failed idle metadata cannot invalidate an admitted pack.
    }
    const receiptName = crypto.randomBytes(16).toString("hex");
    let program: string;
    try {
      program = [
        helper,
        "-root",
        opts.artifactRoot,
        "-manifest",
        release.path,
        "-manifest-sha256",
        release.digest,
        "-receipt-name",
        receiptName,
      ]
        .map(quoteGoArgument)
        .join(" ");
    } catch {
      return ordinary("helper-path-unquotable");
    }
    const location = path.join(opts.artifactRoot, "receipts", receiptName);
    const usageDirectory = receiptDirectory(location);
    E2ETrace.capabilityResolution("plugin-package-artifacts", {
      pluginName: opts.pluginName,
      selected: true,
      selectedPacksJson: JSON.stringify(receipt.selectedPacks),
      downloadedPacks: receipt.downloadedPacks,
      requests: receipt.requests,
      compressedBytes: receipt.compressedBytes,
      decodedBytes: receipt.decodedBytes,
      downloadMillis: receipt.downloadMillis,
      extractMillis: receipt.extractMillis,
      admissionMillis: receipt.admissionMillis,
      totalMillis: receipt.totalMillis,
      baseBytes: receipt.storage.baseBytes,
      overlayBytes: receipt.storage.overlayBytes,
      stagingBytes: receipt.storage.stagingBytes,
      pinnedBytes: receipt.storage.pinnedBytes,
    });
    if (!opts.quiet)
      process.stderr.write(
        `ttsc: package artifacts prepared ${receipt.selectedPacks.length} pack(s), ` +
          `${receipt.downloadedPacks} downloaded, ${receipt.compressedBytes} compressed bytes.\n`,
      );
    return {
      env: { ...opts.env, GOCACHEPROG: program },
      reason: "selected",
      artifactRoot: opts.artifactRoot,
      usageReceiptPath: location,
      usageDirectory,
      receipt,
    };
  }

  /**
   * Report the completed Go client's bounded local action counters. A missing
   * or malformed optional receipt never changes build success. Only the
   * original directory and a single regular file qualify for consumption.
   * Cleanup runs before reporting, so a callback may safely reuse the name.
   *
   * @param write Receives the diagnostic line; standard error by default.
   * @evidence contracts/common.md#principled-implementation Successful gets and puts each contribute one action ID until the shared limit. Category counts and the truncation flag must agree with those lists.
   * @evidence contracts/common.md#clear-and-simple-design A single post-build read emits bounded hit/miss diagnostics and removes the one-use receipt.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing receipt is reported as unavailable, not as zero misses or complete publisher coverage.
   * @evidence contracts/common.md#meaningful-documentation The comment separates optional observation failure from the completed build result.
   * @evidence contracts/portability.md#os-neutral-implementation Native lstat rejects directory and file links. Bigint device and inode pairs bind the opened file and parent to their names. The last check and unlink still require a cooperating local writer.
   * @evidence contracts/performance.md#efficient-algorithms A cold artifact-backed build reads at most one MiB of bounded action IDs once; exact executable hits never enter this path.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each helper process writes a distinct receipt and no prior counters authorize a new build.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A descriptor closes in finally. Cleanup attempts to unlink the same owned receipt even after refusal. A moved file or a failed unlink can leave a receipt on disk.
   */
  export function reportUsage(
    selection: Selection,
    pluginName: string,
    quiet: boolean,
    write: (line: string) => void = (line) => {
      process.stderr.write(line);
    },
  ): void {
    if (selection.usageReceiptPath === undefined) return;
    const location = selection.usageReceiptPath;
    try {
      const value: unknown = JSON.parse(consumeReceipt(location, selection));
      if (value === null || typeof value !== "object")
        throw new Error("invalid receipt value");
      const counts = value as Record<string, unknown>;
      for (const name of [
        "gets",
        "baseHits",
        "overlayHits",
        "misses",
        "puts",
        "putBytes",
      ])
        if (!Number.isSafeInteger(counts[name]) || (counts[name] as number) < 0)
          throw new Error("invalid receipt count");
      if (
        counts.gets !==
        (counts.baseHits as number) +
          (counts.overlayHits as number) +
          (counts.misses as number)
      )
        throw new Error("inconsistent receipt count");
      // usageReceipt.record shares one budget among all outcomes (#3250).
      const limit = 4096;
      const operations = (counts.gets as number) + (counts.puts as number);
      let recorded = 0;
      for (const [name, category] of [
        ["baseActionIDs", "baseHits"],
        ["overlayActionIDs", "overlayHits"],
        ["missActionIDs", "misses"],
        ["putActionIDs", "puts"],
      ] as const) {
        const ids = counts[name];
        if (
          !Array.isArray(ids) ||
          ids.length > (counts[category] as number) ||
          ids.length > limit - recorded ||
          !ids.every((v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v))
        )
          throw new Error("invalid action IDs in receipt");
        recorded += ids.length;
      }
      if (
        typeof counts.truncated !== "boolean" ||
        counts.truncated !== operations > limit ||
        recorded !== Math.min(operations, limit) ||
        (counts.putBytes as number) > (counts.puts as number) * (512 << 20)
      )
        throw new Error("invalid receipt action limit");
      const storage = counts.storage ?? undefined;
      if (storage !== undefined && !validStorage(storage))
        throw new Error("invalid storage accounting");
      if (process.env.TTSC_E2E_TRACE) {
        E2ETrace.capabilityResolution("plugin-package-artifact-usage", {
          pluginName,
          gets: counts.gets as number,
          baseHits: counts.baseHits as number,
          overlayHits: counts.overlayHits as number,
          misses: counts.misses as number,
          puts: counts.puts as number,
          putBytes: counts.putBytes as number,
          baseActionIDsJson: JSON.stringify(counts.baseActionIDs),
          overlayActionIDsJson: JSON.stringify(counts.overlayActionIDs),
          missActionIDsJson: JSON.stringify(counts.missActionIDs),
          putActionIDsJson: JSON.stringify(counts.putActionIDs),
          truncated: counts.truncated,
          baseBytes: storage?.baseBytes,
          overlayBytes: storage?.overlayBytes,
          stagingBytes: storage?.stagingBytes,
          pinnedBytes: storage?.pinnedBytes,
        });
      }
      if (!quiet)
        write(
          `ttsc: package artifacts: ${counts.baseHits} publisher hits, ` +
            `${counts.overlayHits} local hits, ${counts.misses} misses, ${counts.puts} puts.\n`,
        );
    } catch {
      if (!quiet) write("ttsc: package artifact usage receipt unavailable.\n");
    }
  }
}

/** The helper creates this directory before it reports preparation. */
function receiptDirectory(location: string): string | undefined {
  try {
    const info = fs.lstatSync(path.dirname(location), { bigint: true });
    if (info.isDirectory()) return `${info.dev}:${info.ino}`;
  } catch {
    // Missing telemetry cannot reject a prepared pack.
  }
  return undefined;
}

/** Finish the one-use read before any trace or diagnostic callback (#3366). */
function consumeReceipt(
  location: string,
  selection: SourcePackageArtifacts.Selection,
): string {
  const directory = receiptDirectory(location);
  if (directory === undefined || directory !== selection.usageDirectory)
    throw new Error("invalid receipt directory");
  const file = fs.lstatSync(location, { bigint: true });
  if (!file.isFile() || file.nlink !== 1n)
    throw new Error("invalid receipt file");
  const same = (current: fs.BigIntStats): boolean =>
    current.isFile() &&
    current.nlink === 1n &&
    current.dev === file.dev &&
    current.ino === file.ino;
  try {
    if (file.size > 1n << 20n) throw new Error("invalid receipt size");
    const fd = fs.openSync(location, "r");
    try {
      const opened = fs.fstatSync(fd, { bigint: true });
      if (!same(opened) || opened.size !== file.size)
        throw new Error("receipt changed before reading");
      const buffer = Buffer.alloc(Number(file.size));
      let offset = 0;
      while (offset < buffer.length) {
        const bytes = fs.readSync(
          fd,
          buffer,
          offset,
          buffer.length - offset,
          null,
        );
        if (!bytes) throw new Error("incomplete receipt");
        offset += bytes;
      }
      return buffer.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } finally {
    try {
      if (
        receiptDirectory(location) === directory &&
        same(fs.lstatSync(location, { bigint: true }))
      )
        fs.unlinkSync(location);
    } catch {
      // A concurrent removal or refused cleanup leaves the build unchanged.
    }
  }
}

// The helper walks at most 100,000 entries across all three populations.
// Each regular file contributes at most one TiB and each total at most one
// PiB (ttsc-cache/account.go). Pins can outlive the directory entries, but
// only a serving process opens them (#3250).
function validStorage(
  value: unknown,
): value is NonNullable<
  SourcePackageArtifacts.Selection["receipt"]
>["storage"] {
  if (value === null || typeof value !== "object") return false;
  const storage = value as NonNullable<
    SourcePackageArtifacts.Selection["receipt"]
  >["storage"];
  let remaining = 100_000;
  for (const part of ["base", "overlay", "staging"] as const) {
    const files = storage[`${part}Files` as const];
    const bytes = storage[`${part}Bytes` as const];
    if (
      !Number.isSafeInteger(files) ||
      files < 0 ||
      files > remaining ||
      !Number.isSafeInteger(bytes) ||
      bytes < 0 ||
      bytes > Math.min(files * 2 ** 40, 2 ** 50)
    )
      return false;
    remaining -= files;
  }
  return (
    Number.isSafeInteger(storage.pinnedBytes) &&
    storage.pinnedBytes >= 0 &&
    storage.pinnedBytes <= 2 ** 50
  );
}

/** Where the platform package with the helper and its manifest is installed. */
interface InstalledPlatform {
  platform: NodeJS.Platform;

  /** Locate its package.json, or throw. */
  manifest: () => string;
}

const INSTALLED_PLATFORM: InstalledPlatform = {
  platform: process.platform,
  manifest: () =>
    require.resolve(`@ttsc/${process.platform}-${process.arch}/package.json`),
};

function resolveHelper(
  env: NodeJS.ProcessEnv,
  installed: InstalledPlatform = INSTALLED_PLATFORM,
): string | null {
  const explicit = SidecarEnvironment.read(env, "TTSC_PACKAGE_ARTIFACT_HELPER");
  if (explicit !== undefined) {
    return path.isAbsolute(explicit) && ordinaryFile(explicit)
      ? explicit
      : null;
  }
  try {
    const location = installed.manifest();
    const candidate = path.join(
      path.dirname(location),
      "bin",
      installed.platform === "win32" ? "ttsc-cache.exe" : "ttsc-cache",
    );
    return ordinaryFile(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

function resolveManifest(
  env: NodeJS.ProcessEnv,
  installed: InstalledPlatform = INSTALLED_PLATFORM,
): { path: string; digest: string } | null {
  const explicit = SidecarEnvironment.read(
    env,
    "TTSC_PACKAGE_ARTIFACT_MANIFEST",
  );
  const expected = SidecarEnvironment.read(env, "TTSC_PACKAGE_ARTIFACT_SHA256");
  if (explicit !== undefined || expected !== undefined) {
    return explicit &&
      path.isAbsolute(explicit) &&
      expected &&
      /^[0-9a-f]{64}$/.test(expected)
      ? { path: explicit, digest: expected }
      : null;
  }
  try {
    const location = installed.manifest();
    const value = ConfigJsonText.parse(fs.readFileSync(location, "utf8"));
    if (
      value === null ||
      typeof value !== "object" ||
      !("artifactManifestSHA256" in value)
    )
      return null;
    const digest = (value as { artifactManifestSHA256: unknown })
      .artifactManifestSHA256;
    return typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest)
      ? {
          path: path.join(
            path.dirname(location),
            "bin",
            "artifacts",
            "manifest.json",
          ),
          digest,
        }
      : null;
  } catch {
    return null;
  }
}

function ordinaryFile(location: string): boolean {
  try {
    const info = fs.lstatSync(location);
    return info.isFile() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Run the cache helper. It can wait for another preparation and download each
 * pack, and it bounds both itself, so its output goes to files: pipes would
 * keep the hosts of a watch from starting meanwhile (samchon/ttsc#2880).
 */
function runHelper(
  helper: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): SpawnSyncReturns<string> {
  return spawnNative(helper, args, { env }) as SpawnSyncReturns<string>;
}

function quoteGoArgument(value: string): string {
  if (!/[\s'"]/.test(value)) return value;
  if (!value.includes("'")) return `'${value}'`;
  if (!value.includes('"')) return `"${value}"`;
  throw new Error("Go cache program argument contains both quote forms");
}
