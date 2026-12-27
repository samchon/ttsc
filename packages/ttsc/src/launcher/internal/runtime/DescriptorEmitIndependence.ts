import fs from "node:fs";
import path from "node:path";

import { readProjectConfig } from "../../../compiler/internal/project/readProjectConfig";
import { runtimeCompilerArgs } from "../runtimeCompilerArgs";
import { singleRootProjectConfig } from "../singleRootProjectConfig";

/**
 * Whether the JavaScript a descriptor evaluation ran follows from the inputs it
 * recorded.
 *
 * An evaluation records what its module resolutions and configs read. The
 * compiler reads more: it writes the value of an imported `const enum` into the
 * importing file and drops the import, and it drops a re-export once its target
 * is only a type. The file that decided such an emit is never resolved at run
 * time, so no record names it, and an answer kept under the records would
 * outlive a change of it.
 *
 * The served sources are therefore compiled once more with nothing to look at
 * but themselves. An equal text shows that no other file decided it. A
 * different text is no error; the evaluation is only not kept.
 *
 * @evidence contracts/common.md#principled-implementation An emit that is the same without any other file is a function of the source, its configs and the compiler, which the evaluation's record and key hold; any difference withdraws the proof.
 * @evidence contracts/common.md#clear-and-simple-design The comparison and the preparation of the second compile are two operations; the runtime supplies ownership lookup, scratch folder and compiler.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No enum, import or export form is recognized by its text; the compiler's own two outputs decide.
 * @evidence contracts/common.md#meaningful-documentation The prose names the reads that leave no record and what a difference means.
 * @evidence contracts/performance.md#reuse-equivalent-work A proven evaluation is answered from its record, without a runtime and a project build, for one additional compile when it is first made.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The members own native paths and files.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The members own the comparison and the compile.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The members retain nothing.
 */
export namespace DescriptorEmitIndependence {
  /**
   * Compare each served text with the source's emit alone, one compile for each
   * project.
   *
   * @param served Text served for each physical source, or `null` when one
   *   evaluation ran two texts of a source.
   * @param ownerOf The project whose options emitted a source.
   * @param emitAlone The emits of a project's sources without other files.
   * @evidence contracts/common.md#principled-implementation Every served source needs an owner and an equal emit, and one without either refuses the whole evaluation.
   * @evidence contracts/common.md#clear-and-simple-design Sources are grouped by project and compared by text.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing output counts as different, and only the trailing source-map comment, which names a file and runs nothing, is set aside.
   * @evidence contracts/common.md#meaningful-documentation The parameters state what each supplied answer stands for.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Physical paths pass unchanged between the supplied operations.
   * @evidence contracts/performance.md#efficient-algorithms Sources share one compile per project, and the first difference ends the work.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each evaluation proves its own emits.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Groups die with the call.
   */
  export function holds(
    served: ReadonlyMap<string, string | null>,
    ownerOf: (source: string) => string | null,
    emitAlone: (
      tsconfig: string,
      sources: readonly string[],
    ) => ReadonlyMap<string, string>,
  ): boolean {
    const projects = new Map<string, string[]>();
    for (const [source, text] of served) {
      const tsconfig = text === null ? null : ownerOf(source);
      if (tsconfig === null) return false;
      const sources = projects.get(tsconfig);
      if (sources === undefined) projects.set(tsconfig, [source]);
      else sources.push(source);
    }
    for (const [tsconfig, sources] of projects) {
      const alone = emitAlone(tsconfig, sources);
      for (const source of sources) {
        const text = alone.get(source);
        if (
          text === undefined ||
          executed(text) !== executed(served.get(source)!)
        )
          return false;
      }
    }
    return true;
  }

  /**
   * Emit `sources` through the options of `tsconfig` with every other file out
   * of reach: no import is resolved, and no library or type package is loaded.
   *
   * Sources on two volumes have no common root, and the compiler would write
   * the outputs of one beside its sources, so nothing is compiled for them.
   *
   * @returns The text of each source that was emitted.
   * @evidence contracts/common.md#principled-implementation The overlay inherits the project's options and lists only the served sources; every output lands in the supplied folder under the volume root.
   * @evidence contracts/common.md#clear-and-simple-design The single-root overlay and the runtime's own compiler arguments are reused, so both emits differ only in what the compiler may read.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Compiler status is not read as proof; a source without its output is absent from the result.
   * @evidence contracts/common.md#meaningful-documentation The prose states why two volumes are left out.
   * @evidence contracts/portability.md#os-neutral-implementation Native path rules supply the volume root and the output names; config paths use the separators the compiler reads.
   * @evidence contracts/performance.md#efficient-algorithms One compile parses the listed sources and no library.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller asks once for each project of an evaluation.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Config and outputs lie in the caller's folder, which the caller removes.
   */
  export function emitAlone(props: {
    /** Private folder of this compile. */
    directory: string;

    /** The owning project's config. */
    tsconfig: string;

    /** Physical paths of the sources. */
    sources: readonly string[];

    /** Runs the project's compiler with these arguments. */
    compile: (args: readonly string[]) => void;
  }): ReadonlyMap<string, string> {
    const emitted = new Map<string, string>();
    const [volumeRoot, ...others] = new Set(
      props.sources.map((source) => path.parse(source).root),
    );
    if (volumeRoot === undefined || others.length !== 0) return emitted;
    const overlay = singleRootProjectConfig({
      checked: false,
      source: props.sources[0]!,
      tsconfig: props.tsconfig,
      volumeRoot,
    });
    const config = path.join(props.directory, "tsconfig.json");
    const outDir = path.join(props.directory, "emit");
    fs.writeFileSync(
      config,
      JSON.stringify({
        ...overlay,
        files: props.sources.map((source) => source.replaceAll(path.sep, "/")),
        compilerOptions: {
          ...overlay.compilerOptions,
          // Nothing but the listed sources can be read.
          noResolve: true,
          noLib: true,
          lib: null,
          types: [],
          // Nothing is written outside the private folder.
          incremental: false,
          isolatedDeclarations: false,
          declarationDir: null,
          outFile: null,
          tsBuildInfoFile: null,
        },
      }),
    );
    const project = readProjectConfig({
      cwd: props.directory,
      tsconfig: config,
    });
    props.compile([
      "-p",
      config,
      ...runtimeCompilerArgs(project),
      "--outDir",
      outDir,
    ]);
    for (const source of props.sources)
      try {
        emitted.set(
          source,
          fs.readFileSync(
            path.join(
              outDir,
              path
                .relative(volumeRoot, source)
                .replace(/\.([cm]?)tsx?$/i, ".$1js"),
            ),
            "utf8",
          ),
        );
      } catch {
        // A source without its output proves nothing and is left out.
      }
    return emitted;
  }
}

/** The part of an emit that runs, without its trailing source-map comment. */
function executed(text: string): string {
  // A dot stops before all four line terminators. No executable line after
  // the comment may disappear from the comparison (#3049).
  return text.replace(/\/\/[#@] sourceMappingURL=.*(?!.)\s*$/, "").trimEnd();
}
