import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { RuntimeFilesystem } from "../../../launcher/internal/runtime/RuntimeFilesystem";
import { isMissingPathError } from "../../../system/path/isMissingPathError";
import { GoEnvironmentReading } from "./GoEnvironmentReading";
import { GoSourceInputs } from "./GoSourceInputs";
import { GoToolResolution } from "./GoToolResolution";
import { PluginBuildEnvironmentWitness } from "./PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "./PluginContentIdentities";
import { SdkFileDigests } from "./SdkFileDigests";
import type { SourceBuildFilesystemOperations } from "./SourceBuildFilesystemOperations";
import { createGoToolMemo } from "./createGoToolMemo";
import { observedClockReferences } from "./observedClockReferences";
import { packagedGoRootIdentity } from "./packagedGoRootIdentity";
import { resolveGoCompiler } from "./resolveGoCompiler";

/**
 * Hash the environment a plugin build is keyed on into `hash`: the Go
 * compiler's executable bytes, the Go build environment `go env` reports for
 * the build's directory (including the selected toolchain version, target, cgo,
 * FIPS, C toolchain commands and SDK identity), and the external toolchain
 * environment cgo reads. Installed ttsc SDKs use their package version and SDK
 * version file. Out-of-package SDKs are identified by their content. Fixed
 * source-build flags enter this same identity, so its binary key and reported
 * source state both distinguish the artifact policy used by native
 * compilation.
 *
 * The declared source/build identity uses these selected observations, so both
 * the plugin cache key (`computeCacheKey`) and the state a transform reports
 * for each source directory (`pluginSourceState`) take it from here, one rule
 * for the build and consumers comparing that selected identity. Failed Go env
 * queries or normalization can fall back to available effective environment
 * values; this is not proof that every Go-reported setting was observed.
 * Command tokens are inspected against the current process cwd and executable
 * search environment; programs a launcher selects by other means remain outside
 * the named-token observation. Native reads and metadata-qualified memos are
 * sequential, not an atomic toolchain snapshot.
 *
 * @param hash What the environment's framed values enter: the key's hash, or
 *   one that digests the environment alone, or both at once.
 * @param goBinary The Go tool the build runs, resolved for `directory`
 *   (`GoToolResolution.resolveGoToolForBuild`), or `undefined` to key on the
 *   environment's own values alone.
 * @param directory The directory the build runs `go` in.
 * @param env The build's effective environment.
 * @param filesystem Reads GOROOT's files for its content identity.
 * @param witness Receives every path whose state the reading depends on and no
 *   variable carries: the Go tool, the Go environment file `go env -w` writes,
 *   the executables the C toolchain commands name, and GOROOT. A consumer that
 *   keeps the reading compares their metadata before reusing it. SDK folders
 *   without a settled membership stamp also require a fresh listing (#3371).
 * @param identities Record store that lets a new process prove the GOROOT
 *   corpus and executable bytes from their metadata (`PluginContentIdentities`,
 *   #1722); without it every process reads them.
 * @returns Whether the launcher handled the command without delegating and
 *   normalization of the reported settings completed.
 * @evidence contracts/common.md#principled-implementation Fixed artifact flags, observed compiler bytes/version, selected reported-or-fallback build values, named command executables and selected SDK files enter the same framed identity used by source-state reporting. Fallback values and metadata-qualified reuse are explicit premises, not complete observation of arbitrary toolchain inputs. The effective GOFLAGS value includes every tag Go receives, whether supplied by the caller or selected by the compiler source.
 * @evidence contracts/common.md#clear-and-simple-design Private helpers separate compiler identity, Go-reported settings, external variables and SDK content while sharing one hash sink and optional pre-read witness.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Cache signatures use observed metadata and effective Go settings. Only a matched installed platform package can stand for its SDK tree. The mutable-SDK fallback needs a complete content witness for reuse.
 * @evidence contracts/common.md#meaningful-documentation Native documentation names the input classes and witness purpose; private comments explain context-sensitive compiler memoization and SDK exclusions without treating a passing check as proof.
 * @evidence contracts/portability.md#os-neutral-implementation Node path/stat/process APIs resolve native tool identities; platform-specific executable suffixes and environment lookup are isolated in GoToolResolution, and Go supplies its own effective build settings.
 * @evidence contracts/performance.md#efficient-algorithms A packaged SDK uses two small files and a fixed set of path observations. A mutable SDK walk resolves the root and link targets, inherits physical paths for ordinary descendants, sorts and observes its topology, and reads selected bytes on a miss, each file once into a digest of its own. A reading that learned digests beside an unsettled file walks once more before it records them. Compiler byte observations retry movement up to three times. Go environment queries and external command resolution add process, path and byte costs.
 * @evidence contracts/performance.md#reuse-equivalent-work The aggregate memo always checks the selected population. While a file is unsettled, the recorded digests of the settled ones stand and only the unsettled ones are read. Environment witnesses reuse the walk's entries on devices without a settled listing proof, and retain byte checks for unsettled files. The enclosing Go reading reuses GOVERSION and GOROOT under its complete toolchain selection witness.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The process retains the latest compiler and SDK observations for up to 64 paths each. The single-file collector owns persisted records. SDK topology and individual file reads contribute transient bytes. The process owner manages command capture. The entry limit does not bound individual file or output sizes.
 */
export function hashPluginBuildEnvironment(
  hash: { update(data: string): unknown },
  goBinary: string | undefined,
  directory: string,
  env: NodeJS.ProcessEnv,
  filesystem: SourceBuildFilesystemOperations,
  witness?: PluginBuildEnvironmentWitness.Record,
  identities?: PluginContentIdentities.Store,
  projectRoot?: string,
): boolean {
  // Fixed artifact policy must invalidate binaries and reported source states
  // together, including binaries cached before this policy was introduced.
  hash.update(
    JSON.stringify(["source-build-flags", 2, GoSourceInputs.BUILD_FLAGS]),
  );
  if (goBinary !== undefined) {
    GoEnvironmentReading.witnessToolchain(goBinary, directory, env, witness);
    hash.update(
      JSON.stringify([
        "go",
        resolveGoCompilerIdentity(
          goBinary,
          env,
          directory,
          witness,
          identities,
        ),
      ]),
    );
  }
  const local = hashGoBuildEnvironment(
    hash,
    goBinary,
    directory,
    env,
    filesystem,
    witness,
    identities,
    projectRoot,
  );
  hashExternalGoBuildEnvironment(hash, env);
  return local;
}

// Go build environment values that can change the produced binary or decide
// whether `go build` succeeds. Hashed into the plugin cache key so target,
// build-tag, cgo, FIPS, and external-link variants never collide.
const GO_BUILD_ENV_KEYS: readonly string[] = [
  "GOOS",
  "GOARCH",
  "GOAMD64",
  "GOARM",
  "GOARM64",
  "GO386",
  "GOMIPS",
  "GOMIPS64",
  "GOPPC64",
  "GORISCV64",
  "GOWASM",
  "GOFLAGS",
  "GOEXPERIMENT",
  "GOFIPS140",
  "GO_EXTLINK_ENABLED",
  "GCCGO",
  "GCCGOTOOLDIR",
  "CGO_ENABLED",
  "AR",
  "CC",
  "CXX",
  "FC",
  "PKG_CONFIG",
  "CGO_CFLAGS",
  "CGO_CFLAGS_ALLOW",
  "CGO_CFLAGS_DISALLOW",
  "CGO_CPPFLAGS",
  "CGO_CPPFLAGS_ALLOW",
  "CGO_CPPFLAGS_DISALLOW",
  "CGO_CXXFLAGS",
  "CGO_CXXFLAGS_ALLOW",
  "CGO_CXXFLAGS_DISALLOW",
  "CGO_FFLAGS",
  "CGO_FFLAGS_ALLOW",
  "CGO_FFLAGS_DISALLOW",
  "CGO_LDFLAGS",
  "CGO_LDFLAGS_ALLOW",
  "CGO_LDFLAGS_DISALLOW",
  "GOTOOLCHAIN",
  "GOVERSION",
  "GOROOT",
];

const GO_BUILD_COMMAND_ENV_KEYS = new Set([
  "AR",
  "CC",
  "CXX",
  "FC",
  "GCCGO",
  "PKG_CONFIG",
]);

const EXTERNAL_GO_BUILD_ENV_KEYS: readonly string[] = [
  "CPATH",
  "C_INCLUDE_PATH",
  "CPLUS_INCLUDE_PATH",
  "DYLD_LIBRARY_PATH",
  "INCLUDE",
  "LD_LIBRARY_PATH",
  "LIB",
  "LIBRARY_PATH",
  "LIBPATH",
  "MACOSX_DEPLOYMENT_TARGET",
  "OBJC_INCLUDE_PATH",
  "PKG_CONFIG_ALLOW_SYSTEM_CFLAGS",
  "PKG_CONFIG_ALLOW_SYSTEM_LIBS",
  "PKG_CONFIG_LIBDIR",
  "PKG_CONFIG_PATH",
  "PKG_CONFIG_SYSROOT_DIR",
  "PKG_CONFIG_TOP_BUILD_DIR",
  "SDKROOT",
];

// This memo shares only the launcher's bytes across environments and working
// directories. Go reports the selected toolchain's GOVERSION with GOROOT in
// the same probe so a module edit cannot inherit the previous version.
const goCompilerIdentityCache = createGoToolMemo<GoIdentity>();

function resolveGoCompilerIdentity(
  goBinary: string,
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
  witness?: PluginBuildEnvironmentWitness.Record,
  identities?: PluginContentIdentities.Store,
): string {
  const selected = GoToolResolution.resolveGoToolForBuild(
    goBinary,
    env,
    cwd,
    witness,
  );
  // A failed bare lookup must not fall through to a file in the parent cwd.
  if (!path.isAbsolute(selected)) return "missing";
  const resolved = resolveRealPath(selected);
  // Bracket the byte reading; an executable that keeps changing refuses reuse.
  // A link made meanwhile moves the change time alone. The bytes then stand,
  // but no memo may name them by a state the file no longer has.
  let identity = "missing";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const observed: PluginBuildEnvironmentWitness.Record = new Map();
    PluginBuildEnvironmentWitness.add(observed, resolved);
    const before = executableObservation(resolved, identities);
    const cached = before?.separable
      ? goCompilerIdentityCache.get(resolved)
      : undefined;
    if (cached !== undefined && cached.signature === before?.signature) {
      PluginBuildEnvironmentWitness.join(witness, observed);
      return cached.identity;
    }
    identity = fs.existsSync(resolved)
      ? `sha256:${hashExecutable(resolved, identities, observed, before)}`
      : "missing";
    if (PluginBuildEnvironmentWitness.hasChanged(observed)) continue;
    PluginBuildEnvironmentWitness.join(witness, observed);
    if (before?.separable && PluginBuildEnvironmentWitness.holds(observed))
      goCompilerIdentityCache.set(resolved, {
        signature: before.signature,
        identity,
      });
    return identity;
  }
  PluginBuildEnvironmentWitness.refuse(witness, resolved);
  return identity;
}

// The launcher's process memo, disk digest and enclosing environment answer
// must not rely on metadata alone for an open change tick (#2197).
function executableObservation(
  file: string,
  identities: PluginContentIdentities.Store | undefined,
) {
  return identities === undefined
    ? undefined
    : PluginContentIdentities.fileObservation(identities.references, file);
}

/**
 * The content digest of an executable, proven from its metadata in a process
 * that has the record store (#1722) and read in full otherwise.
 */
function hashExecutable(
  file: string,
  identities: PluginContentIdentities.Store | undefined,
  witness: PluginBuildEnvironmentWitness.Record | undefined,
  before = executableObservation(file, identities),
): string {
  if (!before?.separable)
    return PluginBuildEnvironmentWitness.executableDigest(file, witness);
  let first = true;
  return PluginContentIdentities.digest(
    identities,
    "executable",
    file,
    (references) => {
      if (!first)
        return PluginContentIdentities.fileObservation(references, file);
      first = false;
      return before;
    },
    () => PluginBuildEnvironmentWitness.executableDigest(file),
  );
}

function commandFile(
  binary: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  witness: PluginBuildEnvironmentWitness.Record | undefined,
): string | null {
  // Go skips a regular file that cannot execute when searching PATH. Use
  // the same selection and ordered metadata observations as the launcher
  // (samchon/ttsc#3090). Explicit files can also be inputs to a wrapper.
  if (process.platform !== "win32" && !binary.includes("/")) {
    const selected = GoToolResolution.resolveGoToolForBuild(
      binary,
      env,
      cwd,
      witness,
    );
    return path.isAbsolute(selected) ? selected : null;
  }
  // An earlier miss can become the selected executable while the old target
  // stays unchanged. Keep the probes in order through the first match, before
  // resolving a link to its physical target (samchon/ttsc#3086).
  let extensions: readonly string[] | undefined;
  for (const candidate of GoToolResolution.executableSearchBases(
    binary,
    env,
    cwd,
    witness,
  )) {
    if (GoToolResolution.isExecutableFile(candidate, witness)) return candidate;
    if (process.platform !== "win32") continue;
    extensions ??= GoToolResolution.windowsExecutableExtensions(env);
    for (const ext of extensions) {
      const executable = candidate + ext;
      if (GoToolResolution.isExecutableFile(executable, witness))
        return executable;
    }
  }
  return null;
}

function resolveRealPath(location: string): string {
  try {
    const physical = RuntimeFilesystem.realpathWitness(location);
    return RuntimeFilesystem.rawRealpath(physical) === undefined
      ? physical
      : location;
  } catch {
    return location;
  }
}

function hashGoBuildEnvironment(
  hash: { update(data: string): unknown },
  goBinary: string | undefined,
  cwd: string,
  env: NodeJS.ProcessEnv,
  filesystem: SourceBuildFilesystemOperations,
  witness: PluginBuildEnvironmentWitness.Record | undefined,
  identities: PluginContentIdentities.Store | undefined,
  projectRoot: string | undefined,
): boolean {
  const { values, local } = resolveGoBuildEnvironment(
    goBinary,
    cwd,
    env,
    filesystem,
    witness,
    identities,
    projectRoot,
  );
  for (const key of GO_BUILD_ENV_KEYS) {
    const value = values.get(key);
    if (value !== undefined && value !== "") {
      hash.update(JSON.stringify([key, value]));
    }
  }
  return local;
}

function resolveGoBuildEnvironment(
  goBinary: string | undefined,
  cwd: string,
  env: NodeJS.ProcessEnv,
  filesystem: SourceBuildFilesystemOperations,
  witness: PluginBuildEnvironmentWitness.Record | undefined,
  identities: PluginContentIdentities.Store | undefined,
  projectRoot: string | undefined,
): { values: Map<string, string>; local: boolean } {
  const values = new Map<string, string>();
  let local = false;
  if (goBinary !== undefined) {
    const compiler = SidecarEnvironment.read(env, "GOROOT")
      ? undefined
      : resolveGoCompiler(env);
    const packageManifest =
      compiler?.binary === goBinary ? compiler.packageManifest : undefined;
    if (packageManifest !== undefined)
      PluginBuildEnvironmentWitness.add(witness, packageManifest);
    const reading = GoEnvironmentReading.read(
      goBinary,
      cwd,
      env,
      GO_BUILD_ENV_KEYS,
      witness,
      identities,
      projectRoot,
    );
    if (
      reading === undefined ||
      typeof reading.values.GOVERSION !== "string" ||
      reading.values.GOVERSION === ""
    )
      PluginBuildEnvironmentWitness.requireToolchainProbe(witness);
    if (reading !== undefined) {
      try {
        for (const key of GO_BUILD_ENV_KEYS) {
          const raw = reading.values[key];
          if (typeof raw === "string" && raw !== "") {
            values.set(
              key,
              normalizeGoBuildEnvValue(
                key,
                raw,
                env,
                filesystem,
                witness,
                identities,
                reading.local ? packageManifest : undefined,
              ),
            );
          }
        }
        local = reading.local;
      } catch {
        // An inferred GOROOT can disappear from the fallback below. Let Go
        // diagnose this build, but never replay the partial digest (#3247).
        PluginBuildEnvironmentWitness.requireToolchainProbe(witness);
      }
    }
  }
  for (const key of GO_BUILD_ENV_KEYS) {
    if (values.has(key)) continue;
    const value = env[key];
    if (value !== undefined && value !== "") {
      values.set(
        key,
        normalizeGoBuildEnvValue(
          key,
          value,
          env,
          filesystem,
          witness,
          identities,
        ),
      );
    }
  }
  return { values, local };
}

function normalizeGoBuildEnvValue(
  key: string,
  value: string,
  env: NodeJS.ProcessEnv,
  filesystem: SourceBuildFilesystemOperations,
  witness: PluginBuildEnvironmentWitness.Record | undefined,
  identities: PluginContentIdentities.Store | undefined,
  packageManifest?: string,
): string {
  if (key === "GOROOT") {
    PluginBuildEnvironmentWitness.add(witness, value);
    PluginBuildEnvironmentWitness.add(witness, path.join(value, "VERSION"));
    if (packageManifest !== undefined) {
      const packaged = packagedGoRootIdentity(
        packageManifest,
        value,
        filesystem,
        witness,
      );
      if (packaged !== undefined) return packaged;
    }
    return resolveGoRootCacheIdentity(value, filesystem, witness, identities);
  }
  if (GO_BUILD_COMMAND_ENV_KEYS.has(key)) {
    return `${value}\0${resolveCommandCacheIdentity(
      value,
      env,
      witness,
      identities,
    )}`;
  }
  return value;
}

/**
 * The content identity of a C toolchain command such as `CC`, split as Go
 * splits it, with every token that names an executable file hashed.
 *
 * Go runs the value as a command and its arguments (`cmd/internal/quoted`), so
 * a launcher such as `ccache gcc` or a wrapper followed by the compiler it
 * delegates to names more than one program the build runs. Hashing only the
 * first token would keep the key when the delegated compiler is replaced. A
 * token that names no executable file, a flag, is part of the command's text,
 * which the key carries beside this identity. A program a launcher finds by its
 * own means, not named in the command, is outside what the command can show.
 */
function resolveCommandCacheIdentity(
  command: string,
  env: NodeJS.ProcessEnv,
  witness: PluginBuildEnvironmentWitness.Record | undefined,
  identities: PluginContentIdentities.Store | undefined,
): string {
  const tokens = splitGoCommand(command);
  if (tokens === null) {
    return `command:unterminated:${command}`;
  }
  const [executable, ...args] = tokens;
  if (executable === undefined) {
    return "command:empty";
  }
  const cwd = process.cwd();
  const identify = (token: string): string | null => {
    const candidate = commandFile(token, env, cwd, witness);
    if (candidate === null) return null;
    const file = resolveRealPath(candidate);
    PluginBuildEnvironmentWitness.add(witness, file);
    // A previously skipped program may have the same bytes as the old
    // non-executable shadow. Separate its binary key from the earlier rule.
    const searched = process.platform !== "win32" && !token.includes("/");
    try {
      const digest = hashExecutable(file, identities, witness);
      return `${searched ? "path-" : ""}sha256:${digest}`;
    } catch {
      return `unreadable:${file}`;
    }
  };
  const launcher = identify(executable);
  if (launcher === null) return `command:missing:${executable}`;
  let identity = `command:${launcher}`;
  args.forEach((arg, index) => {
    const operand = identify(arg);
    if (operand !== null) identity += `;${index + 1}:${operand}`;
  });
  return identity;
}

/**
 * Split a command value the way Go's `cmd/internal/quoted.Split` does:
 * whitespace separates fields, and a field may be wrapped whole in single or
 * double quotes, with nothing unescaped inside. `null` for an unterminated
 * quote, which Go rejects.
 */
function splitGoCommand(command: string): string[] | null {
  const fields: string[] = [];
  let rest = command;
  const space = (char: string | undefined): boolean =>
    char === " " || char === "\t" || char === "\n" || char === "\r";
  while (rest.length !== 0) {
    let start = 0;
    while (start < rest.length && space(rest[start])) start += 1;
    rest = rest.slice(start);
    if (rest.length === 0) break;
    const quote = rest[0];
    if (quote === '"' || quote === "'") {
      const end = rest.indexOf(quote, 1);
      if (end === -1) return null;
      fields.push(rest.slice(1, end));
      rest = rest.slice(end + 1);
      continue;
    }
    let end = 0;
    while (end < rest.length && !space(rest[end])) end += 1;
    fields.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  return fields;
}

function hashExternalGoBuildEnvironment(
  hash: { update(data: string): unknown },
  env: NodeJS.ProcessEnv,
): void {
  for (const key of EXTERNAL_GO_BUILD_ENV_KEYS) {
    const value = env[key];
    if (value !== undefined && value !== "") {
      hash.update(JSON.stringify([key, value]));
    }
  }
}

interface GoRootIdentitySnapshot {
  complete: boolean;
  files: string[];
  topology: string[];
  signature: string;

  /** Whether every file stamp precedes its device's reference. */
  separable: boolean;

  /** The metadata of each file, and whether its own stamps precede it. */
  states: Map<string, PluginContentIdentities.Observation>;
}

interface GoIdentity {
  identity: string;
  signature: string;
}

// GOROOT is usually stable but its selected source/tool payloads contribute to
// every plugin key. Retain only the final aggregate
// identity, guarded by a fresh metadata/topology manifest on every call. A
// changed or incomplete manifest falls through to the record store, then to the
// content. While only the files of the newest tick withhold the aggregate, the
// digests of the others come from their own records (`SdkFileDigests`).
//
// WARNING (#1186, #1722): this map lives only as long as the process. #1186
// stopped at it, so every CLI launch, worker and bundler restart still read the
// whole SDK (3,723 files, 135 MB for the bundled toolchain). The record store
// below is what carries the identity across processes; never drop it in favor
// of this memo alone.
const goRootIdentityCache = createGoToolMemo<GoIdentity>();

function resolveGoRootCacheIdentity(
  goRoot: string,
  filesystem: SourceBuildFilesystemOperations,
  witness: PluginBuildEnvironmentWitness.Record | undefined,
  identities: PluginContentIdentities.Store | undefined,
): string {
  const realpath = (file: string): string => {
    const raw = RuntimeFilesystem.rawRealpath(file);
    return raw === undefined && filesystem.realpath !== undefined
      ? filesystem.realpath(file)
      : RuntimeFilesystem.realpathWitness(raw ?? file);
  };
  // Resolve the root once. A physical byte witness still identifies a raw
  // target, while filesystem operations keep using the reported usable alias.
  // Ordinary subdirectories inherit
  // `path.join(physical, entry.name)` because Dirent distinguishes symlinks and
  // junctions, and symlinked directories pass their already-resolved target so
  // the lookup runs once for the root and once per actual link.
  let rootPhysical: string | undefined;
  const resolved = (() => {
    try {
      rootPhysical = realpath(goRoot);
      return RuntimeFilesystem.rawRealpath(rootPhysical) === undefined
        ? rootPhysical
        : goRoot;
    } catch {
      return goRoot;
    }
  })();
  if (!fs.existsSync(resolved)) {
    return `missing:${goRoot}`;
  }
  const snapshot = collectGoRootIdentitySnapshot(
    resolved,
    witness,
    identities?.references,
    realpath,
    filesystem.readRawFile !== undefined,
    rootPhysical,
    identities?.listings,
  );
  if (!snapshot.complete)
    PluginBuildEnvironmentWitness.refuse(witness, resolved);
  const eligible = snapshot.complete && snapshot.separable;
  if (eligible) {
    const cached = goRootIdentityCache.get(resolved);
    if (cached?.signature === snapshot.signature) {
      return cached.identity;
    }
  }
  const observe = (
    references: ReadonlyMap<bigint, bigint>,
  ): GoRootIdentitySnapshot =>
    collectGoRootIdentitySnapshot(
      resolved,
      undefined,
      references,
      realpath,
      filesystem.readRawFile !== undefined,
    );
  // The settled files, and whether the content of one of them was read here.
  const rows = new Map<string, [signature: string, digest: string]>();
  let learned = false;
  // A disk hit proves the first observation. Reading bytes withdraws that
  // proof until the store observes a matching manifest again (#3337).
  let first = true;
  let proven = false;
  const identity = PluginContentIdentities.digest(
    eligible ? identities : undefined,
    "goroot",
    resolved,
    (references) => {
      const current = first ? snapshot : observe(references);
      first = false;
      proven =
        current.complete &&
        current.separable &&
        current.signature === snapshot.signature;
      return current.complete ? current : undefined;
    },
    () => {
      proven = false;
      const hash = crypto.createHash("sha256");
      hash.update(JSON.stringify(snapshot.topology));
      const known: SdkFileDigests.Rows =
        identities !== undefined && snapshot.complete
          ? SdkFileDigests.read(identities, resolved)
          : new Map();
      for (const file of snapshot.files) {
        const relative = sdkRelative(resolved, file);
        const state = snapshot.states.get(file);
        const settled = state?.separable === true;
        const row = settled ? known.get(relative) : undefined;
        let digest: string;
        if (row !== undefined && row[0] === state?.signature) digest = row[1];
        else {
          const raw = RuntimeFilesystem.rawRealpath(file);
          const contents =
            raw === undefined
              ? filesystem.readFile(file)
              : filesystem.readRawFile?.(raw);
          if (contents === undefined) continue;
          digest = PluginBuildEnvironmentWitness.executableDigest(
            file,
            settled ? undefined : witness,
            contents,
          );
          learned ||= settled;
        }
        if (settled) rows.set(relative, [state.signature, digest]);
        // Equal files give an equal SDK, whether or not one was settled.
        hash.update(JSON.stringify([relative, digest]));
      }
      return `sha256:${hash.digest("hex")}`;
    },
  );
  // One file in the newest tick withholds the aggregate. The other digests
  // are kept under the same proof (samchon/ttsc#4053).
  if (
    identities !== undefined &&
    learned &&
    snapshot.complete &&
    !snapshot.separable
  ) {
    const current = observe(identities.references);
    if (current.complete && current.signature === snapshot.signature)
      SdkFileDigests.write(identities, resolved, rows);
  }
  if (proven) {
    goRootIdentityCache.set(resolved, {
      identity,
      signature: snapshot.signature,
    });
  }
  return identity;
}

function collectGoRootIdentitySnapshot(
  root: string,
  witness: PluginBuildEnvironmentWitness.Record | undefined,
  references: ReadonlyMap<bigint, bigint> | undefined,
  realpath: (file: string) => string,
  canReadRawFiles: boolean,
  rootPhysical?: string,
  listings?: ReadonlySet<bigint>,
): GoRootIdentitySnapshot {
  const out: string[] = [];
  const state = { complete: true };
  const topology: string[] = [];
  const directories: string[] = [];
  walkGoRootIdentity(
    root,
    out,
    directories,
    topology,
    state,
    witness,
    realpath,
    rootPhysical,
    references,
    listings,
  );
  if (out.some((file) => file.includes("\0"))) {
    const names = new Map(out.map((file) => [file, sdkRelative(root, file)]));
    out.sort((left, right) => {
      const a = names.get(left)!;
      const b = names.get(right)!;
      return a < b ? -1 : a > b ? 1 : 0;
    });
  } else out.sort();
  const observed: { file: string; stats: fs.BigIntStats }[] = [];
  for (const file of out)
    try {
      const raw = RuntimeFilesystem.rawRealpath(file);
      if (raw !== undefined && !canReadRawFiles) state.complete = false;
      const stats = fs.statSync(raw ?? file, { bigint: true });
      PluginBuildEnvironmentWitness.add(witness, file, stats);
      observed.push({ file, stats });
    } catch {
      state.complete = false;
    }
  // Every file was observed and none is read yet, so the SDK's own change
  // times can stand in on a device without a minted one (samchon/ttsc#4053).
  const clock =
    references === undefined
      ? new Map<bigint, bigint>()
      : observedClockReferences(
          references,
          observed.map(({ stats }) => stats),
          directories,
        );
  const signature = crypto.createHash("sha256");
  signature.update(JSON.stringify(topology));
  const states = new Map<string, PluginContentIdentities.Observation>();
  let separable = references !== undefined;
  for (const { file, stats } of observed) {
    const current = PluginContentIdentities.statObservation(clock, stats);
    // Another kind of entry took the place of the file since the walk.
    if (current === undefined) {
      state.complete = false;
      continue;
    }
    states.set(file, current);
    separable &&= current.separable;
    signature.update(`${sdkRelative(root, file)}\0${current.signature}\n`);
  }
  return {
    complete: state.complete,
    files: out,
    topology,
    signature: signature.digest("hex"),
    separable,
    states,
  };
}

function walkGoRootIdentity(
  root: string,
  out: string[],
  directories: string[],
  topology: string[],
  state: { complete: boolean },
  witness?: PluginBuildEnvironmentWitness.Record,
  realpath: (file: string) => string = RuntimeFilesystem.realpathWitness,
  rootPhysical?: string,
  references?: ReadonlyMap<bigint, bigint>,
  listings?: ReadonlySet<bigint>,
): void {
  // Go follows SDK junctions and file links. Observe the same target, including
  // link topology, rather than certifying an incomplete ordinary-file tree.
  // A physical directory is expanded once per selection policy; repeated
  // aliases and cycles remain explicit edges without unbounded recursion.
  const pending: Array<{ dir: string; physical?: string }> = [
    { dir: root, physical: rootPhysical },
  ];
  const visited = new Set<string>();
  while (pending.length !== 0) {
    const { dir, physical: knownPhysical } = pending.pop()!;
    const relative = sdkRelative(root, dir);
    let entries: ReturnType<typeof PluginBuildEnvironmentWitness.sdkEntries>;
    let physical: string;
    try {
      physical = knownPhysical ?? realpath(dir);
      const target = sdkRelative(root, physical);
      topology.push(JSON.stringify([relative, target]));
      // The SDK root selects compiler/source regions. Within any selected
      // region, every payload can contribute through imports, embeds or tools.
      // A source alias back to the root therefore needs its broader expansion.
      const policy = relative === "" ? "root" : "selected-subtree";
      const key = JSON.stringify([physical, policy]);
      if (visited.has(key)) continue;
      visited.add(key);
      entries = PluginBuildEnvironmentWitness.sdkEntries(
        dir,
        witness,
        references,
        listings,
      );
      directories.push(dir);
    } catch {
      PluginBuildEnvironmentWitness.add(witness, dir);
      state.complete = false;
      continue;
    }
    for (const entry of entries) {
      const file = sdkJoin(dir, entry.name);
      const rel = sdkRelative(root, file);
      let directory = entry.isDirectory();
      let regular = entry.isFile();
      let entryPhysical: string | undefined = directory
        ? sdkJoin(physical, entry.name)
        : undefined;
      if (entry.isSymbolicLink()) {
        if (
          !shouldHashGoRootPath(rel, true) &&
          !shouldHashGoRootPath(rel, false)
        )
          continue;
        PluginBuildEnvironmentWitness.addLink(witness, file);
        PluginBuildEnvironmentWitness.add(witness, file);
        try {
          const native = RuntimeFilesystem.rawRealpath(file) ?? file;
          const target =
            process.platform === "win32"
              ? fs.readlinkSync(native)
              : sdkPathSpelling(
                  fs.readlinkSync(native, { encoding: "buffer" }),
                );
          topology.push(JSON.stringify([rel, "link", target]));
          const stats = fs.statSync(native, { bigint: true });
          directory = stats.isDirectory();
          regular = stats.isFile();
          const linkTarget = realpath(file);
          entryPhysical = linkTarget;
          topology.push(JSON.stringify([rel, sdkRelative(root, linkTarget)]));
        } catch (error) {
          // A stable dangling target is an observed absence, not unreadable
          // environment state. Go can build packages that do not use it;
          // following-target and link witnesses reject later appearances
          // and retargeting before publication or environment reuse.
          if (isMissingPathError(error))
            topology.push(JSON.stringify([rel, "missing-target"]));
          else state.complete = false;
          continue;
        }
      }
      if (directory && shouldHashGoRootPath(rel, true))
        pending.push({ dir: file, physical: entryPhysical });
      else if (regular && shouldHashGoRootPath(rel, false)) out.push(file);
    }
  }
}

/** Append one native directory entry without replacing undecodable bytes. */
function sdkJoin(parent: string, name: string | Buffer): string {
  const raw = RuntimeFilesystem.rawRealpath(parent);
  if (raw === undefined && typeof name === "string")
    return path.join(parent, name);
  const directory = raw ?? Buffer.from(parent);
  const separator = directory.at(-1) === 0x2f ? "" : "/";
  return RuntimeFilesystem.nativePathWitness(
    Buffer.concat([directory, Buffer.from(separator), Buffer.from(name)]),
  );
}

/** Relative POSIX bytes use a reversible spelling per path component. */
function sdkRelative(root: string, file: string): string {
  const raw = RuntimeFilesystem.rawRealpath(file);
  if (raw === undefined)
    return path.relative(root, file).split(path.sep).join("/");
  return path.posix
    .relative(Buffer.from(root).toString("latin1"), raw.toString("latin1"))
    .split("/")
    .map((component) => sdkPathSpelling(Buffer.from(component, "latin1")))
    .join("/");
}

/** NUL keeps native spellings and framed POSIX byte spellings disjoint. */
function sdkPathSpelling(bytes: Buffer): string {
  const spelling = bytes.toString();
  return Buffer.from(spelling).equals(bytes)
    ? spelling
    : `\0${bytes.toString("base64url")}`;
}

function shouldHashGoRootPath(rel: string, isDir: boolean): boolean {
  const [first, ...below] = rel.split("/");
  return isDir || below.length !== 0
    ? ["bin", "pkg", "src", "lib"].includes(first!)
    : ["VERSION", "go.env"].includes(first!);
}
