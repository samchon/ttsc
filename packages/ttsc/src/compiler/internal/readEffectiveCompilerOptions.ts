import path from "node:path";

import { COMPILER_OPTIONS } from "../../flags/COMPILER_OPTIONS";
import { normalizeCompilerEnumValue } from "../../flags/normalizeCompilerEnumValue";
import { readCompilerOptionValues } from "../../flags/readCompilerOptionValues";
import { runtimeExecutableIdentity } from "../../internal/runtimeExecutableIdentity";
import type { PluginContentIdentities } from "../../plugin/internal/source/PluginContentIdentities";
import { PluginLoadAnswers } from "../../plugin/internal/source/PluginLoadAnswers";
import type { ITtscParsedProjectConfig } from "../../structures/internal/ITtscParsedProjectConfig";
import { CompilerArgumentsInspection } from "./CompilerArgumentsInspection";
import { outputText } from "./outputText";
import { configTextPremises } from "./project/configTextPremises";
import { readProjectConfig } from "./project/readProjectConfig";
import { resolveCompilerArgumentPath } from "./resolveCompilerArgumentPath";
import { resolveTsgo } from "./resolveTsgo";
import { spawnNative } from "./spawnNative";

/**
 * A reader of the compiler options a build will actually use: the project's
 * config with the flags forwarded on the command line applied over it, in the
 * order the compiler applies them.
 *
 * Several decisions ttsc makes about a build depend on an option the user can
 * override from the command line: whether the runtime build lowers `target:
 * ESNext` or a preserved `jsx`, and which `rootDir` the compiler mirrors
 * outputs against. Reading the config alone answers for a build that is not the
 * one that runs.
 *
 * A forwarded `@file` response file is expanded by the compiler itself through
 * `--showConfig`, which owns its quoting, nesting, and ordering; replaying only
 * the visible flags would miss the options inside it. A configured rootDir is
 * absolute. A visible argument is relative to the compiler working directory.
 * Resolve a rootDir shown by the compiler against its selected config before
 * returning it, since a private overlay can live elsewhere (#3543). The
 * optional compilerArgsCwd preserves the original argument base when project
 * selection redirects to another configuration. The supplied project remains
 * the authority for this query, including reference-child queries.
 *
 * A separate observed safety tokenizer checks response frames before reporting
 * flags are appended; the native compiler still owns expansion and value
 * validation. The caller may supply the child environment or prepare it on
 * demand. Only a response file needs it for compiler discovery and reporting.
 *
 * Native shown properties remain authoritative, including paths and enums.
 * Reporting booleans omitted from showConfig retain their observed ordered
 * response assignments or configured boolean; an explicit null is still
 * present. Other omissions remain undefined rather than reviving a configured
 * value.
 *
 * Visible arguments share one native-frame projection. Enum discriminants
 * follow their origin: CLI values are trimmed before lookup, while config
 * values retain whitespace. A present reset wins over the configured value.
 *
 * WARNING (samchon/ttsc#2618): `records` opens the store that keeps the
 * compiler's answer about a response file for later processes. An answer stands
 * only for the inputs `shownPremises` names, and is stored only when they were
 * equal before and after the compiler read them.
 *
 * @returns The reader, or `null` when safe response inspection is unavailable
 *   or the compiler rejects the arguments. The caller forwards the original
 *   request untouched and retains the compiler diagnostic. Binary resolution,
 *   capture/read and malformed JSON failures can still throw; null is not a
 *   universal failure conversion. Safety observation does not pin response-file
 *   state across the later native inspection or actual build.
 * @evidence contracts/common.md#principled-implementation Actual response-file frames are validated by native showConfig, whose present properties remain authoritative; omitted booleans use observed shared-frame assignments before configured booleans without reviving present null resets; one native-frame projection applies visible assignments in order over resolved config values, including bare booleans and explicit resets, while config enums are lowercased without trimming or arbitrary schema validation.
 * @evidence contracts/common.md#clear-and-simple-design One returned reader exposes effective values to rootDir, runtime-profile and display consumers. Shared observed tokenization owns safe inspection admission, while native showConfig remains authoritative for response expansion and option values.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unavailable safety inspection or rejected response arguments yield null instead of fabricated effective values; shared generated occurrence metadata determines option arity and boolean assignment, while the separate conservative response tokenizer does not replace native validation.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain precedence, response-file ownership, path bases and the null outcome before acknowledgment tags following documentation guidance.
 * @evidence contracts/performance.md#efficient-algorithms Visible arguments are projected once without requesting a child environment. Response mode also observes, decodes and hashes expanded response bytes and reprojects them before requesting the environment once. Complete capture, JSON parsing, binary selection and native launch costs remain part of this operation. Each query performs option-name and alias normalization and lookups. Config enum normalization adds value-text costs.
 * @evidence contracts/performance.md#reuse-equivalent-work One invocation shares the argument projection or compiler-expanded result across option queries. A new invocation creates a reader because config and response-file state may change; with a store it takes the compiler's earlier answer for equal content.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources The returned closure retains the compiler-options reference, assignment Map and optional shown record until its caller discards it; they are not a deep snapshot of mutable configuration. The invocation owns no historical reader cache. Response inspection and spawnNative own synchronous observation/capture cleanup attempts; child duration and expanded/captured bytes have no ceiling supplied here.
 *
 * @evidence contracts/portability.md#os-neutral-implementation The native runner receives an argv array. A shown rootDir uses the selected config's directory. Visible path operands retain the compiler argument base.
 */
export function readEffectiveCompilerOptions(
  project: ITtscParsedProjectConfig,
  passthrough: readonly string[] = [],
  binary?: string,
  environment?: NodeJS.ProcessEnv | (() => NodeJS.ProcessEnv),
  compilerArgsCwd: string = project.root,
  records?: () => PluginContentIdentities.Store | undefined,
): ((name: string, aliases?: readonly string[]) => unknown) | null {
  const projected = readCompilerOptionValues(passthrough);
  let assignments = projected.values;
  let shown: Record<string, unknown> | undefined;
  if (projected.responseFiles.length !== 0) {
    let observations: ReadonlyMap<string, string>;
    try {
      const inspected = CompilerArgumentsInspection.inspect(
        ["-p", project.path, ...passthrough],
        compilerArgsCwd,
      );
      observations = inspected.observations;
      assignments = readCompilerOptionValues(inspected.args).values;
      for (const [file, observation] of inspected.observations)
        if (CompilerArgumentsInspection.observeInputFile(file) !== observation)
          return null;
    } catch {
      return null;
    }
    const env = typeof environment === "function" ? environment() : environment;
    const tsgo = resolveTsgo({ cwd: project.root, binary, env });
    // A custom executable can read what nothing here names.
    const store = tsgo.packageJson === "" ? undefined : records?.();
    const premises = (current: () => ITtscParsedProjectConfig) =>
      store === undefined
        ? undefined
        : shownPremises(
            tsgo.binary,
            store,
            current,
            compilerArgsCwd,
            passthrough,
            observations,
          );
    const inputs = premises(() => project);
    const stored =
      inputs === undefined
        ? undefined
        : PluginLoadAnswers.read(store, SHOWN_OPTIONS, inputs);
    if (isOptions(stored)) shown = stored;
    else {
      const result = spawnNative(
        tsgo.binary,
        [
          "-p",
          project.path,
          ...passthrough,
          "-p",
          project.path,
          "--showConfig",
        ],
        {
          cwd: compilerArgsCwd,
          env,
          encoding: "utf8",
          additionalProjectRoots: [project.root, path.dirname(project.path)],
        },
      );
      if (result.status !== 0) return null;
      for (const [file, observation] of observations)
        if (CompilerArgumentsInspection.observeInputFile(file) !== observation)
          return null;
      shown = JSON.parse(outputText(result.stdout)).compilerOptions as Record<
        string,
        unknown
      >;
      if (
        inputs !== undefined &&
        isOptions(shown) &&
        JSON.stringify(inputs) ===
          JSON.stringify(
            premises(() =>
              readProjectConfig({
                cwd: path.dirname(project.path),
                tsconfig: project.path,
              }),
            ),
          )
      )
        PluginLoadAnswers.write(store, SHOWN_OPTIONS, inputs, shown);
    }
  }
  const compilerOptions = project.compilerOptions as Record<string, unknown>;
  return (name, aliases = []) => {
    const spec =
      COMPILER_OPTIONS.get(name.toLowerCase()) ??
      aliases
        .map((alias) => COMPILER_OPTIONS.get(alias.toLowerCase()))
        .find((candidate) => candidate !== undefined);
    const canonical = spec?.name ?? name;
    if (shown !== undefined) {
      if (Object.prototype.hasOwnProperty.call(shown, canonical)) {
        const value = shown[canonical];
        return canonical === "rootDir" && typeof value === "string" && value
          ? resolveCompilerArgumentPath(path.dirname(project.path), value)
          : value;
      }
      // showConfig omits reporting booleans even when explicitly enabled.
      // Paths and enums stay native-owned; omission must not revive a reset.
      if (spec?.kind !== "boolean") return undefined;
      if (assignments.has(canonical)) return assignments.get(canonical);
      const configured = compilerOptions[canonical];
      return typeof configured === "boolean" ? configured : undefined;
    }
    if (assignments.has(canonical)) {
      const value = assignments.get(canonical);
      // An absolute option still has compiler separators. Once it reaches the
      // runtime it shares the same channel as native absolute config paths.
      return canonical === "rootDir" &&
        typeof value === "string" &&
        path.isAbsolute(value)
        ? resolveCompilerArgumentPath(compilerArgsCwd, value)
        : value;
    }
    const configured = compilerOptions[canonical];
    return spec?.kind === "enum" && typeof configured === "string"
      ? normalizeCompilerEnumValue(configured, "json")
      : configured;
  };
}

/** Answer family of the stored options. */
const SHOWN_OPTIONS = "shown-compiler-options";

/** Whether a value has the shape of the compiler's `compilerOptions`. */
function isOptions(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Everything the shown options depend on, or undefined when that cannot be
 * named: the compiler's bytes, the arguments and their directory, the text of
 * each response file, and the text of the config chain. The root files the
 * compiler prints beside the options are not read from this answer.
 */
function shownPremises(
  binary: string,
  store: PluginContentIdentities.Store,
  current: () => ITtscParsedProjectConfig,
  cwd: string,
  passthrough: readonly string[],
  observations: ReadonlyMap<string, string>,
): unknown[] | undefined {
  try {
    const compiler = runtimeExecutableIdentity(binary, store);
    if (compiler === undefined) return undefined;
    const project = current();
    const texts = configTextPremises(project.path, project);
    if (texts === undefined) return undefined;
    const responses = [...observations].map(([file, observation]) => [
      file,
      (JSON.parse(observation) as [string, string, string])[2],
    ]);
    return [compiler, project.path, cwd, passthrough, responses, texts];
  } catch {
    return undefined;
  }
}
