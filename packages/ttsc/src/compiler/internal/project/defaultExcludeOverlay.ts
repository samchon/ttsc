import path from "node:path";

import { readJsoncFile } from "./readJsoncFile";

/**
 * The config a build that moves its outputs compiles through so it selects the
 * files its project's config selects, or undefined when the original config
 * already does.
 *
 * A config without an `exclude` leaves out the output directories in effect,
 * `outDir` and `declarationDir` (`getFileNamesFromConfigSpecs` in
 * `internal/tsoptions/tsconfigparsing.go` of the pinned TypeScript-Go, for both
 * supported versions). The compiler computes that default from the options
 * after the command line applies, so a build that overrides `outDir` with a
 * private directory leaves out that directory instead, and the project's own
 * outputs enter its Program as inputs. The returned config extends the original
 * and states the project's default as a literal `exclude`: the output
 * directories the project would build into, from its config and the flags
 * forwarded to it.
 *
 * The overlay lives elsewhere, so whatever the compiler anchors at the
 * consuming config's directory is restated against the original's: the
 * `include` and `files` it inherits, as absolute paths, the default include
 * when it declares neither, the `${configDir}` options (`templateOptions`), and
 * its `references`, which `extends` never inherits. Every other declaration is
 * inherited unchanged.
 *
 * The nearest config that has `include`, `exclude` or `files` owns it, and only
 * an array takes effect, as the compiler merges them through `extends`. None is
 * needed when an `exclude` takes effect, which replaces the default; when the
 * chain selects by `files` alone, which no `exclude` filters; or when no output
 * directory lies below an include base.
 *
 * @param props The original config chain, base configs first, its file, a
 *   reader of the restated `${configDir}` options, called only when an overlay
 *   is needed, and the output directories in effect for the project's own
 *   build, as absolute paths.
 * @returns The overlay config, or undefined.
 * @evidence contracts/common.md#principled-implementation The default exclude is the compiler's own rule applied to the project's effective output directories; every anchor the overlay's location would move is restated against the original config.
 * @evidence contracts/common.md#clear-and-simple-design One pure function maps the declarations and the outputs to the overlay or nothing; its caller places and keeps the file.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is excluded that the project's own build would select, and an explicit exclude or a files-only selection is left to the original config.
 * @evidence contracts/common.md#meaningful-documentation The prose names the compiler rule and its source, each restated anchor and when no overlay is needed.
 * @evidence contracts/portability.md#os-neutral-implementation Paths resolve through path.resolve, and patterns are written with forward slashes, which the compiler accepts on every platform.
 * @evidence contracts/performance.md#efficient-algorithms One parse per config in the chain and one prefix test per include base and output directory.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller reads it when it builds; the caller keeps the written file.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the returned config escapes.
 */
export function defaultExcludeOverlay(props: {
  configPaths: readonly string[];
  tsconfig: string;
  templateOptions: () => Record<string, unknown>;
  outputs: readonly string[];
}): Record<string, unknown> | undefined {
  if (props.outputs.length === 0 || props.configPaths.length === 0)
    return undefined;
  const chain = [...props.configPaths].reverse().map((file) => {
    let config: unknown;
    try {
      config = readJsoncFile(file);
    } catch {
      config = undefined;
    }
    return {
      directory: path.dirname(path.resolve(file)),
      declared: (typeof config === "object" && config !== null
        ? config
        : {}) as {
        include?: unknown;
        exclude?: unknown;
        files?: unknown;
        references?: unknown;
      },
    };
  });
  // The nearest config that has a member owns it, whatever its value, and
  // only an array value takes effect.
  const owner = (member: "include" | "exclude" | "files") => {
    const found = chain.find(({ declared }) => member in declared);
    return found !== undefined && Array.isArray(found.declared[member])
      ? found
      : undefined;
  };
  if (owner("exclude") !== undefined) return undefined;
  const configDir = path.dirname(path.resolve(props.tsconfig));
  const strings = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((entry): entry is string => typeof entry === "string")
      : [];
  // The compiler anchors a template of any case at the consuming config but
  // replaces only the exact spelling.
  const resolve = (spec: string, directory: string): string =>
    spec.toLowerCase().startsWith("${configdir}")
      ? path.resolve(configDir, spec.replace("${configDir}", "./"))
      : path.resolve(directory, spec);
  const pattern = (absolute: string): string =>
    absolute.split(path.sep).join("/");

  const includeOwner = owner("include");
  const filesOwner = owner("files");
  const include =
    includeOwner !== undefined
      ? strings(includeOwner.declared.include).map((spec) =>
          resolve(spec, includeOwner.directory),
        )
      : filesOwner !== undefined
        ? undefined
        : [path.join(configDir, "**", "*")];
  if (include === undefined) return undefined;
  const bases = include.map((spec) => {
    const segments = spec.split(path.sep);
    const wildcard = segments.findIndex((segment) => /[*?]/.test(segment));
    return wildcard === -1 ? spec : segments.slice(0, wildcard).join(path.sep);
  });
  const outputs = props.outputs.map((output) => path.resolve(output));
  if (
    !outputs.some((output) =>
      bases.some((base) => {
        const relative = path.relative(base, output);
        return (
          relative === "" ||
          (!relative.startsWith("..") && !path.isAbsolute(relative))
        );
      }),
    )
  )
    return undefined;

  const original = chain[0]!;
  const references = Array.isArray(original.declared.references)
    ? original.declared.references.map((reference: unknown) =>
        typeof reference === "object" &&
        reference !== null &&
        typeof (reference as { path?: unknown }).path === "string"
          ? {
              ...reference,
              path: resolve(
                (reference as { path: string }).path,
                original.directory,
              ),
            }
          : reference,
      )
    : undefined;
  const restated = props.templateOptions();
  return {
    extends: path.resolve(props.tsconfig),
    ...(Object.keys(restated).length === 0
      ? {}
      : { compilerOptions: restated }),
    include: include.map(pattern),
    ...(filesOwner === undefined
      ? {}
      : {
          files: strings(filesOwner.declared.files).map((spec) =>
            pattern(resolve(spec, filesOwner.directory)),
          ),
        }),
    exclude: [...new Set(outputs)].map(pattern),
    ...(references === undefined ? {} : { references }),
  };
}
