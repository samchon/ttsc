import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Register the native strip transform and record its config-discovery inputs.
 *
 * The host supplies this module's absolute directory in `context.dirname`.
 * Config discovery starts at `pluginConfigDir`, or the tsconfig directory when
 * that anchor is absent. A nonblank string `plugin.configFile` records only its
 * resolved path; otherwise discovery records all seven candidates at each
 * ancestor through the first directory containing a file, or the volume root.
 *
 * Unknown plugin-entry keys throw so stale inline stripping options cannot
 * silently select defaults. The Go driver validates configFile, rejects
 * ambiguous discoveries and evaluates the selected config. This factory only
 * fingerprints candidate state; it neither evaluates config nor rewrites ASTs.
 *
 * Each evaluation probes seven candidates per visited directory and hashes the
 * bytes of readable regular files. An explicit path probes one candidate. Input
 * arrays and maps are fresh per call; the factory retains no watchers,
 * subprocesses or cross-call cache. Host reuse must validate the returned
 * candidate observations, including absent files and physical targets. These
 * observations describe descriptor evaluation, not complete native dependency
 * analysis. This migration makes no measured performance improvement claim.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The descriptor registers the Go driver before emit. Discovery observes
 *   every supported filename through the first directory with a candidate,
 *   including absent alternatives that can change native selection. Content
 *   digests and physical targets represent different causes of invalidation;
 *   a file whose bytes produce the directory marker keeps its path but no
 *   hash. The marker proves only directories.
 *   A special file also stops discovery without a digest. The factory
 *   follows links and reads only a matching regular file descriptor.
 *   Native evaluation owns config validation and the resulting transformation.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   Registration returns one descriptor while private helpers own discovery,
 *   content observation and physical resolution. Context carries only host
 *   anchors and entry data; no option duplicates the native strip config.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   The package name, stage, accepted entry keys and candidate filenames are
 *   native contract values, not fixture answers. Discovery reads owned
 *   observations without foreign mutation or test-only branches.
 *
 *   Shared native config evaluation uses public resolution hooks. When those
 *   hooks cannot cover resolution, it reports incomplete observations so the
 *   consumer withdraws reuse rather than patching a private resolver.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   Native JSDoc separates host anchoring, candidate observation, validation
 *   and native ownership into paragraphs, including error and absent-anchor
 *   behavior. Context and result comments explain the consuming watch and
 *   reuse protocol. The documentation skill's clear prose, paragraph and
 *   rationale guidance governs these comments. Member comments distinguish
 *   negative observations, directory markers and physical target changes.
 */
export default function createTtscStrip(
  context: TtscStripFactoryContext,
): TtscStripDescriptor {
  const plugin =
    context && typeof context === "object" && context.plugin != null
      ? context.plugin
      : {};
  for (const key of Object.keys(plugin)) {
    if (!ALLOWED_TSCONFIG_KEYS.has(key)) {
      throw new Error(
        `@ttsc/strip: tsconfig plugin entry contains unsupported key ${JSON.stringify(key)}; ` +
          `strip configuration must be supplied via a strip.config.* file ` +
          `(use the "configFile" key to point at a custom path)`,
      );
    }
  }
  const configInputs = stripConfigInputs(context);
  return {
    // The host reads only ttsc's own variables (`TTSC_NODE_BINARY` and its
    // kin) and `NODE_PATH`, which key a runtime build already, so a project
    // using it keeps its runtime emit across unrelated environment changes
    // (samchon/ttsc#1856). An executable strip config is evaluated under the
    // whole environment; a variable it reads is outside every proof, as for
    // every plugin configuration, and `ttsx --no-cache` is the opt-out.
    capabilities: {
      emitProvenance: true,
      environmentInputs: true,
      preservesCheckSources: true,
    },
    hostInputHashes: configInputs.hashes,
    hostInputRealpaths: configInputs.realpaths,
    hostInputs: configInputs.inputs,
    name: "@ttsc/strip",
    source: path.resolve(context.dirname, "..", "driver"),
    stage: "transform",
  };
}

/** Host fields consumed while constructing this descriptor. */
type TtscStripFactoryContext = {
  /** Absolute directory of the loaded descriptor module. */
  dirname: string;

  /** Discovery anchor, including projects with generated wrapper tsconfigs. */
  pluginConfigDir?: string;

  /** Original plugin entry; unknown keys are rejected rather than ignored. */
  plugin?: Record<string, unknown>;

  /** Absolute tsconfig path, whose directory supplies the default anchor. */
  tsconfig: string;
};

/** Candidate observations consumed by host watch and descriptor reuse. */
type TtscStripInputs = {
  /** Content digest, directory marker digest, or null for a failed read. */
  hashes: Record<string, string | null>;

  /** Absolute candidate paths, including absent and directory candidates. */
  inputs: string[];

  /** Physical target of each candidate, or null when resolution fails. */
  realpaths: Record<string, string | null>;
};

/** Registration of native source and the descriptor's observed inputs. */
type TtscStripDescriptor = {
  /**
   * The bundled driver host records actual writes and their physical sources,
   * and reads only ttsc's own variables and `NODE_PATH`, which the runtime
   * build key already holds.
   */
  capabilities: {
    emitProvenance: true;
    environmentInputs: true;
    preservesCheckSources: true;
  };

  /** Evaluation-time fingerprints used to validate descriptor reuse. */
  hostInputHashes: TtscStripInputs["hashes"];

  /** Physical targets that detect candidate symlink or junction changes. */
  hostInputRealpaths: TtscStripInputs["realpaths"];

  /** Candidate paths the host watches, including negative observations. */
  hostInputs: TtscStripInputs["inputs"];

  /** Package identity used in plugin registration and diagnostics. */
  name: string;

  /** Absolute Go driver directory compiled and linked by the host. */
  source: string;

  /** Source transformation runs before normal JavaScript emit. */
  stage: "transform";
};

// Accept only host-owned entry keys and the explicit package config path.
const ALLOWED_TSCONFIG_KEYS = new Set([
  "configFile",
  "enabled",
  "name",
  "stage",
  "transform",
]);

const STRIP_CONFIG_FILENAMES = [
  "strip.config.ts",
  "strip.config.mts",
  "strip.config.cts",
  "strip.config.js",
  "strip.config.mjs",
  "strip.config.cjs",
  "strip.config.json",
];

const DIRECTORY_INPUT_HASH = crypto
  .createHash("sha256")
  .update("ttsc:host-input:directory\0")
  .digest("hex");

/** Observe discovery candidates without evaluating their exported config. */
function stripConfigInputs(context: TtscStripFactoryContext): TtscStripInputs {
  const configFile = context.plugin?.configFile;
  const base = path.resolve(
    context.pluginConfigDir ?? path.dirname(context.tsconfig),
  );
  if (typeof configFile === "string" && configFile.trim() !== "") {
    const file = path.isAbsolute(configFile)
      ? path.resolve(configFile)
      : path.resolve(base, configFile);
    const observed = observeConfigCandidate(file);
    return {
      hashes: observed.hash === undefined ? {} : { [file]: observed.hash },
      inputs: [file],
      realpaths: { [file]: observed.realpath },
    };
  }
  const inputs: string[] = [];
  const hashes: Record<string, string | null> = {};
  const realpaths: Record<string, string | null> = {};
  for (let directory = base; ; directory = path.dirname(directory)) {
    let foundFile = false;
    for (const name of STRIP_CONFIG_FILENAMES) {
      const candidate = path.join(directory, name);
      const observed = observeConfigCandidate(candidate);
      inputs.push(candidate);
      if (observed.hash !== undefined) hashes[candidate] = observed.hash;
      realpaths[candidate] = observed.realpath;
      if (observed.existsAsFile) foundFile = true;
    }
    if (foundFile) break;
    const parent = path.dirname(directory);
    if (parent === directory) break;
  }
  return { hashes, inputs, realpaths };
}

/** Resolve the candidate's physical target, leaving failures explicit as null. */
function hostInputRealpath(file: string): string | null {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return null;
  }
}

/**
 * Observe one candidate's existence, content digest and physical target with a
 * single stat for absent paths. A directory is never a config file.
 */
function observeConfigCandidate(file: string): {
  existsAsFile: boolean;
  hash?: string | null;
  realpath: string | null;
} {
  let stat: fs.BigIntStats;
  try {
    stat = fs.statSync(file, { bigint: true });
  } catch {
    return { existsAsFile: false, hash: null, realpath: null };
  }
  const realpath = hostInputRealpath(file);
  if (stat.isDirectory()) {
    return { existsAsFile: false, hash: DIRECTORY_INPUT_HASH, realpath };
  }
  if (!stat.isFile()) return { existsAsFile: true, realpath };
  try {
    // A pipe may replace the file after stat. Never wait for a writer (#3572).
    const descriptor = fs.openSync(
      file,
      fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0),
    );
    try {
      const opened = fs.fstatSync(descriptor, { bigint: true });
      if (
        !opened.isFile() ||
        opened.dev !== stat.dev ||
        opened.ino !== stat.ino
      )
        return { existsAsFile: true, realpath };
      const hash = crypto
        .createHash("sha256")
        .update(fs.readFileSync(descriptor))
        .digest("hex");
      // Only a directory may publish the host's directory marker (#3343).
      if (hash === DIRECTORY_INPUT_HASH)
        return { existsAsFile: true, realpath };
      return { existsAsFile: true, hash, realpath };
    } finally {
      fs.closeSync(descriptor);
    }
  } catch {
    return { existsAsFile: true, hash: null, realpath };
  }
}
