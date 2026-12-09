import fs from "node:fs";
import path from "node:path";

import { createFilesystemPathIdentityContext } from "../../../internal/pathIdentity/createFilesystemPathIdentityContext";
import { outputText } from "../outputText";
import { resolveTsgo } from "../resolveTsgo";
import { spawnNative } from "../spawnNative";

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
   * @evidence contracts/common.md#clear-and-simple-design Three members: the files, when they were asked for, and whether the compiler answered.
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

    /** `Date.now()` just before the compiler was asked. */
    takenAt: number;

    /** Whether the compiler printed a root list. */
    complete: boolean;
  }

  /**
   * Ask the compiler for the root files `config` expands to.
   *
   * @param config The config file.
   * @param binary An explicit compiler executable.
   * @param env The compiler's environment.
   * @returns The observation; incomplete when the compiler could not answer.
   * @evidence contracts/common.md#principled-implementation One `--showConfig` of the config itself; only string file entries become paths.
   * @evidence contracts/common.md#clear-and-simple-design Selection, invocation and decoding in one synchronous step.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed invocation or malformed output yields an incomplete observation, never a permanent empty answer.
   * @evidence contracts/common.md#meaningful-documentation Parameters and result are stated.
   * @evidence contracts/portability.md#os-neutral-implementation resolveTsgo selects the executable and spawnNative passes separate arguments in the config directory.
   * @evidence contracts/performance.md#efficient-algorithms One subprocess and one linear decoding of the reported files.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Callers keep expansions for the lifetime their own builds assume.
   * @evidence contracts/performance.md#bound-retention-and-release-resources spawnNative releases its capture; only the returned set remains.
   */
  export function expand(
    config: string,
    binary: string | undefined,
    env: NodeJS.ProcessEnv | undefined,
  ): IRoots {
    const takenAt = Date.now();
    const files = new Set<string>();
    let complete = false;
    try {
      const directory = path.dirname(config);
      const tsgo = resolveTsgo({ binary, cwd: directory, env });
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
        }
      }
    } catch {
      files.clear();
      complete = false;
    }
    return { files, takenAt, complete };
  }

  /**
   * Whether `roots` lists `file`: by its exact spelling, or by the identity of
   * a listed alias, which is compared now since a link can change after the
   * expansion.
   *
   * @param roots An expansion.
   * @param file The absolute file asked about.
   * @param identities The identity context of the asking lookup.
   * @returns Whether the file is listed.
   * @evidence contracts/common.md#principled-implementation Exact spelling first, then native identity of each listed root.
   * @evidence contracts/common.md#clear-and-simple-design One set lookup, then one scan.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Aliases compare by current identity, not by spelling rules.
   * @evidence contracts/common.md#meaningful-documentation Parameters and result are stated.
   * @evidence contracts/portability.md#os-neutral-implementation The identity context owns realpath and case capability.
   * @evidence contracts/performance.md#efficient-algorithms An exact match costs one set lookup; an alias may scan the list with identity queries.
   * @evidence contracts/performance.md#reuse-equivalent-work The caller's identity context caches resolutions within its lookup.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function lists(
    roots: IRoots,
    file: string,
    identities: ReturnType<typeof createFilesystemPathIdentityContext>,
  ): boolean {
    if (roots.files.has(file)) return true;
    const target = identities.resolve(file).key;
    for (const root of roots.files)
      if (identities.resolve(root).key === target) return true;
    return false;
  }

  /**
   * Whether `config`'s root files contain `file`, or `undefined` when the
   * compiler could not answer. A file created while the compiler listed is
   * asked about once more.
   *
   * @param props.config The config file.
   * @param props.file The absolute file asked about.
   * @param props.binary An explicit compiler executable.
   * @param props.env The compiler's environment.
   * @returns The compiler's answer, or `undefined`.
   * @evidence contracts/common.md#principled-implementation The compiler's expansion answers; a recent change time permits one retry, as owning-project discovery does.
   * @evidence contracts/common.md#clear-and-simple-design Expansion and listing composed once.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An incomplete expansion answers undefined, not "not a member".
   * @evidence contracts/common.md#meaningful-documentation Parameters and result are stated.
   * @evidence contracts/portability.md#os-neutral-implementation See expand and lists.
   * @evidence contracts/performance.md#efficient-algorithms One expansion, rarely two.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call asks the compiler about the current configuration.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function contains(props: {
    config: string;
    file: string;
    binary?: string;
    env?: NodeJS.ProcessEnv;
  }): boolean | undefined {
    const identities = createFilesystemPathIdentityContext({
      throwOnRealpathError: false,
    });
    const file = path.resolve(props.file);
    let roots = expand(props.config, props.binary, props.env);
    if (!roots.complete) return undefined;
    if (lists(roots, file, identities)) return true;
    if (!createdSince(file, roots.takenAt)) return false;
    roots = expand(props.config, props.binary, props.env);
    return roots.complete ? lists(roots, file, identities) : undefined;
  }

  /**
   * Whether the file's reported metadata change time is at or after `time`.
   * Unlike a modification time an ordinary copy preserves, ctime can reveal
   * creation during a compiler expansion; clock precision can still limit it.
   *
   * @param file The file.
   * @param time A wall-clock time in milliseconds.
   * @returns Whether it changed since; false when it cannot be observed.
   * @evidence contracts/common.md#principled-implementation One stat compared with the expansion's start time.
   * @evidence contracts/common.md#clear-and-simple-design One comparison.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing or unreadable file gives no positive answer.
   * @evidence contracts/common.md#meaningful-documentation The prose states what ctime can and cannot show.
   * @evidence contracts/portability.md#os-neutral-implementation One native stat.
   * @evidence contracts/performance.md#efficient-algorithms One stat.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call observes the current metadata.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function createdSince(file: string, time: number): boolean {
    try {
      return fs.statSync(file).ctimeMs >= time;
    } catch {
      return false;
    }
  }
}
