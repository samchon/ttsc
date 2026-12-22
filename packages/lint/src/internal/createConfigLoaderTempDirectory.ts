import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OwnedTempDirectory } from "ttsc/internal/owned-temp";
import { systemTempOutsideProject } from "ttsc/internal/system-temp";

import { findNearestNodeModules } from "./findNearestNodeModules";

/**
 * Creates the typed config evaluator below a stable same-volume cache directory
 * when a descriptor load has already opened one. The identity directory exists
 * before descriptor imports are observed, so creating and removing an evaluator
 * below it leaves the project directory's missing-path witness unchanged. A
 * moved, aliased, unwritable, or differently mounted identity directory uses
 * the established loader placement instead. TypeScript-Go needs the generated
 * loader and the lexical config path on one volume (#305), so a TEMP junction
 * cannot override the volume of the canonical loader path. Without a suitable
 * cache, an existing user temp directory outside the config tree is preferred
 * to writing beside the config. A TEMP path in or above the declared project or
 * config directory yields to an existing identity store so observed ancestor
 * metadata remains stable. An independent config evaluation without descriptor
 * input capture may retain a strict external ancestor as its historical system
 * temp. Every system and ambient temp candidate must also lie outside marked
 * project trees, the boundary the shared selector applies (#1888), so a TEMP
 * inside a user's repository never receives evaluator files. The last place is
 * the installation's private `node_modules/.cache/ttsc/temp`. The
 * descriptor-load flag and the ambient temps come from `environment`. No safe
 * same-volume directory is an error. `volume` answers for the drives, so the
 * rules of Windows drives can be decided on every system. The directory names
 * this process, so a later one collects what a killed evaluation left
 * (`OwnedTempDirectory`).
 *
 * @evidence contracts/common.md#principled-implementation Native realpath and the returned canonical child must share the config's lexical volume; a rejected empty child is removed by its physical path. A system temp overlapping a physical project or config ancestor yields to an authoritative identity store, and descriptor-load children retain conservative ancestor handling. Descriptor identities need physical child and config-ancestor checks, and alternate user temp candidates must already exist outside the config tree. System and ambient candidates inside marked project ancestry are refused like the shared selector refuses them.
 * @evidence contracts/common.md#clear-and-simple-design This function owns placement, while the existing canonical creator and nearest-cache selector retain their respective creation and discovery responsibilities.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Selection uses the descriptor's actual cache root and native filesystem identity, and every accepted fallback satisfies the compiler's lexical-volume requirement without returning a mutable junction spelling.
 * @evidence contracts/common.md#meaningful-documentation The comment explains the preexisting cache preference, TEMP junction and ancestor handling, and explicit failure when no usable same-volume directory exists.
 */
export function createConfigLoaderTempDirectory(
  configPath: string,
  systemTemp: string = os.tmpdir(),
  recordRoot: string | undefined = process.env.TTSC_PLUGIN_RECORD_ROOT,
  projectRoot?: string,
  environment: NodeJS.ProcessEnv = process.env,
  volume: createConfigLoaderTempDirectory.IVolume = NATIVE,
): string {
  const prefix = "ttsc-lint-cfg-";
  const configVolume = volume.path.parse(configPath).root;
  if (configVolume === "")
    return createCanonicalTempDirectory(prefix, systemTemp, volume);

  const configDir = volume.path.dirname(configPath);
  const physicalConfigDir = volume.realpath(configDir);
  let physicalProjectRoot: string | undefined = physicalConfigDir;
  if (projectRoot?.trim()) {
    try {
      physicalProjectRoot = volume.realpath(volume.path.resolve(projectRoot));
    } catch {
      physicalProjectRoot = undefined;
    }
  }
  const contains = (ancestor: string, other: string): boolean => {
    const relative = volume.path.relative(ancestor, other);
    return (
      relative === "" ||
      (relative !== ".." &&
        !relative.startsWith(`..${volume.path.sep}`) &&
        !volume.path.isAbsolute(relative))
    );
  };
  const unavailable = (error: unknown): boolean =>
    ["EACCES", "EPERM", "ENOENT", "ENOTDIR", "EROFS"].includes(
      (error as NodeJS.ErrnoException).code ?? "",
    );
  let physicalSystemTemp: string | undefined;
  try {
    physicalSystemTemp = volume.realpath(systemTemp);
  } catch {
    // An unavailable system temp can be replaced by an existing safe owner.
  }
  const createOnConfigVolume = (parent: string): string | undefined => {
    let directory: string;
    try {
      directory = createCanonicalTempDirectory(prefix, parent, volume);
    } catch (error) {
      if (unavailable(error)) return undefined;
      throw error;
    }
    if (
      volume.path.parse(directory).root.toLowerCase() ===
      configVolume.toLowerCase()
    ) {
      return directory;
    }
    volume.remove(directory);
    return undefined;
  };
  const systemTempOnConfigVolume =
    physicalSystemTemp !== undefined &&
    volume.path.parse(physicalSystemTemp).root.toLowerCase() ===
      configVolume.toLowerCase();
  const systemTempInsideProjectOrConfig =
    physicalSystemTemp !== undefined &&
    (physicalProjectRoot === undefined ||
      contains(physicalProjectRoot, physicalSystemTemp) ||
      contains(physicalConfigDir, physicalSystemTemp));
  const systemTempExternalAncestor =
    physicalSystemTemp !== undefined &&
    !systemTempInsideProjectOrConfig &&
    ((physicalProjectRoot !== undefined &&
      contains(physicalSystemTemp, physicalProjectRoot)) ||
      contains(physicalSystemTemp, physicalConfigDir));
  let systemTempOutsideProjects: boolean | undefined;
  const systemTempQualifies = (): boolean =>
    (systemTempOutsideProjects ??=
      physicalSystemTemp !== undefined &&
      volume.outsideProjectTrees(physicalSystemTemp));
  const independentEvaluation = environment.TTSC_PLUGIN_DESCRIPTOR_LOAD !== "1";
  if (
    systemTempOnConfigVolume &&
    !systemTempInsideProjectOrConfig &&
    !systemTempExternalAncestor &&
    systemTempQualifies()
  ) {
    const directory = createOnConfigVolume(systemTemp);
    if (directory !== undefined) return directory;
  }

  let preferred: string | undefined;
  if (recordRoot && volume.path.isAbsolute(recordRoot)) {
    try {
      const physicalRoot = volume.realpath(recordRoot);
      const identityPath = volume.path.join(recordRoot, "identities");
      const physicalIdentity = volume.realpath(identityPath);
      if (
        volume.isDirectory(identityPath) &&
        volume.path.dirname(physicalIdentity) === physicalRoot &&
        volume.path.parse(physicalIdentity).root.toLowerCase() ===
          configVolume.toLowerCase() &&
        !contains(physicalIdentity, physicalConfigDir)
      ) {
        preferred = physicalIdentity;
      }
    } catch {
      // The optional cache placement is unavailable; keep the established one.
    }
  }
  if (preferred !== undefined) {
    const directory = createOnConfigVolume(preferred);
    if (directory !== undefined) return directory;
  }
  if (
    independentEvaluation &&
    systemTempOnConfigVolume &&
    systemTempExternalAncestor &&
    !recordRoot &&
    systemTempQualifies()
  ) {
    const directory = createOnConfigVolume(systemTemp);
    if (directory !== undefined) return directory;
  }

  const ambient = [
    environment.TMPDIR,
    environment.TMP,
    environment.TEMP,
    environment.LOCALAPPDATA
      ? volume.path.join(environment.LOCALAPPDATA, "Temp")
      : undefined,
  ];
  const seen = new Set<string>();
  for (const candidate of ambient) {
    if (!candidate || !volume.path.isAbsolute(candidate)) continue;
    let physical: string;
    try {
      physical = volume.realpath(candidate);
      if (!volume.isDirectory(physical)) continue;
    } catch {
      continue;
    }
    if (seen.has(physical)) continue;
    seen.add(physical);
    if (
      volume.path.parse(physical).root.toLowerCase() !==
      configVolume.toLowerCase()
    )
      continue;
    if (
      contains(physical, physicalConfigDir) ||
      contains(physicalConfigDir, physical) ||
      (physicalProjectRoot !== undefined &&
        contains(physicalProjectRoot, physical)) ||
      !volume.outsideProjectTrees(physical)
    ) {
      continue;
    }
    const directory = createOnConfigVolume(physical);
    if (directory !== undefined) return directory;
  }
  const cache = loaderTempBase(configPath, volume);
  if (cache !== undefined) {
    const directory = createOnConfigVolume(cache);
    if (directory !== undefined) return directory;
  }
  if (
    independentEvaluation &&
    systemTempOnConfigVolume &&
    systemTempExternalAncestor &&
    recordRoot &&
    systemTempQualifies()
  ) {
    const directory = createOnConfigVolume(systemTemp);
    if (directory !== undefined) return directory;
  }
  throw new Error(
    `@ttsc/lint: no writable temporary directory on ${configVolume} for config ${configPath}; set TEMP, TMP, or TMPDIR to an existing directory on that drive or enable a same-drive ttsc cache`,
  );
}

/**
 * The private `node_modules/.cache/ttsc/temp` of the nearest installation on
 * the config's volume, created where it is missing. It is the directory
 * `systemTempOutsideProject.installationTemp` and the Go host select, so any of
 * their creators collects what a killed evaluation left. A linked, misnamed or
 * non-directory component refuses the installation.
 */
function loaderTempBase(
  configPath: string,
  volume: createConfigLoaderTempDirectory.IVolume,
): string | undefined {
  const configRoot = volume.path.parse(configPath).root;
  const nodeModules = findNearestNodeModules(
    volume.path.dirname(configPath),
    volume,
  );
  if (!nodeModules) return undefined;
  try {
    const physical = volume.realpath(nodeModules);
    if (
      volume.path.basename(physical) !== "node_modules" ||
      volume.path.parse(physical).root.toLowerCase() !==
        configRoot.toLowerCase()
    )
      return undefined;
    let base = physical;
    for (const name of [".cache", "ttsc", "temp"]) {
      base = volume.path.join(base, name);
      try {
        volume.create(base, name === "temp" ? 0o700 : 0o755);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      if (!volume.isDirectory(base) || volume.realpath(base) !== base)
        return undefined;
    }
    return base;
  } catch {
    return undefined;
  }
}

/** Create evaluator storage beneath a frozen physical parent. */
function createCanonicalTempDirectory(
  prefix: string,
  parent: string,
  volume: createConfigLoaderTempDirectory.IVolume,
): string {
  const physicalParent = volume.realpath(parent);
  if (!volume.isDirectory(physicalParent)) {
    throw new Error(
      `@ttsc/lint: temporary directory parent is not a directory: ${physicalParent}`,
    );
  }
  const directory = volume.createUnique(
    volume.path.join(physicalParent, prefix),
  );
  if (!volume.isDirectory(directory)) {
    throw new Error(
      `@ttsc/lint: temporary directory postflight is not a directory: ${directory}`,
    );
  }
  const physicalDirectory = volume.realpath(directory);
  if (volume.path.dirname(physicalDirectory) !== physicalParent) {
    throw new Error(
      `@ttsc/lint: temporary directory escaped its physical parent: ${physicalDirectory}`,
    );
  }
  return physicalDirectory;
}

/**
 * The volumes the allocator chooses between.
 *
 * @evidence contracts/common.md#principled-implementation Every question whose answer decides a candidate is a member, so another system's volumes can be judged by the same rules.
 * @evidence contracts/common.md#clear-and-simple-design The namespace holds the one contract between the allocator and a volume.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The members state filesystem facts; none carries a chosen location.
 * @evidence contracts/common.md#meaningful-documentation Each member states its answer for a link, a missing location or an existing entry where these differ.
 */
export namespace createConfigLoaderTempDirectory {
  /** What the allocator asks of the volumes it chooses between. */
  export interface IVolume {
    /** The path rules of the system the volumes belong to. */
    path: typeof path;
    /** The physical path. Throws with the system's code when it has none. */
    realpath: (location: string) => string;
    /** Whether the entry itself is a directory. A link to one is not. */
    isDirectory: (location: string) => boolean;
    /** Whether the location leads to a directory. A missing one does not. */
    leadsToDirectory: (location: string) => boolean;
    /** Create one directory. Throws `EEXIST` for an existing entry. */
    create: (location: string, mode: number) => void;
    /** Create a directory under a name of its own and return its path. */
    createUnique: (prefix: string) => string;
    /** Remove an empty directory. */
    remove: (location: string) => void;
    /** Whether no marked project tree holds the directory. */
    outsideProjectTrees: (directory: string) => boolean;
  }
}

const NATIVE: createConfigLoaderTempDirectory.IVolume = {
  path,
  realpath: (location) => fs.realpathSync.native(location),
  isDirectory: (location) => fs.lstatSync(location).isDirectory(),
  leadsToDirectory: findNearestNodeModules.leadsToDirectory,
  create: (location, mode) => {
    fs.mkdirSync(location, { mode });
  },
  createUnique: (prefix) =>
    OwnedTempDirectory.create(path.basename(prefix), path.dirname(prefix)),
  remove: (location) => fs.rmdirSync(location),
  outsideProjectTrees: (directory) =>
    systemTempOutsideProject.outsideProjectTrees(directory),
};
