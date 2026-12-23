import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeFilesystem } from "../launcher/internal/runtime/RuntimeFilesystem";
import { isPathWithin } from "../plugin/internal/source/isPathWithin";
import { OwnedSynchronousProcess } from "./OwnedSynchronousProcess";

/**
 * Select an existing system temporary directory outside the current project. An
 * ambient TEMP can be a missing or redirected project path. Resolve both sides
 * before allocation and fall back to an existing platform temp directory. On
 * Windows the account profile still supplies a candidate when USERPROFILE was
 * redirected. The temp path's ancestry exposes every marked project around it:
 * the Git worktree or workspace of a nested project, and projects outside the
 * invocation directory. An operation that reads several projects can supply
 * their roots together. A temp candidate needs a lossless string spelling.
 *
 * The OS account's home directory, read from the account database rather than
 * from `USERPROFILE` or `HOME`, contains the platform temp directory on
 * Windows, so a marker there does not make the profile a project. The
 * invocation directory bounds placement only when it holds a project marker
 * itself (`invocationRoot`). An unmarked one inside a project is already
 * covered by that project's markers.
 *
 * When no system directory qualifies, the project's private
 * `node_modules/.cache/ttsc/temp` is returned (`installationTemp`), so every
 * owner of private state shares one placement policy instead of failing or
 * turning its state off. The call throws only when that is unavailable too.
 *
 * @param projectRoot Project whose tree the directory must not lie in.
 * @param additionalProjectRoots Other project trees to stay outside of.
 * @param temporaries The system temporary directories to consider, in order;
 *   those of this process and platform by default.
 * @evidence contracts/common.md#principled-implementation Both sides are physically resolved. Supplied project roots, a marked invocation directory and project markers along the temp ancestry, worktree and workspace boundaries included, block placement for every candidate, including the Windows account temp supplied independently of USERPROFILE. Only the OS account home's own markers are exempt. The ignored installation cache is the one project location the #1888 policy admits.
 * @evidence contracts/common.md#clear-and-simple-design One selector serves every owner of private state, with the installation directory as its last candidate. Each caller owns any required mkdir, payload and cleanup below the returned physical path.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The function never creates a missing TEMP. The only directory inside a project it returns is the physically verified private directory below `node_modules`.
 * @evidence contracts/common.md#meaningful-documentation The prose states why ambient TEMP is insufficient, what expands the project boundary, which markers and roots do not, and the installation fallback.
 * @evidence contracts/portability.md#os-neutral-implementation Native realpath expands links and junctions. Candidate paths must round-trip through strings, so a raw POSIX project root contains none of them.
 * @evidence contracts/performance.md#efficient-algorithms Each supplied root costs one realpath, and only the ancestry of a candidate is searched for markers, without enumerating directories or reading manifests. Windows account lookup runs only after the ambient candidates are refused. The account home is resolved once per process.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A changed mount or TEMP setting requires a fresh observation.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the installation fallback creates directories, and only after every system candidate was refused. No handle is retained.
 */
export function systemTempOutsideProject(
  projectRoot: string,
  additionalProjectRoots: readonly string[] = [],
  temporaries?: Iterable<string>,
): string {
  for (const candidate of systemTempOutsideProject.candidates(
    projectRoot,
    [
      ...additionalProjectRoots,
      ...systemTempOutsideProject.invocationRoot(process.cwd()),
    ],
    temporaries,
  ))
    return candidate.directory;
  throw new Error(
    `ttsc: no existing system temporary directory outside ${projectRoot}`,
  );
}

/**
 * Find verified system temp parents in preference order. Each caller owns
 * allocation and can advance past a parent that refuses its write. The current
 * synchronous task's project roots join those passed by the caller. The
 * project's installation directory comes last, and a deterministic child below
 * it qualifies.
 *
 * @evidence contracts/common.md#principled-implementation Each temp candidate lies outside supplied project roots and marked project ancestry other than the OS account home. A deterministic writable child additionally excludes a selected project anywhere below that tree. The invocation directory joins as a project only when it holds a marker.
 * @evidence contracts/common.md#clear-and-simple-design Candidate and deterministic-child checks share one marker walk. Callers own native alias validation and allocation of child paths.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing and excluded system candidates are skipped without writing, and a qualified parent cannot stand in for child qualification. Only the installation directory is created, after every system candidate.
 * @evidence contracts/common.md#meaningful-documentation The comments describe preference order, child ownership, and the shared scope boundary.
 * @evidence contracts/portability.md#os-neutral-implementation Lossless native realpath and path-relative checks establish physical parent identity. Child and marker checks use raw POSIX bytes when a selected project lacks a native string spelling. The account home comes from the OS account database on every platform.
 * @evidence contracts/performance.md#efficient-algorithms Bounded candidate lists and the walk above each candidate use metadata, without enumeration, and the number of project roots adds no walk. Later candidates are observed only on demand. A child check walks its ancestors and reobserves nominated roots.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each iteration qualifies the current layout independently.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Traversal-local path sets are released when iteration ends. No handle is acquired, and the installation directory persists as ignored project cache.
 */
export namespace systemTempOutsideProject {
  /** Recognize a marker in a native directory listing. */
  export function isProjectMarker(name: string): boolean {
    return PROJECT_MARKERS.includes(
      process.platform === "win32" ? name.toLowerCase() : name,
    );
  }

  /**
   * Yield each verified parent and the spelling supplied by its source, the
   * installation's private directory last.
   *
   * @param projectRoot Project whose tree no candidate may lie in.
   * @param additionalProjectRoots Other project trees to stay outside of.
   * @param temporaries The system temporary directories to consider, in order;
   *   those of this process and platform by default.
   */
  export function* candidates(
    projectRoot: string,
    additionalProjectRoots: readonly string[] = [],
    temporaries: Iterable<string> = temporaryCandidates(),
  ): Generator<{ spelling: string; directory: string }> {
    yield* systemCandidates(projectRoot, additionalProjectRoots, temporaries);
    const own = installationTemp(projectRoot);
    if (own !== undefined) yield { spelling: own, directory: own };
  }

  /**
   * The {@link candidates} the system supplies, without the installation's
   * directory. Asking for that one creates it.
   */
  export function* systemCandidates(
    projectRoot: string,
    additionalProjectRoots: readonly string[] = [],
    temporaries: Iterable<string> = temporaryCandidates(),
  ): Generator<{ spelling: string; directory: string }> {
    const home = accountHome();
    const roots = new Set<string>();
    for (const input of new Set([
      projectRoot,
      ...additionalProjectRoots,
      ...OwnedSynchronousProcess.additionalProjectRoots(),
    ])) {
      const physical = RuntimeFilesystem.realpathWitness(input);
      // A marked directory above this root matters only to a candidate inside
      // it, whose own ancestry `markedAncestry` reads below. Looking for it here
      // repeats that for every root, and a plugin build has dozens (#2770).
      // A root without a string spelling contains no candidate.
      if (
        RuntimeFilesystem.rawRealpath(physical) === undefined &&
        path.dirname(physical) !== physical
      )
        roots.add(physical);
    }
    const seen = new Set<string>();
    for (const candidate of temporaries) {
      if (!path.isAbsolute(candidate) || seen.has(candidate)) continue;
      seen.add(candidate);
      let physical: string;
      try {
        physical = RuntimeFilesystem.realpathWitness(candidate);
        if (physical.includes("\0") || !fs.lstatSync(physical).isDirectory())
          continue;
      } catch {
        continue;
      }
      if ([...roots].some((root) => isPathWithin(physical, root))) continue;
      if (!markedAncestry(physical, home))
        yield { spelling: candidate, directory: physical };
    }
  }

  /**
   * The temporary directories this process's environment names: its own, and on
   * Windows the profile's. The other candidates, POSIX `/tmp` and the profile
   * of the account database, ignore a redirected environment. They are for an
   * owner that must have a directory, not for one that could do without.
   *
   * @param platform The system whose places are named; the host by default.
   */
  export function environmentTemporaries(
    platform: NodeJS.Platform = process.platform,
  ): string[] {
    return platform === "win32"
      ? [os.tmpdir(), path.join(os.homedir(), "AppData", "Local", "Temp")]
      : [os.tmpdir()];
  }

  /**
   * Return the project's private directory `node_modules/.cache/ttsc/temp`
   * below the nearest physical installation above the project root, creating
   * missing components, or `undefined` when no installation can hold it.
   * Project discovery and file watchers already skip `node_modules`, so it is
   * the one place inside a project that may hold ttsc's private state (#1888).
   * {@link candidates} yields it after every system candidate. A linked,
   * misnamed or non-directory component refuses the location.
   */
  export function installationTemp(projectRoot: string): string | undefined {
    const modules = nearestInstallation(projectRoot);
    return modules === undefined ? undefined : admitInstallationTemp(modules);
  }

  /**
   * Return the {@link installationTemp} that exists already, without creating
   * any of it, or `undefined`. A cleanup looks there and must leave nothing
   * new.
   */
  export function presentInstallationTemp(
    projectRoot: string,
  ): string | undefined {
    const modules = nearestInstallation(projectRoot);
    if (modules === undefined) return undefined;
    let directory: string;
    try {
      directory = path.join(
        RuntimeFilesystem.realpathWitness(modules),
        ...INSTALLATION_TEMP,
      );
    } catch {
      return undefined;
    }
    return withinInstallationTemp(directory) ? directory : undefined;
  }

  /**
   * Qualify a deterministic writable tree below a selected temp parent. A
   * project may begin inside that parent, so the parent alone is insufficient.
   * The caller checks that the child's existing components do not follow links.
   * A tree inside a project's {@link installationTemp} is private by
   * construction and qualifies.
   */
  export function allowsChild(
    directory: string,
    projectRoots: readonly string[],
  ): boolean {
    if (withinInstallationTemp(directory)) return true;
    if (markedAncestry(directory, accountHome())) return false;
    for (const root of new Set([
      ...projectRoots,
      ...OwnedSynchronousProcess.additionalProjectRoots(),
    ])) {
      const project = RuntimeFilesystem.realpathWitness(root);
      const bytes = RuntimeFilesystem.rawRealpath(project);
      if (bytes !== undefined) {
        const prefix = Buffer.from(directory + path.sep);
        if (bytes.subarray(0, prefix.length).equals(prefix)) return false;
      } else if (
        path.dirname(project) !== project &&
        (isPathWithin(directory, project) || isPathWithin(project, directory))
      ) {
        return false;
      }
    }
    return true;
  }

  /**
   * Whether a prospective path lies inside an existing installation's private
   * directory ({@link installationTemp}) whose physical spelling is the path's
   * own, so no component above it is a link. A caller with its own project
   * containment check admits this one private directory inside a project.
   */
  export function withinInstallationTemp(directory: string): boolean {
    for (let current = directory; ; current = path.dirname(current)) {
      const owner = path.dirname(path.dirname(path.dirname(current)));
      if (
        path.basename(current) === "temp" &&
        path.basename(path.dirname(current)) === "ttsc" &&
        path.basename(path.dirname(path.dirname(current))) === ".cache" &&
        isInstallationName(path.basename(owner))
      ) {
        try {
          return (
            fs.lstatSync(current).isDirectory() &&
            RuntimeFilesystem.realpathWitness(current) === current
          );
        } catch {
          return false;
        }
      }
      if (path.dirname(current) === current) return false;
    }
  }

  /**
   * Return the invocation directory as a project root when it holds a project
   * marker, and nothing otherwise. A shell started in the home directory, or
   * any unmarked parent of TEMP, is not a project the operation reads. Callers
   * add it this way wherever the invoking directory bounds private storage.
   */
  export function invocationRoot(directory: string): string[] {
    let physical: string;
    try {
      physical = RuntimeFilesystem.realpathWitness(directory);
    } catch {
      return [directory];
    }
    return holdsProjectMarker(physical, RuntimeFilesystem.rawRealpath(physical))
      ? [directory]
      : [];
  }

  /**
   * Whether a directory lies outside every marked project tree: no project
   * marker at it or an ancestor, except the OS account home's own. A caller
   * with its own candidate order applies the same boundary {@link candidates}
   * applies to every system temp parent.
   */
  export function outsideProjectTrees(directory: string): boolean {
    return !markedAncestry(directory, accountHome());
  }

  /**
   * Report whether a project marker lies at `start` or one of its ancestors,
   * other than at `exempt`, the OS account's home directory, whose markers do
   * not make the profile a project.
   */
  export function markedAncestry(
    start: string,
    exempt: string | undefined,
  ): boolean {
    for (let directory = start; ; directory = path.dirname(directory)) {
      if (directory !== exempt && holdsProjectMarker(directory, undefined))
        return true;
      if (path.dirname(directory) === directory) return false;
    }
  }
}

/** The components below an installation that form its private directory. */
const INSTALLATION_TEMP = [".cache", "ttsc", "temp"];

/** Whether a native name is `node_modules` under the platform's case rule. */
function isInstallationName(name: string): boolean {
  return (
    (process.platform === "win32" ? name.toLowerCase() : name) ===
    "node_modules"
  );
}

/** The `node_modules` directory at or nearest above a project's physical root. */
function nearestInstallation(projectRoot: string): string | undefined {
  let directory: string;
  try {
    directory = RuntimeFilesystem.realpathWitness(projectRoot);
  } catch {
    return undefined;
  }
  if (directory.includes("\0")) return undefined;
  for (;;) {
    const modules = path.join(directory, "node_modules");
    try {
      if (fs.statSync(modules).isDirectory()) return modules;
    } catch {
      // An absent installation leaves the search to the next ancestor.
    }
    const parent = path.dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

/** Create and verify the private directory below one physical installation. */
function admitInstallationTemp(modules: string): string | undefined {
  try {
    let current = RuntimeFilesystem.realpathWitness(modules);
    if (current.includes("\0") || !isInstallationName(path.basename(current)))
      return undefined;
    for (const name of INSTALLATION_TEMP) {
      current = path.join(current, name);
      try {
        fs.mkdirSync(current, { mode: name === "temp" ? 0o700 : 0o755 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST")
          return undefined;
      }
      if (
        !fs.lstatSync(current).isDirectory() ||
        RuntimeFilesystem.realpathWitness(current) !== current
      )
        return undefined;
    }
    return current;
  } catch {
    return undefined;
  }
}

/**
 * Whether a directory itself holds a project marker. A POSIX directory without
 * a string spelling is probed through its raw bytes.
 */
function holdsProjectMarker(
  directory: string,
  raw: Buffer | undefined,
): boolean {
  return PROJECT_MARKERS.some((marker) =>
    fs.existsSync(
      raw === undefined
        ? path.join(directory, marker)
        : Buffer.concat([raw, Buffer.from("/" + marker)]),
    ),
  );
}

let home: { value: string | undefined } | undefined;

/** The OS account's physical home directory, read once per process. */
function accountHome(): string | undefined {
  if (home === undefined) {
    let value: string | undefined;
    try {
      const lexical = os.userInfo().homedir;
      value = path.isAbsolute(lexical)
        ? RuntimeFilesystem.realpathWitness(lexical)
        : undefined;
    } catch {
      // A process without an accessible account entry exempts no directory.
    }
    home = { value };
  }
  return home.value;
}

function* temporaryCandidates(): Generator<string> {
  yield* systemTempOutsideProject.environmentTemporaries();
  if (process.platform !== "win32") {
    yield "/tmp";
    return;
  }
  try {
    yield path.join(os.userInfo().homedir, "AppData", "Local", "Temp");
  } catch {
    // Windows may have no accessible account profile for this process.
  }
}

const PROJECT_MARKERS = [
  ".git",
  "pnpm-workspace.yaml",
  "tsconfig.json",
  "jsconfig.json",
  "package.json",
  "go.mod",
  "go.work",
];
