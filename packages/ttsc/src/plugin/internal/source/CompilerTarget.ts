import fs from "node:fs";
import path from "node:path";

import { outputText } from "../../../compiler/internal/outputText";
import { resolveTsgo } from "../../../compiler/internal/resolveTsgo";
import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { spawnNative } from "../../../compiler/internal/spawnNative";
import { runtimeExecutableIdentity } from "../../../internal/runtimeExecutableIdentity";
import { CompilerLine } from "./CompilerLine";
import { GoEnvironmentReading } from "./GoEnvironmentReading";
import { GoSourceInputs } from "./GoSourceInputs";
import { GoToolResolution } from "./GoToolResolution";
import { PluginBuildEnvironmentWitness } from "./PluginBuildEnvironmentWitness";
import type { PluginContentIdentities } from "./PluginContentIdentities";
import { PluginLoadAnswers } from "./PluginLoadAnswers";
import { SourcePluginWorkspace } from "./SourcePluginWorkspace";
import { resolveGoCompiler } from "./resolveGoCompiler";

/**
 * The compiler target a source build compiles against, chosen from the
 * TypeScript line the project installs.
 *
 * The SDK ships one 7.1 bridge and facade tree. Older versions fail before
 * compilation. A newer line warns once. Unknown versions use the shipped
 * compiler while the launcher handles missing binaries.
 *
 * @evidence contracts/common.md#principled-implementation The target follows the installed compiler's major.minor line, the unit at which the shim API is audited; a prerelease of a line such as 7.1.0-dev belongs to that line. A newer line falls back to the newest audited target rather than to an unaudited commit.
 * @evidence contracts/common.md#clear-and-simple-design One namespace owns version reading and the optional batch tag, leaving line parsing to CompilerLine, overlay discovery to SourcePluginWorkspace and builds to buildSourcePlugin.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No project, plugin or fixture name selects a target; only the compiler version does.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the supported lines, the newer-line fallback and the unreadable-version default.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The namespace declaration itself performs no native operation; its members state their own boundaries.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace declaration executes nothing.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The namespace declaration coordinates no work.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The namespace declaration retains nothing.
 */
export namespace CompilerTarget {
  /**
   * A supported compiler line: the major.minor of the TypeScript releases one
   * shipped shim tree targets.
   *
   * @evidence contracts/common.md#principled-implementation Each member names a line whose shims this release ships and audits.
   * @evidence contracts/common.md#clear-and-simple-design A closed union lets every switch over targets be checked for completeness.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Members are shipped lines, not installed versions.
   * @evidence contracts/common.md#meaningful-documentation Native prose states what a member names.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A type performs no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type executes nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type coordinates no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type retains nothing.
   */
  export type Line = "7.1";

  /**
   * The build tag a build compiles with when the compiler source declared in
   * `TTSC_TSGO_SOURCE` contains an `internal/batch` directory; builds without
   * that package carry none, so a file marked `!ttsc_compiler_batch` is the
   * no-op side.
   */
  export const COMPILER_BATCH_TAG = "ttsc_compiler_batch";

  /**
   * The target for a project: the line of the TypeScript compiler it installs,
   * or of `TTSC_TSGO_BINARY` when that names a custom compiler. A version newer
   * than every target selects the newest and warns once per version on stderr.
   *
   * A ttsx run names the compiler it resolved through `TTSC_TSGO_BINARY`, so
   * every plugin load of its program asked that binary for its version again
   * (samchon/ttsc#1852). With a record store the answer is kept under the
   * binary's content identity (`runtimeExecutableIdentity`) for later
   * processes, as runtime probes are (#1723).
   *
   * @param projectRoot Project whose compiler is resolved.
   * @param env Effective environment of the load.
   * @param identities Optional record store of the project's plugin cache.
   * @param additionalProjectRoots Consumer roots excluded from version scratch.
   * @evidence contracts/common.md#principled-implementation resolveTsgo locates the same compiler the project's build runs; its manifest version is used, and a custom binary is asked for --version since it has no manifest. An unresolvable compiler maps to the 7.1 default, leaving the build's own resolution to report it.
   * @evidence contracts/common.md#clear-and-simple-design Version reading stays here and line mapping in CompilerLine; callers receive only the line.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The project's real compiler decides the target; no fixture name or path pattern does.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the two version sources and the warning.
   * @evidence contracts/portability.md#os-neutral-implementation resolveTsgo and spawnNative own the native lookup and process launch; the version text is read without shell interpretation.
   * @evidence contracts/performance.md#efficient-algorithms A manifest version costs resolveTsgo's lookup; only a custom binary adds one --version process.
   * @evidence contracts/performance.md#reuse-equivalent-work With a record store, a currently proven executable identity reuses its successful --version answer within and across processes. An unproven identity or failed probe supplies no reusable answer. Installed manifest versions are resolved afresh.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The warned set grows with distinct newer versions for the process lifetime. Version records belong to the disk collector, and synchronous native probes release their process on return.
   */
  export function resolve(
    projectRoot: string,
    env: NodeJS.ProcessEnv,
    identities?: PluginContentIdentities.Store,
    additionalProjectRoots?: readonly string[],
    warn: (text: string) => void = (text) => void process.stderr.write(text),
  ): Line {
    const version = installedVersion(
      projectRoot,
      env,
      identities,
      additionalProjectRoots,
    );
    const { line, newer } = CompilerLine.of(version);
    if (newer && !warned.has(version)) {
      warned.add(version);
      warn(
        `ttsc: TypeScript ${version} is newer than every compiler target this ttsc supports; ` +
          `using the TypeScript ${line} compiler target.\n`,
      );
    }
    return line;
  }

  /**
   * Select the flags to extend with the batch tag. A compiler without the hook
   * returns null. An empty string tells Go to read the project's flags. Only
   * that case makes the project part of a shared reading (#3565).
   *
   * @evidence contracts/common.md#principled-implementation The compiler directory and the effective variable decide whether Go must answer from the project's working directory.
   * @evidence contracts/common.md#clear-and-simple-design The queue and the build use one selection and its witness.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An empty variable still requires the stored settings query.
   * @evidence contracts/common.md#meaningful-documentation The return values distinguish the three ways a build obtains its flags.
   * @evidence contracts/portability.md#os-neutral-implementation The compiler declaration and flags use native environment names and the hook uses a native directory check.
   * @evidence contracts/performance.md#efficient-algorithms A declared compiler needs one stat before the caller can queue equivalent work.
   * @evidence contracts/performance.md#reuse-equivalent-work A caller that selects before queuing passes the decision into the build and retains the directory observation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the witness and the selection.
   */
  export function batchFlags(
    env: NodeJS.ProcessEnv,
    witness: PluginBuildEnvironmentWitness.Record | undefined,
  ): string | null {
    return hasCompilerBatchPackage(env, witness)
      ? (SidecarEnvironment.read(env, "GOFLAGS") ?? "")
      : null;
  }

  /**
   * Add the batch tag only when the declared compiler supplies internal/batch.
   * Merge with the last tags setting from GOFLAGS or the Go environment file. A
   * caller passing `selected` owns the witness from {@link batchFlags}.
   *
   * @evidence contracts/common.md#principled-implementation GOFLAGS reaches every go command a build runs, so go list, the package-artifact probe and go build select the same tagged files; an existing -tags list gains the needed tags instead of being replaced, and flags stored by go env -w survive because Go reports them before the variable is set.
   * @evidence contracts/common.md#clear-and-simple-design One environment transform owns the batch build tag instead of threading tags through each Go command.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Other GOFLAGS entries are kept unchanged and in order, the stored value comes from Go itself rather than a handwritten environment-file location, and a build without a batch-hook compiler source returns env unchanged.
   * @evidence contracts/common.md#meaningful-documentation Native prose states when each tag applies, the merge behavior and why the stored value is read.
   * @evidence contracts/portability.md#os-neutral-implementation Go locates and reads its own environment file; resolveGoCompiler, GoToolResolution and GoEnvironmentReading own the native lookup and launch, and node:path/node:fs check whether the declared compiler source contains an internal/batch directory without platform path assumptions.
   * @evidence contracts/performance.md#efficient-algorithms Observes a declared compiler source and scans the GOFLAGS fields once. Tagged builds that inherit stored flags use a qualified Go answer or run up to three probes to establish its SDK and environment file.
   * @evidence contracts/performance.md#reuse-equivalent-work With a record store the stored value is answered across loads while the file `go env -w` writes, the tool and the variables hold; without one it is read afresh.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned environment is a caller-owned copy, and the go env process is synchronous and released on return.
   */
  export function buildEnv(
    env: NodeJS.ProcessEnv,
    _line: Line,
    cwd: string,
    identities?: PluginContentIdentities.Store,
    additionalProjectRoots?: readonly string[],
    witness?: PluginBuildEnvironmentWitness.Record,
    selected = batchFlags(env, witness),
  ): NodeJS.ProcessEnv {
    if (selected === null) return env;
    const current =
      selected ||
      storedGoFlags(env, cwd, identities, additionalProjectRoots, witness);
    const flags = parseFlags(current);
    if (flags === undefined) return env;
    const setting = flags.tags.at(-1);
    const next = flags.fields.map((field) => field.raw);
    if (setting === undefined) next.push(`-tags=${COMPILER_BATCH_TAG}`);
    else
      next[setting.index] = renderTags(
        setting,
        setting.tags.includes(COMPILER_BATCH_TAG)
          ? setting.tags
          : [...setting.tags, COMPILER_BATCH_TAG],
      );
    const result = SidecarEnvironment.merge(env);
    SidecarEnvironment.write(result, "GOFLAGS", next.join(" "));
    return result;
  }

  interface GoField {
    readonly raw: string;
    readonly value: string;
  }

  interface GoTagSetting {
    readonly index: number;
    readonly name: string;
    readonly tags: string[];
  }

  // Match cmd/internal/quoted.Split: only quotes at the start of a field
  // delimit it, and there is no escape syntax. Preserve unrelated raw fields.
  function splitGoFields(text: string): GoField[] | undefined {
    const token =
      /[ \t\r\n]*(?:'([^']*)'|"([^"]*)"|([^'" \t\r\n][^ \t\r\n]*))/y;
    const fields: GoField[] = [];
    let end = 0;
    for (let part = token.exec(text); part !== null; part = token.exec(text)) {
      end = token.lastIndex;
      fields.push({
        raw: part[0].replace(/^[ \t\r\n]+/, ""),
        value: (part[1] ?? part[2] ?? part[3])!,
      });
    }
    return /[^ \t\r\n]/.test(text.slice(end)) ? undefined : fields;
  }

  function parseFlags(
    text: string,
  ): { fields: GoField[]; tags: GoTagSetting[] } | undefined {
    const fields = splitGoFields(text);
    if (fields === undefined) return undefined;
    const tags: GoTagSetting[] = [];
    for (const [index, field] of fields.entries()) {
      const match = /^(-{1,2}tags=)([\s\S]*)$/.exec(field.value);
      if (match === null) continue;
      const value = match[2]!;
      // cmd/go's tagsFlag uses its legacy quoted list for a space or apostrophe.
      const values = /[ ']/.test(value)
        ? splitGoFields(value)?.map((entry) => entry.value)
        : value.split(",").filter((entry) => entry !== "");
      if (values === undefined) return undefined;
      tags.push({ index, name: match[1]!, tags: values });
    }
    return { fields, tags };
  }

  function renderTags(setting: GoTagSetting, tags: string[]): string {
    if (tags.every((tag) => tag !== "" && !/[, '\t\r\n]/.test(tag)))
      return setting.name + tags.join(",");
    const hasSingle = tags.some((tag) => tag.includes("'"));
    const hasDouble = tags.some((tag) => tag.includes('"'));
    if (hasSingle && hasDouble) {
      // An unquoted legacy value can contain both delimiters as literal
      // characters. Go build constraints cannot name any of those terms.
      return (
        setting.name +
        tags.filter((tag) => /^[\p{L}\p{Nd}_.]+$/u.test(tag)).join(",")
      );
    }
    // Preserve legacy values containing commas as single tags.
    const quote = hasSingle ? '"' : "'";
    const inner = hasSingle ? "'" : '"';
    const entries = tags.map((tag) =>
      tag === "" || /^['"]|[ \t\r\n]/.test(tag)
        ? `${inner}${tag}${inner}`
        : tag,
    );
    return `${quote}${setting.name} ${entries.join(" ")}${quote}`;
  }

  /**
   * Whether the compiler source declared in `TTSC_TSGO_SOURCE` contains an
   * `internal/batch` directory providing the compiler's batch-compilation
   * hook.
   */
  function hasCompilerBatchPackage(
    env: NodeJS.ProcessEnv,
    witness: PluginBuildEnvironmentWitness.Record | undefined,
  ): boolean {
    const source = SourcePluginWorkspace.compilerSourceDeclaration(env);
    if (source === undefined) return false;
    // Empty directories have no source bytes, but still select a build tag.
    const file = path.join(source, "internal", "batch");
    try {
      const stats = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
      PluginBuildEnvironmentWitness.add(witness, file, stats ?? null);
      return stats?.isDirectory() === true;
    } catch {
      PluginBuildEnvironmentWitness.refuse(witness, file);
      return false;
    }
  }

  /**
   * The GOFLAGS Go reports from cwd, or empty when Go cannot answer. With a
   * record store a later process takes the answer from the record while what it
   * depended on holds (`GoEnvironmentReading.recorded`).
   */
  function storedGoFlags(
    env: NodeJS.ProcessEnv,
    cwd: string,
    identities: PluginContentIdentities.Store | undefined,
    additionalProjectRoots: readonly string[] | undefined,
    witness: PluginBuildEnvironmentWitness.Record | undefined,
  ): string {
    const goBinary = GoToolResolution.resolveGoToolForBuild(
      resolveGoCompiler(env).binary,
      env,
      cwd,
      witness,
    );
    const values = GoEnvironmentReading.recorded(
      goBinary,
      cwd,
      GoSourceInputs.goBuildEnv(goBinary, undefined, env),
      ["GOFLAGS"],
      witness,
      identities,
      undefined,
      additionalProjectRoots,
    );
    if (typeof values?.GOFLAGS === "string") return values.GOFLAGS;
    // The fallback serves this build only. A later load must ask Go again.
    PluginBuildEnvironmentWitness.requireToolchainProbe(witness);
    return "";
  }

  /** Answer family of custom compiler versions (`PluginLoadAnswers`). */
  const COMPILER_VERSION = "compiler-version";

  const warned = new Set<string>();

  function installedVersion(
    projectRoot: string,
    env: NodeJS.ProcessEnv,
    identities: PluginContentIdentities.Store | undefined,
    additionalProjectRoots: readonly string[] | undefined,
  ): string {
    let tsgo: ReturnType<typeof resolveTsgo>;
    try {
      tsgo = resolveTsgo({ cwd: projectRoot, env });
    } catch {
      return "unknown";
    }
    if (tsgo.version !== "custom") return tsgo.version;
    const before =
      identities === undefined
        ? undefined
        : runtimeExecutableIdentity(tsgo.binary, identities);
    if (before !== undefined) {
      const recorded = PluginLoadAnswers.read(identities, COMPILER_VERSION, [
        tsgo.binary,
        before,
      ]);
      if (typeof recorded === "string") return recorded;
    }
    const result = spawnNative(tsgo.binary, ["--version"], {
      additionalProjectRoots,
      cwd: projectRoot,
      env,
    });
    const answered = result.error === undefined && result.status === 0;
    const version = answered ? outputText(result.stdout).trim() : "unknown";
    // Recorded only for the bytes that answered: unchanged around the run.
    if (
      answered &&
      before !== undefined &&
      runtimeExecutableIdentity(tsgo.binary, identities) === before
    )
      PluginLoadAnswers.write(
        identities,
        COMPILER_VERSION,
        [tsgo.binary, before],
        version,
      );
    return version;
  }
}
