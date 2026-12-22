import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { createFilesystemPathIdentityContext } from "../../../internal/pathIdentity/createFilesystemPathIdentityContext";
import { runtimeExecutableIdentity } from "../../../internal/runtimeExecutableIdentity";
import type { PluginContentIdentities } from "../../../plugin/internal/source/PluginContentIdentities";
import { PluginLoadAnswers } from "../../../plugin/internal/source/PluginLoadAnswers";
import { CompilerRootNames } from "../build/CompilerRootNames";
import { compilerIncludeDirectories } from "../input/compilerIncludeDirectories";
import { walkCompilerDirectories } from "../input/walkCompilerDirectories";
import { outputText } from "../outputText";
import { resolveTsgo } from "../resolveTsgo";
import { spawnNative } from "../spawnNative";
import { readProjectConfig } from "./readProjectConfig";
import { resolvePhysicalProjectPath } from "./resolvePhysicalProjectPath";

/**
 * The root files a config selects, as the compiler itself reports them.
 *
 * Membership of a file in a project is the compiler's answer, not a
 * reimplementation of `files`, `include` and `exclude` matching: `--showConfig`
 * lists the root files a config expands to, and each is compared with the file
 * by filesystem identity. An invocation that fails or prints no list answers
 * nothing, so it is never read as a project that owns nothing.
 *
 * @evidence contracts/common.md#principled-implementation The compiler's own showConfig expansion decides membership; identity comparison follows the shared filesystem identity context.
 * @evidence contracts/common.md#clear-and-simple-design One expansion and one membership question share the root-list record.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No include approximation: a failed expansion is reported incomplete rather than empty.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state where membership comes from and what a failure answers.
 * @evidence contracts/portability.md#os-neutral-implementation resolveTsgo and spawnNative own executable selection and arguments; listed spellings resolve against the config directory with node:path and compare by native identity.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups the operations; each states its cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Callers own how long an expansion is kept.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The namespace retains nothing.
 */
export namespace ProjectRootFiles {
  /**
   * One compiler root-list observation and its wall-clock start time.
   *
   * @evidence contracts/common.md#principled-implementation The set holds the compiler's own spellings resolved against the config directory, and the start time bounds the one creation retry.
   * @evidence contracts/common.md#clear-and-simple-design The files, when they were asked for, whether the compiler answered, and the identities of the files and the config once asked for.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An incomplete observation is marked rather than shown as an empty project.
   * @evidence contracts/common.md#meaningful-documentation Member comments state each meaning.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The record performs no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The record runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The record computes nothing.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Its holder decides how long the set is kept.
   */
  export interface IRoots {
    /** Absolute paths, as the compiler listed them. */
    files: ReadonlySet<string>;

    /** `Date.now()` just before the compiler or the store was asked. */
    takenAt: number;

    /** Whether the compiler printed a root list. */
    complete: boolean;

    /**
     * Identity keys of {@link files}, resolved by the first question an exact
     * spelling does not answer and kept as long as the expansion.
     */
    physical?: ReadonlySet<string>;

    /** Identity key of the config, from the lookup that keeps the expansion. */
    identity?: string;

    /** Metadata of the config before the expansion, from the same lookup. */
    signature?: string;
  }

  /**
   * The root files `config` expands to: the answer `store` holds for the same
   * inputs, or the compiler's own.
   *
   * WARNING (samchon/ttsc#2455): a stored answer stands only for the inputs
   * {@link premises} names. A run that cannot name all of them asks the
   * compiler, and an answer is stored only when they were equal before and
   * after the compiler read them.
   *
   * @param config The config file.
   * @param binary An explicit compiler executable.
   * @param env The compiler's environment.
   * @param store The record store of the run, if it has one.
   * @returns The observation; incomplete when the compiler could not answer.
   * @evidence contracts/common.md#principled-implementation One `--showConfig` of the config itself, or its stored answer under equal inputs; only string file entries become paths.
   * @evidence contracts/common.md#clear-and-simple-design Selection, lookup, invocation and decoding in one synchronous step.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed invocation or malformed output yields an incomplete observation, which is never stored.
   * @evidence contracts/common.md#meaningful-documentation Parameters and result are stated, and the warning says what a stored answer rests on.
   * @evidence contracts/portability.md#os-neutral-implementation resolveTsgo selects the executable and spawnNative passes separate arguments in the config directory.
   * @evidence contracts/performance.md#efficient-algorithms At most one subprocess, one linear decoding of the reported files and two observations of the inputs.
   * @evidence contracts/performance.md#reuse-equivalent-work Processes share an answer through the store under its content-addressed inputs; callers keep expansions for the lifetime their own builds assume.
   * @evidence contracts/performance.md#bound-retention-and-release-resources spawnNative releases its capture, the store's collector owns the entry, and only the returned set remains.
   */
  export function expand(
    config: string,
    binary: string | undefined,
    env: NodeJS.ProcessEnv | undefined,
    store?: PluginContentIdentities.Store,
  ): IRoots {
    const takenAt = Date.now();
    const files = new Set<string>();
    let complete = false;
    try {
      const directory = path.dirname(config);
      const tsgo = resolveTsgo({ binary, cwd: directory, env });
      const inputs =
        store === undefined || tsgo.packageJson === ""
          ? undefined
          : premises(config, tsgo.binary, store);
      if (inputs !== undefined) {
        const stored = PluginLoadAnswers.read(store, ROOT_FILES, inputs);
        if (
          Array.isArray(stored) &&
          stored.every((file): file is string => typeof file === "string")
        )
          return { files: new Set(stored), takenAt, complete: true };
      }
      const result = spawnNative(tsgo.binary, ["-p", config, "--showConfig"], {
        cwd: directory,
        env,
        encoding: "utf8",
      });
      if (result.status === 0) {
        const shown = JSON.parse(outputText(result.stdout)) as {
          files?: unknown;
        };
        if (Array.isArray(shown.files)) {
          for (const file of shown.files)
            if (typeof file === "string")
              files.add(path.resolve(directory, file));
          complete = true;
          if (
            inputs !== undefined &&
            JSON.stringify(premises(config, tsgo.binary, store!)) ===
              JSON.stringify(inputs)
          )
            PluginLoadAnswers.write(store, ROOT_FILES, inputs, [...files]);
        }
      }
    } catch {
      files.clear();
      complete = false;
    }
    return { files, takenAt, complete };
  }

  /** Answer family of the stored root lists. */
  const ROOT_FILES = "project-root-files";

  /**
   * Directories one stored answer may rest on. A wider project, or links that
   * multiply a tree, ask the compiler instead.
   */
  const DIRECTORY_LIMIT = 10_000;

  /**
   * Everything the root list of `config` depends on, or undefined when that
   * cannot be named: the compiler's bytes, the text of each config and each
   * candidate its `extends` could select, and the names in each directory its
   * include patterns reach that its extensions can select.
   *
   * A chain with a config named through a link anywhere in its path, and one
   * whose package lookup Node decided, have no such list. A package the
   * compiler's own rule selected is looked up again by each reading, and stands
   * by where its files lead (samchon/ttsc#2602).
   */
  function premises(
    config: string,
    binary: string,
    store: PluginContentIdentities.Store,
  ): unknown[] | undefined {
    try {
      const compiler = runtimeExecutableIdentity(binary, store);
      if (compiler === undefined) return undefined;
      const project = readProjectConfig({
        cwd: path.dirname(config),
        tsconfig: config,
      });
      if (project.configInputsComplete !== true) return undefined;
      const packaged = project.configPackageInputs!;
      const read = (file: string) => project.configFiles!.get(file)!;
      const groups = compilerIncludeDirectories(project.configPaths, [], read);
      if (groups === undefined) return undefined;
      const files: [string, string | null][] = [];
      for (const file of new Set([
        config,
        ...project.configInputs!.filter((file) => !packaged.has(file)),
        ...project.configPaths,
      ])) {
        const text = inputText(file);
        if (text === undefined) return undefined;
        files.push([file, text]);
      }
      const extensions = CompilerRootNames.extensions(
        project.configPaths,
        [],
        read,
      );
      const directories: unknown[][] = [];
      for (const { base, recursive } of groups.includes)
        for (const { directory, entries, physical } of walkCompilerDirectories(
          base,
          recursive ? groups.descends : undefined,
        )) {
          if (directories.length === DIRECTORY_LIMIT) return undefined;
          directories.push(
            entries === undefined
              ? // An include can name one file, whose presence decides the list.
                [directory, fs.existsSync(directory)]
              : [
                  directory,
                  physical,
                  entries.directories,
                  CompilerRootNames.select(entries.files, extensions),
                ],
          );
        }
      const packages = [...packaged].flatMap(([file, kind]) =>
        kind === "read"
          ? [[file, resolvePhysicalProjectPath(file, "extended config")]]
          : [],
      );
      return [compiler, config, files, packages, directories];
    } catch {
      return undefined;
    }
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
    return crypto
      .createHash("sha256")
      .update(fs.readFileSync(file))
      .digest("hex");
  }

  /**
   * Whether `roots` lists `file`: by its exact spelling, or by the identity of
   * a listed alias. The listed identities are resolved once per expansion, not
   * once per file asked about (samchon/ttsc#2458).
   *
   * @param roots An expansion.
   * @param file The absolute file asked about.
   * @param identities The identity context of the asking lookup.
   * @returns Whether the file is listed.
   * @evidence contracts/common.md#principled-implementation Exact spelling first, then native identity of each listed root.
   * @evidence contracts/common.md#clear-and-simple-design Two set lookups.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Aliases compare by native identity, not by spelling rules.
   * @evidence contracts/common.md#meaningful-documentation Parameters and result are stated.
   * @evidence contracts/portability.md#os-neutral-implementation The identity context owns realpath and case capability.
   * @evidence contracts/performance.md#efficient-algorithms An exact match costs one set lookup; the first alias question of an expansion resolves each root once.
   * @evidence contracts/performance.md#reuse-equivalent-work The expansion keeps its resolved identities for every later question.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One key per listed root, released with the expansion.
   */
  export function lists(
    roots: IRoots,
    file: string,
    identities: ReturnType<typeof createFilesystemPathIdentityContext>,
  ): boolean {
    if (roots.files.has(file)) return true;
    roots.physical ??= new Set(
      [...roots.files].map((root) => identities.resolve(root).key),
    );
    return roots.physical.has(identities.resolve(file).key);
  }

  /**
   * The file's reported metadata change time in milliseconds, which a caller
   * compares with the start of an expansion. Unlike a modification time an
   * ordinary copy preserves, ctime can reveal creation during a compiler
   * expansion; clock precision can still limit it.
   *
   * @param file The file.
   * @returns Its change time; negative infinity when it cannot be observed, so
   *   it never counts as newer.
   * @evidence contracts/common.md#principled-implementation One stat supplies the time that each expansion's start is compared with.
   * @evidence contracts/common.md#clear-and-simple-design One observation; the caller compares.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing or unreadable file gives no positive answer.
   * @evidence contracts/common.md#meaningful-documentation The prose states what ctime can and cannot show.
   * @evidence contracts/portability.md#os-neutral-implementation One native stat.
   * @evidence contracts/performance.md#efficient-algorithms One stat.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call observes the current metadata.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function changedAt(file: string): number {
    try {
      return fs.statSync(file).ctimeMs;
    } catch {
      return -Infinity;
    }
  }
}
