import crypto from "node:crypto";
import fs from "node:fs";

import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import { resolvePhysicalProjectPath } from "./resolvePhysicalProjectPath";

/**
 * Every file the options of `project` come from, by content: each config of its
 * chain, each candidate its `extends` could select, and where the files of an
 * extended package lead.
 *
 * A chain with a config named through a link anywhere in its path, and one
 * whose package lookup Node decided, cannot be listed so. A package the
 * compiler's own rule selected is looked up again by each reading, and stands
 * by where its files lead (samchon/ttsc#2602).
 *
 * The places a search looked in before it found `config` are left out: the
 * options are those of the config, whichever way a run came to it, and each
 * run searches anew (samchon/ttsc#2618).
 *
 * WARNING: `project` names the files and this reads their text later. Only two
 * equal answers, the second from a config read again, prove that the listed
 * files and their text belong together.
 *
 * @param config The config as the compiler is told of it.
 * @param project The same config, parsed.
 * @returns The contents, or undefined when they cannot be named.
 * @throws When a listed file cannot be read.
 * @evidence contracts/common.md#principled-implementation The config reader names the chain and its candidates; a chain it cannot prove complete and a linked file have no answer.
 * @evidence contracts/common.md#clear-and-simple-design One listing serves every stored compiler answer about a config; its owners add what else their answer depends on.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Contents are digests of the current bytes, never times or sizes.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state what has no answer and how two readings prove one.
 * @evidence contracts/portability.md#os-neutral-implementation Native metadata and physical path comparison through the shared resolver.
 * @evidence contracts/performance.md#efficient-algorithms Each listed file is read and hashed once.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call observes the current files; the owner of a stored answer decides its reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function configTextPremises(
  config: string,
  project: ITtscParsedProjectConfig,
):
  | { files: [string, string | null][]; packages: [string, string][] }
  | undefined {
  const packaged = project.configPackageInputs;
  if (project.configInputsComplete !== true || packaged === undefined)
    return undefined;
  const files: [string, string | null][] = [];
  for (const file of new Set([
    config,
    ...project.configInputs!.filter(
      (file) =>
        !packaged.has(file) && !project.configSelectionInputs?.has(file),
    ),
    ...project.configPaths,
  ])) {
    const text = inputText(file);
    if (text === undefined) return undefined;
    files.push([file, text]);
  }
  const packages: [string, string][] = [];
  for (const [file, kind] of packaged)
    if (kind === "read")
      packages.push([file, resolvePhysicalProjectPath(file, "extended config")]);
  return { files, packages };
}

/**
 * The digest of a config input, `"directory"` for a directory, null when
 * nothing is there, or undefined for a file reached through a link. A link's
 * target can move unseen, and below a linked directory the config reader and
 * the compiler resolve `..` in different trees (samchon/ttsc#2557).
 */
function inputText(file: string): string | null | undefined {
  const stats = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stats === undefined) return null;
  if (stats.isSymbolicLink()) return undefined;
  if (stats.isDirectory()) return "directory";
  if (resolvePhysicalProjectPath(file, "extended config") !== file)
    return undefined;
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}
