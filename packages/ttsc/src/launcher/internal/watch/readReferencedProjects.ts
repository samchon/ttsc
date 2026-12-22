import path from "node:path";

import { readJsoncFile } from "../../../compiler/internal/project/readJsoncFile";
import { readProjectConfig } from "../../../compiler/internal/project/readProjectConfig";
import type { ProjectInputPathIdentityContext } from "../../../internal/pathIdentity/ProjectInputPathIdentityContext";
import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import { WatchPaths } from "./WatchPaths";

/**
 * Read a project and every one it references, directly or through another, in
 * the order they are found.
 *
 * Every build's report resolves the projects again, and the projects of a
 * workspace refer to the same few others, so each is read once
 * (samchon/ttsc#2484). An entry of `references` without a usable path names
 * nothing; the compiler reports it.
 *
 * @param root The project as it was already read.
 * @param identities Tells two spellings of one config apart from two configs.
 * @param read Reads one project; its configuration files by default.
 * @evidence contracts/common.md#principled-implementation References come from the parsed bytes each project was read from, and a config that cannot be read throws.
 * @evidence contracts/common.md#clear-and-simple-design One queue visits the projects; the reading itself is a parameter with a native default.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Cycles end by identity, not by a depth limit.
 * @evidence contracts/common.md#meaningful-documentation The prose states the order, the single reading and what an unusable entry does.
 * @evidence contracts/portability.md#os-neutral-implementation Native path functions resolve each reference from its config, and the caller's identities compare them.
 * @evidence contracts/performance.md#efficient-algorithms One visit per reference and one reading per project.
 * @evidence contracts/performance.md#reuse-equivalent-work A project several others reference is read once per call.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The projects belong to the caller; nothing else is kept.
 */
export function readReferencedProjects(
  root: ITtscParsedProjectConfig,
  identities: ProjectInputPathIdentityContext,
  read: typeof readProjectConfig = readProjectConfig,
): ITtscParsedProjectConfig[] {
  const projects: ITtscParsedProjectConfig[] = [];
  const queue = [root];
  const seen = new Set<string>();
  const known = new Set<string>();
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const project = queue[cursor]!;
    const key = WatchPaths.pathKey(project.path, identities);
    if (seen.has(key)) continue;
    seen.add(key);
    projects.push(project);
    for (const reference of referencesOf(project)) {
      if (known.has(reference)) continue;
      known.add(reference);
      queue.push(
        read({ cwd: path.dirname(project.path), tsconfig: reference }),
      );
    }
  }
  return projects;
}

function referencesOf(project: ITtscParsedProjectConfig): string[] {
  const parsed: Readonly<Record<string, unknown>> =
    project.configFiles?.get(project.path) ?? readJsoncFile(project.path);
  const { references } = parsed;
  if (!Array.isArray(references)) return [];
  const base = path.dirname(project.path);
  return references.flatMap((reference: unknown) => {
    const location =
      typeof reference === "object" && reference !== null
        ? (reference as { path?: unknown }).path
        : undefined;
    return typeof location === "string" && location.length !== 0
      ? [path.resolve(base, location)]
      : [];
  });
}
