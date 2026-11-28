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
 * redirected. A Git worktree or workspace declaration expands a nested
 * project's boundary. The temp path's ancestry also exposes projects outside
 * the invocation directory. An operation that reads several projects can supply
 * their roots together. A temp candidate needs a lossless string spelling.
 *
 * The OS account's home directory, read from the account database rather than
 * from `USERPROFILE` or `HOME`, contains the platform temp directory on
 * Windows, so a marker there does not make the profile a project. The
 * invocation directory bounds placement only when it holds a project marker
 * itself (`invocationRoot`). An unmarked one inside a project is already
 * covered by that project's markers.
 *
 * @evidence contracts/common.md#principled-implementation Both sides are physically resolved. Supplied project roots, a marked invocation directory, their worktree boundaries and project markers along the temp ancestry block placement for every candidate, including the Windows account temp supplied independently of USERPROFILE. Only the OS account home's own markers are exempt.
 * @evidence contracts/common.md#clear-and-simple-design Directory selection is read-only. Each caller owns any required mkdir, payload and cleanup below the returned physical path.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The function never creates a missing TEMP or selects a project directory as a fallback.
 * @evidence contracts/common.md#meaningful-documentation The prose states why ambient TEMP is insufficient, what expands the project boundary, and which markers and roots do not.
 * @evidence contracts/portability.md#os-neutral-implementation Native realpath expands links and junctions. Candidate paths must round-trip through strings, and a raw POSIX project root can still contribute ancestors representable by a string.
 * @evidence contracts/performance.md#efficient-algorithms Bounded candidate and project ancestry walks use filesystem lookups without enumerating directories or reading manifests. Windows account lookup runs only after the ambient candidates are refused. The account home is resolved once per process.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A changed mount or TEMP setting requires a fresh observation.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No filesystem state is created and no resource is retained.
 */
export function systemTempOutsideProject(
  projectRoot: string,
  additionalProjectRoots: readonly string[] = [],
): string {
  for (const candidate of systemTempOutsideProject.candidates(projectRoot, [
    ...additionalProjectRoots,
    ...systemTempOutsideProject.invocationRoot(process.cwd()),
  ]))
    return candidate.directory;
  throw new Error(
    `ttsc: no existing system temporary directory outside ${projectRoot}`,
  );
}

/**
 * Find verified system temp parents in preference order. Each caller owns
 * allocation and can advance past a parent that refuses its write. The current
 * synchronous task's project roots join those passed by the caller.
 *
 * @evidence contracts/common.md#principled-implementation Each temp candidate lies outside supplied project roots and marked project ancestry other than the OS account home. A deterministic writable child additionally excludes a selected project anywhere below that tree. The invocation directory joins as a project only when it holds a marker.
 * @evidence contracts/common.md#clear-and-simple-design Candidate and deterministic-child checks share one marker walk. Callers own native alias validation and allocation of child paths.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing and excluded candidates are skipped without writing, and a qualified parent cannot stand in for child qualification.
 * @evidence contracts/common.md#meaningful-documentation The comments describe preference order, child ownership, and the shared scope boundary.
 * @evidence contracts/portability.md#os-neutral-implementation Lossless native realpath and path-relative checks establish physical parent identity. Child and marker checks use raw POSIX bytes when a selected project lacks a native string spelling. The account home comes from the OS account database on every platform.
 * @evidence contracts/performance.md#efficient-algorithms Bounded candidate lists and ancestor walks use metadata, without enumeration. Later candidates are observed only on demand. A child check walks its ancestors and reobserves nominated roots.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each iteration qualifies the current layout independently.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Traversal-local path sets are released when iteration ends. No handles or directories are acquired.
 */
export namespace systemTempOutsideProject {
  /** Recognize a marker in a native directory listing. */
  export function isProjectMarker(name: string): boolean {
    return PROJECT_MARKERS.includes(
      process.platform === "win32" ? name.toLowerCase() : name,
    );
  }

  /** Yield each verified parent and the spelling supplied by its source. */
  export function* candidates(
    projectRoot: string,
    additionalProjectRoots: readonly string[] = [],
  ): Generator<{ spelling: string; directory: string }> {
    const home = accountHome();
    const roots = new Set<string>();
    for (const input of new Set([
      projectRoot,
      ...additionalProjectRoots,
      ...OwnedSynchronousProcess.additionalProjectRoots(),
    ])) {
      const physical = RuntimeFilesystem.realpathWitness(input);
      const raw = RuntimeFilesystem.rawRealpath(physical);
      let directory = raw === undefined ? physical : stringAncestor(raw);
      if (raw === undefined && path.dirname(directory) !== directory)
        roots.add(directory);
      for (;;) {
        if (
          directory !== home &&
          (fs.existsSync(path.join(directory, ".git")) ||
            fs.existsSync(path.join(directory, "pnpm-workspace.yaml")))
        )
          roots.add(directory);
        const parent = path.dirname(directory);
        if (parent === directory) break;
        directory = parent;
      }
    }
    const seen = new Set<string>();
    for (const candidate of temporaryCandidates()) {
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
      const inside = [...roots].some((root) => {
        const relative = path.relative(root, physical);
        return (
          relative === "" ||
          (!path.isAbsolute(relative) &&
            relative !== ".." &&
            !relative.startsWith(`..${path.sep}`))
        );
      });
      if (inside) continue;
      if (!markedAncestry(physical, home))
        yield { spelling: candidate, directory: physical };
    }
  }

  /**
   * Qualify a deterministic writable tree below a selected temp parent. A
   * project may begin inside that parent, so the parent alone is insufficient.
   * The caller checks that the child's existing components do not follow
   * links.
   */
  export function allowsChild(
    directory: string,
    projectRoots: readonly string[],
  ): boolean {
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

/** Find the first POSIX ancestor a string-addressable candidate could share. */
function stringAncestor(raw: Buffer): string {
  // A representable path cannot descend through a raw component. A higher
  // workspace marker can still place it inside the same checkout.
  let bytes = raw;
  for (;;) {
    bytes = bytes.subarray(0, Math.max(1, bytes.lastIndexOf(0x2f)));
    const spelling = bytes.toString();
    if (Buffer.from(spelling).equals(bytes)) return spelling;
  }
}

function* temporaryCandidates(): Generator<string> {
  yield os.tmpdir();
  if (process.platform !== "win32") {
    yield "/tmp";
    return;
  }
  yield path.join(os.homedir(), "AppData", "Local", "Temp");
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
