import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { CompilerTarget } from "../../../plugin/internal/source/CompilerTarget";
import { isPathWithin } from "../../../plugin/internal/source/isPathWithin";
import type { ITtscCompilerTransformation } from "../../../structures/ITtscCompilerTransformation";
import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import { compilerIncludeDirectories } from "../input/compilerIncludeDirectories";
import { packageManifestProjection } from "../input/packageManifestProjection";
import { walkCompilerDirectories } from "../input/walkCompilerDirectories";
import { projectReferenceConfig } from "../project/projectReferenceConfig";
import { readJsoncFile } from "../project/readJsoncFile";
import { readProjectConfig } from "../project/readProjectConfig";
import { CompilerRootNames } from "./CompilerRootNames";
import { RuntimeInputContents } from "./RuntimeInputContents";

/**
 * Turn what the upstream compiler says about one project into the filesystem
 * questions a later run must see answered the same way before reusing that
 * project's emit.
 *
 * A project without native plugins is compiled by the user's installed `tsc`,
 * which keeps no record of its reads. It does report them on request: with
 * `--listFiles` it names every file of the Program, and with
 * `--traceResolution` every resolution candidate it found or did not find,
 * every directory it skipped as missing, every `package.json` it found and
 * every physical path it resolved. Recording those answers from the emitting
 * run itself lets every later run prove the project by metadata alone, without
 * starting the compiler (samchon/ttsc#1852), and costs no second compiler run
 * (samchon/ttsc#1859). The compiler's own words are recorded; no resolution
 * rule is reproduced here.
 *
 * Four questions the trace does not print are answered from the project's own
 * declarations, each conservatively:
 *
 * - Root membership: a literal file include needs only the file's presence. The
 *   compiler expands the other includes by listing directories. The listing of
 *   each reached directory records the linked children. The compiler visits
 *   a physical subtree once, so even a skipped alias must keep pointing to
 *   the same target (#3551). A listing is taken after the compile, so a
 *   directory whose entries moved after the clock reference minted before the
 *   compile leaves nothing recorded: its listing may hold an entry that compile
 *   never read. Descent skips only what the compiler's matcher never enters
 *   below a wildcard: hidden and package directories, unless a later literal of
 *   an include names one, and directories a literal `exclude` names.
 * - Module format: the nearest `package.json` of every file decides it, so each
 *   ancestor `package.json`, present or absent, is recorded. Beside the whole
 *   text of each manifest read as package metadata, the members the compiler
 *   reads are hashed (`packageManifestProjection`), so an edit to any other
 *   member, such as `scripts`, is not a changed answer. A `package.json` the
 *   Program lists as a JSON module or reads as a project config keeps its whole
 *   text, so any edit to it is a changed answer. No trace line tells that a
 *   manifest was read, so one that may have left since the compile began leaves
 *   nothing recorded ({@link absentManifests}).
 * - Automatic type inclusion: when `types` holds `"*"`, the compiler lists each
 *   type root, the declared `typeRoots` or else every ancestor
 *   `node_modules/@types`, and reads the manifest of each package there, so
 *   those listings and manifests, or their absence, are recorded. Any other
 *   `types` value names its packages, whose resolution the trace reports.
 * - Project references: a single-project compile records transitive config
 *   inputs, missing targets and the redirects it uses. In TypeScript 7.1 each
 *   config fixes the source root. Other compiler lines also retain a derived
 *   root when the config does not explicitly fix one. A parent whose file count
 *   gates a reference diagnostic keeps its includes. Listed declaration outputs
 *   keep the possible source names that can redirect their imports, including
 *   those reached through preserved package links. Each reference keeps the
 *   selected config path for relative lookups. An incomplete chain or an
 *   expanding link cycle prevents publication.
 *
 * Paths are witnessed after the compile too, so a link that moved, or a folder
 * renamed into place, after the clock reference leaves nothing recorded: the
 * compile may have read other files there (samchon/ttsc#2807,
 * samchon/ttsc#2818). The program runs by then and may write beside its
 * sources, so the end of the compile says which folders were still in place
 * ({@link foldersInPlace}).
 *
 * @evidence contracts/common.md#principled-implementation The population is the compiler's own reported membership and resolution answers, plus listings that over-approximate its unreported directory reads; an over-approximated answer can only cost reuse, never admit a changed input.
 * @evidence contracts/common.md#clear-and-simple-design One function turns one query's output into the observation shape the native producer reports, so both lanes are replayed by the same proof.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Candidates come from the trace. Equivalent physical subtrees share descent only when their lexical exclusions agree. Link membership and targets are checked again during settlement and replay.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state what the compiler reports, what it does not, how each gap is covered, and why recording replaces the per-run query.
 * @evidence contracts/portability.md#os-neutral-implementation Reported paths are resolved to native spellings with path.resolve; directory kinds follow links as the compiler's enumeration does, and names are compared as returned.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the output and one content witness per read file. Each include base needs a directory walk or a literal file check. Distinct declaration spellings share the observed real paths and visit their ancestors to find matching outputs. Linked configs check the displaced ancestors of their own branch. Fixed references avoid walking unrelated source trees.
 * @evidence contracts/performance.md#reuse-equivalent-work The returned population is stored with the emit and replayed by every later run in place of a compiler query.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The population grows with the Program's files, probes and include directories and transfers to the caller; no handle is retained.
 */
export namespace CompilerTraceObservations {
  /**
   * The observations of one project, keyed by absolute native path, or
   * undefined when the output does not have the expected shape.
   *
   * @param props.output Standard output of the emitting `tsc -p <config>
   *   --listFiles --traceResolution` run with the build's own arguments.
   * @param props.configPaths The project's config chain, base configs first.
   * @param props.rootSelection Effective root declarations of a resolved
   *   project.
   * @param props.configFiles The declarations that supplied that selection.
   * @param props.configInputs Further files the config chain read.
   * @param props.compilerArgs The build's compiler arguments; restating the
   *   type options leaves the population unrecorded.
   * @param props.contents The content session hashing files as compiler text.
   * @param props.manifests Receives, by path, the projection of each
   *   `package.json` read only as package metadata, taken from the bytes its
   *   recorded hash names.
   * @param props.manifestLine The audited compiler line that read the manifests
   *   and project references. Without it, retain whole manifests and check
   *   potentially inferred source roots.
   * @evidence contracts/common.md#principled-implementation The report supplies reads and resolution probes. Literal file kinds and directory listings cover root membership. Files the Program read carry their compiler-text hash and physical path.
   * @evidence contracts/common.md#clear-and-simple-design Parsing, listing and hashing are local steps of one projection whose result the replay consumes unchanged.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An empty file list, an unreadable listed file or an unrecognized output shape returns undefined, so the caller keeps its slower proof instead of storing a partial one.
   * @evidence contracts/common.md#meaningful-documentation Parameters state the expected query and the role of each input.
   * @evidence contracts/portability.md#os-neutral-implementation Compiler paths are converted with path.resolve; listings use native readdir and following stat.
   * @evidence contracts/performance.md#efficient-algorithms Linear in output lines, include directories and read files.
   * @evidence contracts/performance.md#reuse-equivalent-work Include walks share lexical directory listings for one synchronous pass. A settlement pass always reads fresh entries.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Call-local maps; the returned record transfers to the caller.
   */
  export function observe(props: {
    output: string;
    configPaths: readonly string[];
    rootSelection?: ITtscParsedProjectConfig["rootSelection"];
    configFiles?: ITtscParsedProjectConfig["configFiles"];
    configInputs: readonly string[];
    compilerArgs: readonly string[];
    contents: RuntimeInputContents.Session;
    manifests?: Record<string, string>;
    manifestLine?: CompilerTarget.Line;
  }):
    | Record<string, ITtscCompilerTransformation.IInputObservation>
    | undefined {
    const steps = observeSteps(props);
    for (;;) {
      const next = steps.next();
      if (next.done === true) return next.value;
    }
  }

  /**
   * {@link observe} in bounded steps: it yields after every batch of 256
   * witnessed files, so a launcher that records a build while its program runs
   * can stop between batches when the program ends (samchon/ttsc#1859).
   *
   * @evidence contracts/common.md#principled-implementation The same projection as observe; batching changes when the work happens, not what is recorded.
   * @evidence contracts/common.md#clear-and-simple-design observe drains this generator, so one body serves both.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A step never records a partial population; the result exists only at the end.
   * @evidence contracts/common.md#meaningful-documentation The prose states the batch size and why it exists.
   * @evidence contracts/portability.md#os-neutral-implementation As observe.
   * @evidence contracts/performance.md#efficient-algorithms As observe, with one yield per batch.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work As observe.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The generator holds the parsed population until it completes or is dropped.
   */
  export function* observeSteps(props: {
    output: string;
    configPaths: readonly string[];
    rootSelection?: ITtscParsedProjectConfig["rootSelection"];
    configFiles?: ITtscParsedProjectConfig["configFiles"];
    configInputs: readonly string[];
    compilerArgs: readonly string[];
    contents: RuntimeInputContents.Session;
    /**
     * Receives, by path, the projection of each `package.json` read as package
     * metadata alone, taken from the bytes its recorded hash names
     * (`packageManifestProjection`) under {@link manifestLine}.
     */
    manifests?: Record<string, string>;
    /** The audited compiler line for manifest projections and reference roots. */
    manifestLine?: CompilerTarget.Line;
  }): Generator<
    void,
    Record<string, ITtscCompilerTransformation.IInputObservation> | undefined
  > {
    const observations: Record<
      string,
      ITtscCompilerTransformation.IInputObservation
    > = Object.create(null);
    const at = (file: string): ITtscCompilerTransformation.IInputObservation =>
      (observations[path.resolve(file)] ??= {});
    const listed: string[] = [];
    const redirectConfigs = new Set<string>();
    for (const raw of props.output.split(/\r?\n/)) {
      const line = raw.trim();
      if (line.length === 0) continue;
      let match: RegExpExecArray | null;
      if (
        (match =
          /^File '(.+)' exists(?: - use it as a name resolution result| according to earlier cached lookups)\.$/.exec(
            line,
          ))
      )
        at(match[1]!).fileExists = true;
      else if (
        (match =
          /^File '(.+)' does not exist(?: according to earlier cached lookups)?\.$/.exec(
            line,
          ))
      )
        at(match[1]!).fileExists = false;
      else if (
        (match =
          /^Directory '(.+)' does not exist, skipping all lookups in it\.$/.exec(
            line,
          ))
      )
        at(match[1]!).directoryExists = false;
      else if ((match = /^Found 'package\.json' at '(.+)'\.$/.exec(line)))
        at(match[1]!).fileExists = true;
      else if (
        (match = /^Resolving real path for '(.+)', result '(.+)'\.$/.exec(line))
      )
        at(match[1]!).realpath = { ok: true, path: path.resolve(match[2]!) };
      else if (
        (match =
          /^Using compiler options of project reference redirect '(.+)'\.$/.exec(
            line,
          ))
      )
        redirectConfigs.add(path.resolve(match[1]!));
      else if (path.isAbsolute(line) && /\.(?:[cm]?[jt]sx?|json)$/i.test(line))
        listed.push(path.resolve(line));
    }
    if (listed.length === 0) return undefined;
    // Several readings of one chain follow, so each config is parsed once
    // (samchon/ttsc#2456).
    const configs = new Map<string, Readonly<Record<string, unknown>>>();
    const configOf = (file: string): Readonly<Record<string, unknown>> => {
      let config = configs.get(file);
      if (config === undefined)
        configs.set(file, (config = readJsoncFile(file)));
      return config;
    };
    // Execution can resolve a different config from the one a later trace
    // reads. Never bind an earlier root selection to the later config bytes.
    if (props.rootSelection !== undefined)
      for (const file of props.configPaths)
        if (!isDeepStrictEqual(props.configFiles?.get(file), configOf(file)))
          return undefined;
    const project = compilerIncludeDirectories(
      props.configPaths,
      props.compilerArgs,
      configOf,
      props.rootSelection,
    );
    if (project === undefined) return undefined;
    // TypeScript 7.1 sets ConfigFilePath in tsoptions.parseJsonConfigFileContentWorker.
    // outputpaths.GetCommonSourceDirectory then uses rootDir or the config
    // directory without consulting any source names (#3291).
    const referenced = collectProjectReferences(
      props.configPaths[props.configPaths.length - 1]!,
      configs,
      configOf,
    );
    if (referenced === undefined) return undefined;
    for (const missingDir of referenced.missingDirectories)
      at(missingDir).directoryExists = false;
    for (const missingFile of referenced.missingFiles) {
      // References are reconstructed after the emitting run. A config may
      // have disappeared along with its whole project since then (#3386).
      props.contents.settleDirectory(missingFile, true);
      at(missingFile).fileExists = false;
    }

    // The files the Program read, the config chain, transitive referenced
    // configs and every package.json the compiler found carry their content
    // and physical path.
    const candidates = new Set([
      ...props.configInputs.map((file) => path.resolve(file)),
      ...referenced.readFiles,
    ]);
    const read = new Set([
      ...listed,
      ...props.configPaths.map((file) => path.resolve(file)),
      ...candidates,
      ...redirectConfigs,
      ...Object.keys(observations).filter(
        (file) =>
          path.basename(file) === "package.json" &&
          observations[file]!.fileExists === true,
      ),
    ]);
    // Module format comes from the nearest package.json of each file.
    for (const manifest of scopeManifests(listed)) read.add(manifest);
    // Automatic type inclusion lists each type root and reads the manifest of
    // every package there, which can withdraw it.
    const typed = new Set<string>();
    for (const root of project.typeRoots) {
      list(root, undefined, at, props.contents, undefined);
      for (const name of at(root).accessibleEntries?.directories ?? [])
        typed.add(path.join(root, name, "package.json"));
    }
    for (const manifest of typed) read.add(manifest);
    const members = new Set(listed);
    // Imports and configs use fields outside the manifest decoder (#3358).
    // Derive metadata from the same bytes as the content proof (#3389).
    const { manifests, manifestLine } = props;
    const projection =
      manifests === undefined || manifestLine === undefined
        ? undefined
        : {
            needs: (file: string) =>
              path.basename(file) === "package.json" &&
              !members.has(file) &&
              !configs.has(file) &&
              !redirectConfigs.has(file),
            take: (file: string, bytes: Buffer) => {
              const value = packageManifestProjection(bytes, manifestLine);
              if (value !== undefined) manifests[file] = value;
            },
          };
    const population = [...read];
    for (let start = 0; start < population.length; start += 256) {
      yield;
      for (const [file, physical, hash] of props.contents.observe(
        population.slice(start, start + 256),
        projection,
      )) {
        if (hash === null) {
          // What the compiler listed or found was there when it read it. Only
          // a candidate it never named may have been absent all along.
          if (
            members.has(file) ||
            configs.has(file) ||
            redirectConfigs.has(file) ||
            observations[file]?.fileExists === true
          )
            return undefined;
          // The compiler never reports optional config and type package
          // lookups. Their absence also needs a clock witness (#3386).
          if (typed.has(file) || candidates.has(file))
            props.contents.settleDirectory(file, true);
          at(file).fileExists = false;
          continue;
        }
        const observation = at(file);
        // The compiler found it missing, and now it is there: it moved during
        // the query, so no population of this instant can be recorded.
        if (observation.fileExists === false) return undefined;
        observation.readFile = { ok: true, hash };
        observation.realpath = { ok: true, path: physical! };
        delete observation.fileExists;
      }
    }

    const listings = [
      {
        groups: project,
        extensions: CompilerRootNames.extensions(
          props.configPaths,
          props.compilerArgs,
          configOf,
          props.rootSelection,
        ),
      },
    ];
    const literals = new Set<string>();
    const declarations = new Set<string>();
    if (referenced.configChains.length !== 0) {
      // With preserveSymlinks, getRedirectForResolution also tries the
      // physical declaration for a node_modules file (#3354). The report
      // can list another extension. Reuse the path witnessed with its text.
      const declaration = /\.d\.[cm]?ts$/i;
      const packages = path.sep + "node_modules" + path.sep;
      for (const file of members) {
        if (declaration.test(file)) declarations.add(file);
        const target = observations[file]?.realpath;
        if (
          target?.ok &&
          target.path !== file &&
          file.includes(packages) &&
          declaration.test(target.path)
        )
          declarations.add(target.path);
      }
    }
    // Each output directory points to its possible source directories and
    // whether any of their projects can map JavaScript to declarations.
    const redirects = new Map<string, Map<string, boolean>>();
    for (const chain of referenced.configChains) {
      const { configPaths, rootSelection } = chain;
      const config = configPaths[configPaths.length - 1]!;
      const inferred =
        props.manifestLine === "7.1"
          ? undefined
          : CompilerRootNames.sourceRoot(configPaths, configOf, rootSelection);
      if (inferred !== undefined) at(config).sourceRoot = inferred;
      if (!chain.checkMembership && declarations.size === 0) continue;
      if (rootSelection.files && !rootSelection.include) continue;
      const groups = compilerIncludeDirectories(
        configPaths,
        [],
        configOf,
        rootSelection,
      );
      if (groups === undefined) return undefined;
      if (groups.includes.length === 0) continue;
      const options = rootSelection.options;
      const source =
        typeof options.rootDir === "string"
          ? options.rootDir
          : (inferred ?? path.dirname(config));
      const output = options.declarationDir ?? options.outDir;
      const extensions = CompilerRootNames.extensions(
        configPaths,
        [],
        configOf,
        rootSelection,
      );
      // verifyProjectReferences tests whether the parent has any files
      // (#3338). An explicit file already fixes that answer. A source above
      // rootDir can also escape the output tree via .., so keep its listing.
      if (
        (chain.checkMembership && groups.files.length === 0) ||
        (typeof output === "string" &&
          groups.includes.some(({ base }) => !isPathWithin(base, source)))
      ) {
        listings.push({ groups, extensions });
        continue;
      }
      if (declarations.size === 0) continue;
      for (const { base, recursive } of groups.includes) {
        if (!recursive || groups.mixedLiterals?.has(base)) literals.add(base);
        if (!recursive) continue;
        const destination =
          typeof output === "string"
            ? path.resolve(output, path.relative(source, base))
            : base;
        // A source can also displace a same-stem declaration directly in
        // the include tree, independently of where outputs are written.
        for (const directory of destination === base
          ? [base]
          : [base, destination]) {
          const key = directory.toLowerCase();
          let sources = redirects.get(key);
          if (sources === undefined) redirects.set(key, (sources = new Map()));
          if (sources.get(base) !== true)
            sources.set(base, extensions?.includes(".js") ?? true);
        }
      }
    }
    if (redirects.size !== 0)
      for (const file of declarations)
        addRedirectSources(file, redirects, literals);
    const roots = (into: typeof at): void => {
      // The settlement pass must ask again. Within either pass a second
      // project can select more entries from the same reading (#3399).
      const shared: Parameters<typeof walkCompilerDirectories>[3] =
        listings.length > 1 || project.includes.length > 1
          ? new Map()
          : undefined;
      for (const { groups, extensions } of listings)
        for (const { base, recursive } of groups.includes) {
          if (recursive) {
            list(
              base,
              groups.descends,
              into,
              props.contents,
              extensions,
              shared,
            );
            if (!groups.mixedLiterals?.has(base)) continue;
          }
          literals.add(base);
        }
      let parents: Set<string> | undefined;
      for (const base of literals) {
        // A content witness already proves presence. For any other literal,
        // order its name against the compile and replay its kind (#3287).
        if (observations[base]?.readFile?.ok) continue;
        const entry = fs.lstatSync(base, { throwIfNoEntry: false });
        const stat = entry?.isSymbolicLink()
          ? fs.statSync(base, { throwIfNoEntry: false })
          : entry;
        if (entry !== undefined && into(base).accessibleEntries === undefined)
          props.contents.settleDirectory(base);
        into(base).stat =
          stat === undefined
            ? "missing"
            : stat.isDirectory()
              ? "directory"
              : "file";
        const parent = path.dirname(base);
        (parents ??= new Set()).add(parent);
      }
      if (parents !== undefined)
        for (const parent of parents)
          props.contents.settleDirectory(parent, true);
    };
    roots(at);
    // After every read, so no path moved between two of them either.
    props.contents.settlePaths(() => {
      const again: typeof observations = Object.create(null);
      const into = (
        file: string,
      ): ITtscCompilerTransformation.IInputObservation =>
        (again[path.resolve(file)] ??= {});
      for (const root of project.typeRoots)
        list(root, undefined, into, props.contents, undefined);
      roots(into);
      return Object.entries(again).every(([file, listing]) =>
        isDeepStrictEqual(
          [
            listing.directoryExists,
            listing.accessibleEntries,
            listing.directoryLinks,
            listing.realpath,
            listing.stat,
          ],
          [
            observations[file]?.directoryExists,
            observations[file]?.accessibleEntries,
            observations[file]?.directoryLinks,
            listing.realpath === undefined
              ? undefined
              : observations[file]?.realpath,
            observations[file]?.stat,
          ],
        ),
      );
    });
    return observations;
  }

  /**
   * The manifests above the project's configs that are absent now. Ask before
   * the compile, for {@link foldersInPlace}: another process that adds an entry
   * beside or above the project then hides no manifest.
   *
   * @param configPaths The project's config chain.
   * @evidence contracts/common.md#principled-implementation Absence seen before the compile is the only answer that a later entry in the same folder cannot blur.
   * @evidence contracts/common.md#clear-and-simple-design It returns the paths, and foldersInPlace alone judges them.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A manifest that cannot be asked about counts as unknown, which only costs reuse.
   * @evidence contracts/common.md#meaningful-documentation The prose states when to ask and for whom.
   * @evidence contracts/portability.md#os-neutral-implementation Paths are resolved and climbed with node:path, and only the native missing-path errors mean absence.
   * @evidence contracts/performance.md#efficient-algorithms One metadata request per folder above the configs, a handful in a project.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each compile begins at its own instant.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller holds the short set until its compile ends.
   */
  export function absentManifests(
    configPaths: readonly string[],
  ): ReadonlySet<string> {
    return new Set(
      [...scopeManifests(configPaths)].filter((manifest) =>
        RuntimeInputContents.isAbsent(manifest),
      ),
    );
  }

  /**
   * The folders above everything `output` says the compile read that were in
   * their place when it ended (`RuntimeInputContents.foldersInPlace`). The
   * manifests that decide a module format stand beside them, because the
   * compiler reads those without a trace line.
   *
   * @param output Standard output of a run that listed its files and traced its
   *   resolution.
   * @param configPaths The project's config chain.
   * @param references The clock references minted before that run.
   * @param absent What {@link absentManifests} answered before that run.
   * @evidence contracts/common.md#principled-implementation The files come from the lines {@link observe} takes its population from, so the folders are those the later reading walks.
   * @evidence contracts/common.md#clear-and-simple-design The owner of the trace's grammar names the files; the content session judges their folders.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A folder missing here is judged by the clock alone, which only costs reuse.
   * @evidence contracts/common.md#meaningful-documentation The prose names the question's owner and each parameter's origin.
   * @evidence contracts/portability.md#os-neutral-implementation Reported paths are resolved to native spellings with path.resolve.
   * @evidence contracts/performance.md#efficient-algorithms One pattern pass over the output and two metadata requests per distinct folder, for itself and its manifest.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each compile ends at its own instant.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The map transfers to the caller; one path per folder is kept while it is made.
   */
  export function foldersInPlace(
    output: string,
    configPaths: readonly string[],
    references: ReadonlyMap<bigint, bigint>,
    absent: ReadonlySet<string>,
  ): Map<string, string> {
    // One file stands for its folder.
    const files = new Map<string, string>();
    const add = (file: string): void => {
      const folder = path.dirname(file);
      if (!files.has(folder)) files.set(folder, path.resolve(file));
    };
    for (const file of configPaths) add(file);
    for (const [, manifest, listed] of output.matchAll(
      /^[^\S\n]*(?:Found 'package\.json' at '(.+)'\.|((?:[a-z]:)?[\\/].*\.(?:[cm]?[jt]sx?|json)))[^\S\n]*$/gim,
    ))
      add((manifest ?? listed)!);
    return RuntimeInputContents.foldersInPlace(files.values(), references, {
      files: scopeManifests(files.values()),
      absent,
    });
  }

  /** The `package.json` of every folder on the way to `files`, there or not. */
  function* scopeManifests(files: Iterable<string>): Generator<string> {
    const scopes = new Set<string>();
    for (const file of files)
      for (
        let directory = path.dirname(path.resolve(file));
        !scopes.has(directory);
        directory = path.dirname(directory)
      ) {
        scopes.add(directory);
        yield path.join(directory, "package.json");
      }
  }

  /**
   * `output` without the lines `--traceResolution` added to it.
   *
   * The runtime asks the emitting run for its trace instead of starting the
   * compiler a second time (samchon/ttsc#1859), so the trace must leave the
   * build's report again: a failed check shows its diagnostics, not thousands
   * of resolution steps. A line is a trace line when it is one of the module
   * and type-reference resolution messages the upstream resolver writes to its
   * tracer (`internal/module/resolver.go`), with every argument in place. A
   * diagnostic carries a file position or an `error TS` prefix, and a listed
   * file is a bare path, so neither can match a whole message.
   *
   * @param output Standard output of a run that traced its resolution.
   * @returns The output with every trace line removed, line breaks preserved.
   * @evidence contracts/common.md#principled-implementation The vocabulary is the upstream resolver's own trace messages, matched as whole lines with their argument slots, so no diagnostic or listing line is mistaken for one.
   * @evidence contracts/common.md#clear-and-simple-design The owner of the trace's grammar also removes it, beside the parser that reads it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown lines are kept: a message outside the vocabulary stays visible rather than being guessed away.
   * @evidence contracts/common.md#meaningful-documentation The prose states why the trace is removed, the vocabulary's source and why diagnostics cannot match.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Text processing over compiler output touches no native boundary.
   * @evidence contracts/performance.md#efficient-algorithms One pass over the lines with one combined pattern test per line.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure projection of its argument.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The returned text is the caller's; the compiled pattern is module-owned.
   */
  export function withoutTrace(output: string): string {
    return output
      .split(/(?<=\n)/)
      .filter((line) => !TRACE.test(line.replace(/^﻿/, "").trim()))
      .join("");
  }

  /**
   * The resolution messages the pinned upstream resolver writes to its tracer,
   * with `{n}` marking an argument.
   */
  const TRACE_MESSAGES: readonly string[] = [
    "======== Resolving module '{0}' from '{1}'. ========",
    "======== Module name '{0}' was successfully resolved to '{1}'. ========",
    "======== Module name '{0}' was successfully resolved to '{1}' with Package ID '{2}'. ========",
    "======== Module name '{0}' was not resolved. ========",
    "======== Resolving type reference directive '{0}', containing file '{1}', root directory '{2}'. ========",
    "======== Resolving type reference directive '{0}', containing file '{1}', root directory not set. ========",
    "======== Resolving type reference directive '{0}', containing file not set, root directory '{1}'. ========",
    "======== Resolving type reference directive '{0}', containing file not set, root directory not set. ========",
    "======== Resolving type reference directive '{0}', containing file '{1}'. ========",
    "======== Type reference directive '{0}' was successfully resolved to '{1}', primary: {2}. ========",
    "======== Type reference directive '{0}' was successfully resolved to '{1}' with Package ID '{2}', primary: {3}. ========",
    "======== Type reference directive '{0}' was not resolved. ========",
    "Checking if '{0}' is the longest matching prefix for '{1}' - '{2}'.",
    "Directory '{0}' does not exist, skipping all lookups in it.",
    "Directory '{0}' has no containing package.json scope. Imports will not resolve.",
    "Entering conditional exports.",
    "Exiting conditional exports.",
    "Expected type of '{0}' field in 'package.json' to be '{1}', got '{2}'.",
    "Explicitly specified module resolution kind: '{0}'.",
    "Export specifier '{0}' does not exist in package.json scope at path '{1}'.",
    "Failed to find peerDependency '{0}'.",
    "Failed to resolve under condition '{0}'.",
    "File '{0}' does not exist.",
    "File '{0}' does not exist according to earlier cached lookups.",
    "File '{0}' exists according to earlier cached lookups.",
    "File '{0}' exists - use it as a name resolution result.",
    "File name '{0}' has a '{1}' extension - stripping it.",
    "Found 'package.json' at '{0}'.",
    "Found peerDependency '{0}' with '{1}' version.",
    "Import specifier '{0}' does not exist in package.json scope at path '{1}'.",
    "Invalid import specifier '{0}' has no possible resolutions.",
    "Loading '{0}' from the root dir '{1}', candidate location '{2}'.",
    "Loading module '{0}' from 'node_modules' folder, target file types: {1}.",
    "Loading module as file / folder, candidate module location '{0}', target file types: {1}.",
    "Longest matching prefix for '{0}' is '{1}'.",
    "Looking up in 'node_modules' folder, initial location '{0}'.",
    "Matched '{0}' condition '{1}'.",
    "Module name '{0}', matched pattern '{1}'.",
    "Module resolution kind is not specified, using '{0}'.",
    "Module resolution using 'rootDirs' has failed.",
    "Resolution of non-relative name failed; trying with modern Node resolution features disabled to see if npm library needs configuration update.",
    "Resolved under condition '{0}'.",
    "Resolving in {0} mode with conditions {1}.",
    "Resolving real path for '{0}', result '{1}'.",
    "Resolving type reference directive for program that specifies custom typeRoots, skipping lookup in 'node_modules' folder.",
    "Resolving with primary search path '{0}'.",
    "Root directory cannot be determined, skipping primary search paths.",
    "Saw non-matching condition '{0}'.",
    "Scoped package detected, looking in '{0}'",
    "Searching all ancestor node_modules directories for fallback extensions: {0}.",
    "Searching all ancestor node_modules directories for preferred extensions: {0}.",
    "Skipping module '{0}' that looks like an absolute URI, target file types: {1}.",
    "Trying other entries in 'rootDirs'.",
    "Trying substitution '{0}', candidate module location: '{1}'.",
    "Using '{0}' subpath '{1}' with target '{2}'.",
    "Using compiler options of project reference redirect '{0}'.",
    "'package.json' does not have a '{0}' field.",
    "'package.json' had a falsy '{0}' field.",
    "'package.json' has '{0}' field '{1}' that references '{2}'.",
    "'package.json' has a 'peerDependencies' field.",
    "'package.json' has a 'typesVersions' entry '{0}' that matches compiler version '{1}', looking for a pattern to match module name '{2}'.",
    "'package.json' has a 'typesVersions' field with version-specific path mappings.",
    "'package.json' does not have a 'typesVersions' entry that matches version '{0}'.",
    "package.json scope '{0}' explicitly maps specifier '{1}' to null.",
    "package.json scope '{0}' has invalid type for target of specifier '{1}'",
    "package.json scope '{0}' has no imports defined.",
    "'paths' option is specified, looking for a pattern to match module name '{0}'.",
    "'rootDirs' option is set, using it to resolve relative module name '{0}'.",
  ];

  const TRACE = new RegExp(
    "^(?:" +
      TRACE_MESSAGES.map((message) =>
        message
          .split(/\{\d+\}/)
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
          .join(".*"),
      ).join("|") +
      ")$",
  );

  /**
   * Record the listing of `root`, and of every directory below it that
   * `descends` lets the walk enter, when given. Each listing must be the one
   * the compile read: its directory's entries must not have moved since the
   * clock reference, which `contents` checks after the listing is taken.
   */
  function list(
    root: string,
    descends: ((directory: string, name: string) => boolean) | undefined,
    at: (file: string) => ITtscCompilerTransformation.IInputObservation,
    contents: RuntimeInputContents.Session,
    extensions: readonly string[] | undefined,
    listings?: Parameters<typeof walkCompilerDirectories>[3],
  ): void {
    for (const {
      directory,
      entries,
      directoryLinks,
      physical,
      resolved,
      reused,
    } of walkCompilerDirectories(root, descends, undefined, listings)) {
      if (!reused) contents.settleDirectory(directory, true);
      if (entries === undefined) {
        at(directory).directoryExists = false;
        continue;
      }
      const observation = at(directory);
      // A sibling alias can suppress a whole subtree even without a cycle.
      // Ordinary children inherit their identity from the parent listing.
      observation.directoryLinks = directoryLinks;
      if (resolved) observation.realpath = { ok: true, path: physical! };
      // An overlapping project can accept more extensions. Keep the union
      // and let an unfiltered listing (e.g. an automatic type root) win.
      const prior = observation.rootExtensions;
      if (
        observation.accessibleEntries !== undefined &&
        (prior === undefined ||
          extensions?.every((extension) => prior.includes(extension)))
      )
        continue;
      const selected =
        observation.accessibleEntries === undefined
          ? extensions
          : prior === undefined || extensions === undefined
            ? undefined
            : [...new Set([...prior, ...extensions])];
      observation.accessibleEntries = {
        directories: entries.directories,
        files: CompilerRootNames.select(entries.files, selected),
      };
      if (selected !== undefined) observation.rootExtensions = selected;
      else delete observation.rootExtensions;
    }
  }

  /**
   * GetRedirectForResolution can resolve imports from the selected source of a
   * listed declaration. Index include bases by their output directory so only
   * matching ancestors supply candidates. An unrelated new sibling cannot
   * produce this declaration (#2154, #3338).
   */
  function addRedirectSources(
    file: string,
    redirects: ReadonlyMap<string, ReadonlyMap<string, boolean>>,
    literals: Set<string>,
  ): void {
    const extension = path.extname(file).toLowerCase();
    const typed = extension === ".ts" ? [".ts", ".tsx"] : [extension];
    const scripts =
      extension === ".ts" ? [".js", ".jsx"] : [extension.replace("ts", "js")];
    for (let directory = path.dirname(file); ; ) {
      const sources = redirects.get(directory.toLowerCase());
      if (sources !== undefined) {
        const relative = path.relative(directory, file);
        const stem = relative.slice(0, -(".d" + extension).length);
        for (const [source, allowJs] of sources) {
          for (const suffix of typed)
            literals.add(path.resolve(source, stem + suffix));
          if (allowJs)
            for (const suffix of scripts)
              literals.add(path.resolve(source, stem + suffix));
        }
      }
      const parent = path.dirname(directory);
      if (parent === directory) return;
      directory = parent;
    }
  }

  /** The declarations that can affect membership in one referenced project. */
  interface ReferenceRoots {
    configPaths: readonly string[];
    rootSelection: NonNullable<ITtscParsedProjectConfig["rootSelection"]>;
    checkMembership: boolean;
  }

  /**
   * Collect each transitive config chain and missing reference target. Return
   * `undefined` if any chain is incomplete or unreadable.
   */
  function collectProjectReferences(
    entryConfig: string,
    configs: Map<string, Readonly<Record<string, unknown>>>,
    configOf: (file: string) => Readonly<Record<string, unknown>>,
  ):
    | {
        readFiles: string[];
        missingFiles: string[];
        missingDirectories: string[];
        configChains: ReferenceRoots[];
      }
    | undefined {
    const readFiles = new Set<string>();
    const missingFiles = new Set<string>();
    const missingDirectories = new Set<string>();
    const configChains: ReferenceRoots[] = [];
    const projects = new Map<string, ReferenceRoots>();
    const entry = path.resolve(entryConfig);
    const visited = new Set<string>([entry]);
    type Link = { physical: string; parent: Link | undefined };
    const queue: { current: string; linked: Link | undefined }[] = [
      { current: entry, linked: undefined },
    ];

    while (queue.length !== 0) {
      const { current, linked } = queue.pop()!;
      let declared: { references?: unknown };
      try {
        declared = configOf(current);
      } catch {
        return undefined;
      }
      if (!Array.isArray(declared.references)) continue;
      const baseDir = path.dirname(current);
      for (const ref of declared.references) {
        const resolvedRef = projectReferenceConfig(baseDir, ref);
        if (resolvedRef === undefined) continue;
        if (visited.has(resolvedRef)) {
          checkParent(current, projects.get(resolvedRef));
          continue;
        }
        visited.add(resolvedRef);
        if (!fs.statSync(resolvedRef, { throwIfNoEntry: false })?.isFile()) {
          missingFiles.add(resolvedRef);
          const parent = path.dirname(resolvedRef);
          if (fs.statSync(parent, { throwIfNoEntry: false }) === undefined)
            missingDirectories.add(parent);
          continue;
        }

        let refProject: ReturnType<typeof readProjectConfig>;
        try {
          refProject = readProjectConfig({
            cwd: path.dirname(resolvedRef),
            tsconfig: resolvedRef,
            reference: true,
          });
        } catch {
          return undefined;
        }
        if (
          refProject.configInputsComplete !== true ||
          refProject.rootSelection === undefined
        )
          return undefined;
        // A directory link back into this graph can produce a fresh spelling
        // on every visit. Check only linked ancestors of this branch. Sibling
        // aliases may select distinct relative inputs (#3357).
        const physical = refProject.identity.physicalConfigPath;
        let parent = linked;
        if (physical !== resolvedRef) {
          for (let link = linked; link; link = link.parent)
            if (link.physical === physical) return undefined;
          parent = { physical, parent: linked };
        }
        for (const [file, config] of refProject.configFiles ?? []) {
          // A custom mapper can introduce arbitrary source extensions.
          if (
            Array.isArray(config.contentMappers) &&
            config.contentMappers.length !== 0
          )
            return undefined;
          configs.set(file, config);
        }

        for (const file of refProject.configPaths)
          readFiles.add(path.resolve(file));
        for (const file of refProject.configInputs ?? [])
          readFiles.add(path.resolve(file));

        const chain: ReferenceRoots = {
          configPaths: refProject.configPaths,
          rootSelection: refProject.rootSelection,
          checkMembership: false,
        };
        configChains.push(chain);
        projects.set(resolvedRef, chain);
        checkParent(current, chain);
        queue.push({ current: resolvedRef, linked: parent });
      }
    }

    return {
      readFiles: [...readFiles],
      missingFiles: [...missingFiles],
      missingDirectories: [...missingDirectories],
      configChains,
    };

    /** Shared children can be visited first through another parent. */
    function checkParent(
      current: string,
      child: ReferenceRoots | undefined,
    ): void {
      if (child === undefined) return;
      const options = child.rootSelection.options;
      if (options.composite === true && options.noEmit !== true) return;
      const parent = projects.get(current);
      if (parent !== undefined) parent.checkMembership = true;
    }
  }
}
