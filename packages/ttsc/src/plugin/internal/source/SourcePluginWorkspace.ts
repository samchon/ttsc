import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { OwnedSynchronousProcess } from "../../../internal/OwnedSynchronousProcess";
import { runtimeExecutableIdentity } from "../../../internal/runtimeExecutableIdentity";
import { systemTempOutsideProject } from "../../../internal/systemTempOutsideProject";
import { RuntimeFilesystem } from "../../../launcher/internal/runtime/RuntimeFilesystem";
import { CompilerLine } from "./CompilerLine";
import { GoEnvironmentReading } from "./GoEnvironmentReading";
import { GoSourceInputs } from "./GoSourceInputs";
import { PluginBuildEnvironmentWitness } from "./PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "./PluginContentIdentities";
import { PluginLoadAnswers } from "./PluginLoadAnswers";
import { SourcePluginAdmission } from "./SourcePluginAdmission";
import { formatGoWorkPath } from "./formatGoWorkPath";
import { goCommandFailure } from "./goCommandFailure";
import { hasLossyGoReplacementPath } from "./hasLossyGoReplacementPath";
import { hashPluginSourceFile } from "./hashPluginSourceFile";
import { isPathWithin } from "./isPathWithin";
import { projectWorkspaceGoEnvironmentFile } from "./projectWorkspaceGoEnvironmentFile";
import { readPluginSourceDirectory } from "./readPluginSourceDirectory";
import { readPluginSourceFile } from "./readPluginSourceFile";
import { shippedGoModSyntax } from "./shippedGoModSyntax";
import { spawnGoTool } from "./spawnGoTool";
import { takesTtscModuleEntry } from "./takesTtscModuleEntry";

/**
 * Share generated Go workspace policy between package selection and building.
 *
 * Package selection must use the builder's overlays, generated workspace and
 * selected tool rather than an ancestor go.work found in a source directory. A
 * load shares early replacement watch, package and build manifest records under
 * its pinned tool and effective environment; identical current bytes in
 * independently proven scratch inputs share their Go parse. A moved native tool
 * clears that reader's syntax memo, and a toolchain retry starts a new reader
 * scope. Each caller has a diagnostic view over the shared native reader state;
 * one plugin cannot inherit another plugin's failure label (#1720). Go supplies
 * the workspace's required Go and toolchain directives. These reads preserve
 * the existing installation/version and sequential-stability limits.
 *
 * @evidence contracts/common.md#principled-implementation Shared manifest acquisition, managed replacement admission, overlay filtering and Go-owned workspace version selection keep metadata and compilation under the same workspace policy; callers own source materialization and effective environment.
 * @evidence contracts/common.md#clear-and-simple-design One namespace owns the generated workspace and its module reader, overlay discovery and Go launch diagnostics; no second manifest parser or build-tag interpreter is introduced.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Actual Go mod edit and work use commands interpret manifests; selected tool errors propagate and no static workspace version replaces Go's decision.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains shared policy and caller ownership; private helpers remain part of this operation's review surface.
 * @evidence contracts/portability.md#os-neutral-implementation Native fs/path operations preserve path spelling and formatGoWorkPath owns Go syntax quoting; subprocesses use the existing native wrapper owner with hidden windows.
 * @evidence contracts/performance.md#efficient-algorithms Workspace construction scans module and replacement populations; each reader reads current manifest bytes and memoizes equivalent Go syntax within its pinned native tool/load. Overlay discovery recursively scans admitted directories and sorts paths; native Go output and JSON parsing scale with complete bytes.
 * @evidence contracts/performance.md#reuse-equivalent-work Metadata and materialized builds share Go parsing only for identical current manifest bytes under the same pinned tool/effective environment. Independent materialization/content proof remains with each caller; tool movement clears syntax reuse and retries start another scope.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Readers retain module records only for their enclosing load or materialized build; command capture cleanup belongs to spawnGoTool and scratch lifetime belongs to the caller. Native commands can mutate Go-owned state and their selected-child completion does not prove arbitrary descendants retired.
 */
export namespace SourcePluginWorkspace {
  const ttscRoot = path.resolve(__dirname, "..", "..", "..", "..");

  /**
   * Materialize one admitted source root under the native build copy policy.
   *
   * The copy takes the files its binary is keyed on
   * (`collectPluginSourceFiles`), except that an observed link below the root
   * is left out rather than refused. An excluded name stays absent even when
   * the Go package could embed it.
   *
   * New directories take the process's own mode and files gain the owner's
   * write permission, so read-only source trees such as Nix stores or read-only
   * `node_modules` can receive generated files and be removed in scratch
   * cleanup. A linked source root, such as a package directory Node reaches
   * under `--preserve-symlinks` or a symlinked replacement, is copied as the
   * directory it names, with its physical target checked before and after. A
   * contributing POSIX descendant with a non-UTF-8 name is refused before
   * looking it up.
   *
   * WARNING (samchon/ttsc#2772): the returned digest is taken from the bytes on
   * their way into the copy. Do not digest the copy afterwards; every build
   * read about 400 files a second time to do so.
   *
   * @param nested External source destinations and the digests of nested roots
   *   this traversal actually reached. A filtered ttsc module always needs its
   *   own traversal (#3252).
   * @returns The digest of the copied files, by the rule of
   *   `pluginSourceDigest`.
   * @evidence contracts/common.md#principled-implementation The kind and name rules of the key's own walk select the copy, and one read of each file supplies both the written bytes and the digest that proves them; callers own root admission and compare the digest with their key.
   * @evidence contracts/common.md#clear-and-simple-design One copy serves source modules, overlays, external replacements, contributors and metadata contexts on every platform.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No constraint interpretation or filename exception narrows the admitted copy, and a file that vanished or changed its kind changes the digest instead of being guessed.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the population, the permissions, the linked root and what the digest covers.
   * @evidence contracts/portability.md#os-neutral-implementation The root link can retain a usable lexical path when its POSIX target has no UTF-8 spelling. POSIX names are validated as bytes before copying uses string paths. The copy verifies the byte-level root target before and after traversal. Observed links and junctions below the root are never followed.
   * @evidence contracts/performance.md#efficient-algorithms One listing per admitted directory and one read and write per file. After sorting, a tree with nested roots visits each file's ancestors and hashes its bytes once per covering root.
   * @evidence contracts/performance.md#reuse-equivalent-work The caller proves each reached copy from the written bytes. A common path prefix preserves sorted order within each nested digest.
   * @evidence contracts/performance.md#bound-retention-and-release-resources No handle outlives a call; partial scratch cleanup remains with the enclosing metadata/build owner.
   */
  export function materialize(
    source: string,
    scratch: string,
    nested?: {
      copies: ReadonlyMap<string, string>;
      digests: Map<string, string>;
    },
  ): string {
    OwnedSynchronousProcess.checkpoint();
    const target = fs.lstatSync(source).isSymbolicLink()
      ? RuntimeFilesystem.realpathWitness(source)
      : undefined;
    // A linked root is read through the directory it names, unless that has no
    // string spelling and only the link can reach it.
    const root =
      target === undefined || RuntimeFilesystem.rawRealpath(target)
        ? source
        : target;
    if (isPathWithin(scratch, root))
      throw new Error(`ttsc: cannot copy plugin source into itself: ${source}`);
    fs.mkdirSync(scratch, { recursive: true });
    // An ancestor of either spelling can be a link. Check the actual
    // destination before walking the source, even for an empty copy (#3194).
    const physical = target ?? RuntimeFilesystem.realpathWitness(source);
    const destination = RuntimeFilesystem.realpathWitness(scratch);
    if (copyInsideSource(destination, physical))
      throw new Error(`ttsc: cannot copy plugin source into itself: ${source}`);
    const files: string[] = [];
    const children =
      nested === undefined || source === ttscRoot
        ? undefined
        : new Map<string, crypto.Hash>();
    copyDirectories(source, root, "", scratch, files, (relative) => {
      if (children === undefined || nested === undefined) return;
      const directory = path.join(source, relative);
      if (
        directory !== ttscRoot &&
        nested.copies.get(directory) === path.join(scratch, relative)
      )
        children.set(relative, crypto.createHash("sha256"));
    });
    // The order of `collectPluginSourceFiles`, which the digest keeps.
    files.sort();
    const hash = crypto.createHash("sha256");
    for (const relative of files) {
      OwnedSynchronousProcess.checkpoint();
      const input = path.join(root, relative);
      // Skip a departed entry. A regular replacement supplies its own mode.
      const current = readPluginSourceFile(input);
      if (current === undefined) continue;
      fs.writeFileSync(path.join(scratch, relative), current.bytes, {
        mode: (current.mode & 0o777) | 0o200,
      });
      hashPluginSourceFile(hash, relative, current.bytes);
      if (children !== undefined && children.size !== 0)
        for (
          let parent = path.dirname(relative);
          parent !== ".";
          parent = path.dirname(parent)
        ) {
          const child = children.get(parent);
          if (child !== undefined)
            hashPluginSourceFile(
              child,
              relative.slice(parent.length + 1),
              current.bytes,
            );
        }
    }
    if (
      target !== undefined &&
      RuntimeFilesystem.realpathWitness(source) !== target
    )
      throw new Error(
        `ttsc: plugin source target changed while copying: ${source}`,
      );
    if (children !== undefined)
      for (const [relative, child] of children)
        nested!.digests.set(path.join(source, relative), child.digest("hex"));
    return hash.digest("hex");
  }

  /** Keep POSIX bytes distinct when a physical path has no UTF-8 spelling. */
  function copyInsideSource(destination: string, source: string): boolean {
    const child = RuntimeFilesystem.rawRealpath(destination);
    const parent = RuntimeFilesystem.rawRealpath(source);
    if (child === undefined && parent === undefined)
      return isPathWithin(destination, source);
    return isPathWithin(
      (child ?? Buffer.from(destination)).toString("latin1"),
      (parent ?? Buffer.from(source)).toString("latin1"),
    );
  }

  /** Make the admitted directories of a copy and collect its files. */
  function copyDirectories(
    source: string,
    root: string,
    directory: string,
    scratch: string,
    files: string[],
    visit: (relative: string) => void,
  ): void {
    for (const { entry, name } of readPluginSourceDirectory(
      path.join(root, directory),
    )) {
      OwnedSynchronousProcess.checkpoint();
      const relative = path.join(directory, name);
      if (!takesTtscModuleEntry(source, relative)) continue;
      if (entry.isDirectory()) {
        if (GoSourceInputs.shouldPruneDirectory(name)) continue;
        fs.mkdirSync(path.join(scratch, relative), { recursive: true });
        visit(relative);
        copyDirectories(source, root, relative, scratch, files, visit);
      } else if (entry.isFile() && !GoSourceInputs.shouldOmitSourceFile(name))
        files.push(relative);
    }
  }

  /**
   * Write the native builder's generated workspace and let Go select its
   * version.
   *
   * When `compilerSource` is given, it names the directory in `useDirs` (the
   * build's proven copy, or the declared directory in a selection) of the
   * compiler source the project declared. Go's reading of its `go.mod` must
   * declare the compiler module of the workspace's line or the call throws
   * ({@link SourcePluginAdmission.requireCompilerSource}), and the overlay
   * declaring that compiler module is written as a workspace `replace`
   * directive instead of a `use` entry.
   *
   * @evidence contracts/common.md#principled-implementation Actual manifest records drive managed overlay filtering and replacement admission; Go work use supplies required directives.
   * @evidence contracts/common.md#clear-and-simple-design The writer shares one reader across source/overlay queries and delegates manifest interpretation to Go.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No ancestor workspace or fixed Go version substitutes for this generated workspace; Go errors propagate.
   * @evidence contracts/common.md#meaningful-documentation Native prose states this operation's authority and delegated boundaries; fields retain separate native comments.
   * @evidence contracts/portability.md#os-neutral-implementation Native paths use formatGoWorkPath for Go syntax, and subprocess wrappers preserve native execution.
   * @evidence contracts/performance.md#efficient-algorithms Traverses admitted overlay/replacement records and emits complete workspace text; delegated Go commands process manifests.
   * @evidence contracts/performance.md#reuse-equivalent-work Admission and rendering read a directory once per write. Only the reader can reuse a parse across writes, after reading current bytes.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Workspace files belong to the caller's scratch; captures are released by spawnGoTool and module records by the reader's enclosing load.
   */
  export function writeGoWork(
    scratchDir: string,
    useDirs: readonly string[],
    goBinary: string,
    pluginName: string,
    env: NodeJS.ProcessEnv,
    reader?: GoModReader,
    compilerSource?: string,
    projectRoot?: string,
    additionalProjectRoots?: readonly string[],
  ): void {
    const goModReader =
      reader ??
      createGoModReader(
        goBinary,
        pluginName,
        env,
        undefined,
        undefined,
        projectRoot,
      );
    const sourceInfo = goModReader.read(scratchDir);
    // Reuse the module names only while planning this file (#3051). The
    // reader opens the manifest even when it already knows its syntax.
    const modules = new Map([[scratchDir, sourceInfo.modulePath]]);
    const moduleOf = (dir: string): string | null => {
      const known = modules.get(dir);
      if (known !== undefined) return known;
      const name = goModReader.read(dir).modulePath;
      modules.set(dir, name);
      return name;
    };
    if (
      sourceInfo.modulePath !== TTSC_GO_MODULE_PATH &&
      sourceInfo.replacements.length !== 0
    ) {
      const overlays = new Set<string>();
      for (const dir of useDirs) {
        OwnedSynchronousProcess.checkpoint();
        const name = moduleOf(dir);
        if (name !== null) overlays.add(name);
      }
      SourcePluginAdmission.requireSourceReplacements(
        sourceInfo.replacements,
        overlays,
        pluginName,
      );
    }
    // A project's own compiler source (`TTSC_TSGO_SOURCE`) is the module the
    // bridges, shims and the ttsc module require at ttsc's pinned version. It
    // becomes a workspace replacement as well, which overrides that version in
    // every module of the build, the ttsc root's included.
    const compilerModule = SourcePluginAdmission.COMPILER_MODULE_7_1;
    // Go reads the directory the build compiles, a proven copy in a build;
    // the refusal names the directory the project declared.
    if (compilerSource !== undefined)
      SourcePluginAdmission.requireCompilerSource(
        SourcePluginWorkspace.compilerSource(env) ?? compilerSource,
        moduleOf(compilerSource),
        compilerModule,
        CompilerLine.NEWEST,
      );
    const useLines = ["\t."];
    const replaceLines: string[] = [];
    let ttscRoot: string | undefined;
    for (const dir of useDirs) {
      OwnedSynchronousProcess.checkpoint();
      const modulePath = moduleOf(dir);
      if (
        modulePath === compilerModule ||
        (modulePath !== null &&
          SourcePluginAdmission.isManagedShimModule(modulePath))
      ) {
        replaceLines.push(`replace ${modulePath} => ${formatGoWorkPath(dir)}`);
      } else if (
        sourceInfo.modulePath !== TTSC_GO_MODULE_PATH ||
        (modulePath !== null &&
          !SourcePluginAdmission.isManagedModule(modulePath))
      ) {
        const location = formatGoWorkPath(dir);
        useLines.push(`\t${location}`);
        if (modulePath === TTSC_GO_MODULE_PATH) ttscRoot ??= location;
      }
    }
    replaceLines.sort();
    if (ttscRoot !== undefined)
      replaceLines.unshift(
        `replace ${TTSC_GO_MODULE_PATH} v0.0.0 => ${ttscRoot}`,
      );
    const replaceBlock =
      replaceLines.length === 0 ? "" : `\n\n${replaceLines.join("\n")}\n`;
    const goWork = `use (\n${useLines.join("\n")}\n)${replaceBlock}`;
    OwnedSynchronousProcess.checkpoint();
    fs.writeFileSync(path.join(scratchDir, "go.work"), goWork, "utf8");
    // The Go tool sets the workspace's `go` directive: `go work use` raises it to
    // what every listed module declares. A fixed directive rejects a module that
    // declares a patch release (`go 1.26.0` against `go 1.26`), and a module the
    // selected toolchain is too old for fails here with Go's own error. A cold
    // build runs it after package selection did, because the two workspaces list
    // different modules: selection reads the overlays in place, and a build adds
    // its contributors and compiles copies.
    GoEnvironmentReading.reportWorkspaceSettings(
      goBinary,
      scratchDir,
      env,
      projectRoot,
      additionalProjectRoots,
      (witness) => projectWorkspaceGoEnvironmentFile(scratchDir, env, witness),
    );
    const settled = spawnGoTool(goBinary, ["work", "use"], {
      cwd: scratchDir,
      projectRoot,
      additionalProjectRoots,
      encoding: "utf8",
      env: GoSourceInputs.goBuildEnv(goBinary, undefined, env),
      windowsHide: true,
    });
    OwnedSynchronousProcess.checkpoint();
    if (settled.error) {
      throw new Error(
        goSpawnFailureMessage(
          `setting the Go workspace version for plugin "${pluginName}"`,
          pluginName,
          goBinary,
          scratchDir,
          settled.error,
        ),
      );
    }
    if (settled.status !== 0) {
      throw new Error(
        `ttsc: setting the Go workspace version for plugin "${pluginName}" failed:\n${goCommandFailure(settled)}`,
      );
    }
  }

  interface GoModReplacement {
    readonly modulePath: string;
  }

  interface GoModInfo {
    readonly modulePath: string | null;
    readonly replacements: readonly GoModReplacement[];
    readonly directives: NonNullable<GoModJson["Replace"]>;
  }

  /**
   * One selected-context manifest reader.
   *
   * @evidence contracts/common.md#principled-implementation Records are actual Go observations owned by the selected tool/environment context.
   * @evidence contracts/common.md#clear-and-simple-design One read method exposes only module identity and replacement policy inputs.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts This type does not certify filesystem stability or manufacture compiler metadata.
   * @evidence contracts/common.md#meaningful-documentation Native prose states this operation's authority and delegated boundaries; fields retain separate native comments.
   * @evidence contracts/portability.md#os-neutral-implementation The supplied directory uses native spelling.
   * @evidence contracts/performance.md#efficient-algorithms This type executes no algorithm.
   * @evidence contracts/performance.md#reuse-equivalent-work Reuse belongs to createGoModReader and its caller's load scope.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The type acquires no handles; the actual reader owns its record map.
   */
  export interface GoModReader {
    /**
     * Observe the module at this native directory within the reader context.
     * The optional diagnostic owner overrides the creating caller's label only;
     * it changes no selected-tool, environment or byte-content authority.
     * `beforeGo` runs right before the reader starts Go and not at all when it
     * already holds the answer, so a caller can refuse a moved toolchain
     * without observing it for a read that asks Go nothing.
     *
     * @evidence contracts/common.md#principled-implementation The signature associates a native directory with the selected reader's Go-owned module and replacement observation.
     * @evidence contracts/common.md#clear-and-simple-design A directory and optional diagnostic label expose manifest policy without treating the label as native cache authority.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts The signature supplies no parser, alternate selection policy or stability certificate.
     * @evidence contracts/common.md#meaningful-documentation Native prose states selected-context result ownership and the optional caller label, which changes failure attribution only.
     * @evidence contracts/portability.md#os-neutral-implementation The directory is a native filesystem path; its resolution belongs to the implementing reader.
     * @evidence contracts/performance.md#efficient-algorithms A method signature executes no algorithm; createGoModReader owns acquisition and parsing.
     * @evidence contracts/performance.md#reuse-equivalent-work Implementations supply observations within their selected tool/environment scope; this signature establishes no cross-context memo.
     * @evidence contracts/performance.md#bound-retention-and-release-resources The signature acquires no resource; record retention belongs to the reader's enclosing load or materialized build.
     */
    read(
      dir: string,
      diagnosticPlugin?: string,
      beforeGo?: () => void,
    ): GoModInfo;
  }

  interface GoModJson {
    readonly Module?: {
      readonly Path?: string;
    };
    readonly Require?: readonly {
      readonly Path?: string;
      readonly Version?: string;
    }[];
    readonly Replace?: readonly {
      readonly Old?: {
        readonly Path?: string;
        readonly Version?: string;
      };
      readonly New?: {
        readonly Path?: string;
        readonly Version?: string;
      };
    }[];
  }

  /**
   * Read current manifest bytes and share identical Go parses within one pinned
   * selected-tool/load context, including copied scratch modules. An optional
   * registry shares native reader state from the first watch query onward; its
   * owner must keep one fixed effective environment and discard it on retry.
   * Caller views share that native state and syntax, while each default
   * diagnostic label remains with its current caller.
   *
   * An optional record store carries the Go environment-file discovery hint
   * across processes, and the parse of identical bytes by the same Go command
   * (#1729): every launch otherwise ran `go mod edit -json` on an unchanged
   * `go.mod`. A recorded parse is keyed by the manifest bytes, the content
   * identities of the launcher and of the `GOROOT/bin/go` the live `go env
   * -json GOROOT` reports, the `GOENV` file's bytes, and every `GO*`/`CGO_*`
   * variable the command receives. Reuse and publication both require proof
   * of toolchain selection. Without it, Go must parse the current bytes and
   * the reader still checks for changes during that command.
   *
   * A manifest this package ships, recognized by its bytes, needs no Go at all
   * ({@link shippedGoModSyntax}, #2301).
   *
   * @evidence contracts/common.md#principled-implementation Actual go mod edit JSON determines module/replacement identities; current bytes, selected/dispatched-tool metadata and Go's environment-file witness qualify reuse under the existing metadata-distinguishability premise. Environment values are copied at reader creation. Missing go.mod returns the existing empty module observation, and moving tool/manifest inputs cannot publish a parsed record.
   * @evidence contracts/common.md#clear-and-simple-design One factory acquires load-owned native reader state by selected tool; a thin caller view forwards its diagnostic label without duplicating the byte-content map. Current reads and post-parse byte/tool comparisons qualify insertion.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No custom Go manifest parser or global context-insensitive memo is introduced.
   * @evidence contracts/common.md#meaningful-documentation Native prose states this operation's authority and delegated boundaries; fields retain separate native comments.
   * @evidence contracts/portability.md#os-neutral-implementation Native path resolution and temporary cwd avoid deep Windows working-directory limits; the selected tool handles manifest syntax.
   * @evidence contracts/performance.md#efficient-algorithms Reader acquisition performs a selected-tool registry lookup; every nonmissing read qualifies tool/environment metadata and reads current manifest bytes. A cold or stale witness first observes the selected launcher; an unavailable or nonfile launcher skips optional environment acquisition and permits only the actual uncached parse attempt. An observed file lends its same pre-read stat to the witness before acquiring current Go values and GOENV evidence through the common reader, without a GOROOT walk. Only complete native GOENV/GOROOT locations qualify syntax sharing; a dispatched tool is witnessed before parsing. Unavailable native environment acquisition disables syntax sharing while preserving actual parse success or failure. Each distinct byte string that earns stable successful syntax in that tool epoch runs Go mod edit and complete JSON parsing once, then rechecks bytes/tool metadata before caching; copied manifests share that parse. Failed queries remain uncached and report the current caller's diagnostic label.
   * @evidence contracts/performance.md#reuse-equivalent-work The caller may share this reader only within one load and the same pinned tool/effective environment; parsed syntax is never native containment authority. Across loads only a parse recorded under the content identities of the bytes, both Go executables, the GOENV file and the Go variables is reused, and only under a qualified live tool witness. Caller views share native state while preserving failure attribution; diagnostic labels are not syntax cache inputs.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The map retains distinct manifest bytes and parsed syntax for its caller's load/build lifetime; process/output capture cleanup remains delegated.
   */
  export function createGoModReader(
    goBinary: string,
    pluginName: string,
    env: NodeJS.ProcessEnv,
    readers?: Map<string, GoModReader>,
    identities?: PluginContentIdentities.Store,
    projectRoot?: string,
  ): GoModReader {
    const existing = readers?.get(goBinary);
    if (existing !== undefined)
      return {
        read: (dir, diagnosticPlugin = pluginName, beforeGo) =>
          existing.read(dir, diagnosticPlugin, beforeGo),
      };
    // WARNING (#1712): parse identical bytes once in this pinned tool/load
    // context, including early replacement watch projection and copied scratch
    // manifests. The optional registry belongs to one fixed effective environment
    // and one load; it is never shared with a toolchain retry. Always read current bytes;
    // a pathname or metadata-only memo misses manifest edits. Never promote
    // this map to a process cache: tool/environment epochs change Go authority.
    // Fixed variable strings do not freeze GOENV or a dispatched Go executable.
    // Requalify their actual native evidence before every syntax hit; missing
    // environment authority permits a fresh parse only, never positive reuse.
    // WARNING (#1720): diagnostic names are per caller, not a syntax/cache input.
    // Shared views must forward their current label to every failed native read.
    const cache = new Map<string, GoModInfo>();
    const environment = { ...env };
    const relativeEnvironment =
      GoEnvironmentReading.hasRelativeFile(environment);
    let toolWitness: PluginBuildEnvironmentWitness.Record | undefined;
    let toolCwd: string | undefined;
    // The tool part of a recorded parse's identity, formed with each qualified
    // witness; undefined without a store or a provable tool.
    let toolIdentity: unknown;
    const reader: GoModReader = {
      read(dir, diagnosticPlugin = pluginName, beforeGo) {
        OwnedSynchronousProcess.checkpoint();
        const resolved = path.resolve(dir);
        const manifest = path.join(resolved, "go.mod");
        let bytes: Buffer;
        try {
          bytes = fs.readFileSync(manifest);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT")
            return emptyGoModInfo();
          throw error;
        }
        const shipped = recallGoModInfo(shippedGoModSyntax(bytes));
        if (shipped !== undefined) return shipped;
        const cwd = relativeEnvironment
          ? systemTempOutsideProject(projectRoot ?? resolved, [resolved])
          : undefined;
        if (
          toolWitness === undefined ||
          cwd !== toolCwd ||
          !PluginBuildEnvironmentWitness.reusable(toolWitness)
        ) {
          toolCwd = cwd;
          cache.clear();
          const witness: PluginBuildEnvironmentWitness.Record = new Map();
          let launcher: fs.BigIntStats | undefined;
          try {
            launcher = fs.statSync(goBinary, { bigint: true });
          } catch {
            // Unavailable metadata cannot qualify optional syntax reuse.
          }
          if (launcher?.isFile() === true)
            PluginBuildEnvironmentWitness.add(witness, goBinary, launcher);
          else if (path.isAbsolute(goBinary))
            PluginBuildEnvironmentWitness.add(
              witness,
              goBinary,
              launcher ?? null,
            );
          // GOENV can change toolchain selection without changing env strings.
          // Share its existing native discovery owner; do not scan GOROOT here.
          // Do not launch a missing/unobservable tool twice just to learn that
          // optional cache qualification is unavailable (#1712). The actual
          // mod-edit attempt below still owns its current failure or success.
          // A served answer was just checked against the disk, so the check
          // below observes only what this reader adds to its witness.
          const readings = new Map<string, string>();
          const observed =
            launcher?.isFile() === true
              ? GoEnvironmentReading.recorded(
                  goBinary,
                  cwd ??
                    systemTempOutsideProject(projectRoot ?? resolved, [
                      resolved,
                    ]),
                  environment,
                  ["GOROOT"],
                  witness,
                  identities,
                  projectRoot ?? resolved,
                  [resolved],
                  readings,
                  beforeGo,
                )
              : undefined;
          if (
            typeof observed?.GOROOT === "string" &&
            path.isAbsolute(observed.GOROOT)
          )
            PluginBuildEnvironmentWitness.add(
              witness,
              path.join(
                observed.GOROOT,
                "bin",
                process.platform === "win32" ? "go.exe" : "go",
              ),
            );
          GoEnvironmentReading.reportRecovery(witness, resolved);
          const complete =
            typeof observed?.GOROOT === "string" &&
            path.isAbsolute(observed.GOROOT) &&
            typeof observed.GOENV === "string" &&
            (observed.GOENV === "off" || path.isAbsolute(observed.GOENV));
          toolWitness =
            complete &&
            PluginBuildEnvironmentWitness.holds(witness, undefined, readings)
              ? witness
              : undefined;
          toolIdentity =
            toolWitness === undefined ||
            identities === undefined ||
            !PluginBuildEnvironmentWitness.hasToolchainProof(toolWitness)
              ? undefined
              : goModToolIdentity(
                  goBinary,
                  observed!.GOROOT as string,
                  observed!.GOENV as string,
                  environment,
                  identities,
                );
        }
        // UTF-8 decoding is lossy for malformed input. Only identical bytes
        // can share Go syntax, even when Go serializes two inputs identically.
        const byteKey = bytes.toString("base64");
        const cached = cache.get(byteKey);
        if (cached !== undefined) {
          return cached;
        }
        // WARNING (#1729): a new process asks the record store before running
        // Go on bytes this exact command already parsed. Never key this on a
        // path or on the reader's metadata witness alone.
        // Version 2 admitted parses without proof of toolchain selection (#3277).
        const answer =
          toolIdentity === undefined
            ? undefined
            : [
                3,
                toolIdentity,
                crypto.createHash("sha256").update(bytes).digest("hex"),
              ];
        const recalled =
          answer === undefined
            ? undefined
            : recallGoModInfo(
                PluginLoadAnswers.read(identities, GO_MOD_SYNTAX, answer),
              );
        if (recalled !== undefined) {
          cache.set(byteKey, recalled);
          return recalled;
        }
        beforeGo?.();
        const info = readGoModInfo(
          resolved,
          goBinary,
          diagnosticPlugin,
          environment,
          projectRoot,
          cwd,
        );
        if (!fs.readFileSync(manifest).equals(bytes))
          throw new Error(
            `ttsc: go.mod changed while Go was reading ${manifest}`,
          );
        if (
          info.directives.some(
            ({ New }) =>
              New?.Version === undefined && New?.Path?.includes("\ufffd"),
          ) &&
          hasLossyGoReplacementPath(bytes)
        )
          throw new Error(
            `ttsc: local Go replacement has no UTF-8 path in ${manifest}`,
          );
        if (
          toolWitness !== undefined &&
          PluginBuildEnvironmentWitness.hasChanged(toolWitness)
        )
          throw new Error(
            `ttsc: Go tool or environment changed while reading ${manifest}`,
          );
        // An unavailable environment observation can still execute a fresh Go
        // parse, but it cannot authorize sharing that result on another call.
        // Neither can one of which a hard link moved the change time.
        if (
          toolWitness !== undefined &&
          PluginBuildEnvironmentWitness.reusable(toolWitness)
        ) {
          cache.set(byteKey, info);
          if (answer !== undefined)
            PluginLoadAnswers.write(identities, GO_MOD_SYNTAX, answer, {
              modulePath: info.modulePath,
              directives: info.directives,
            });
        }
        return info;
      },
    };
    readers?.set(goBinary, reader);
    return reader;
  }

  function readGoModInfo(
    dir: string,
    goBinary: string,
    pluginName: string,
    env: NodeJS.ProcessEnv,
    projectRoot = dir,
    cwd = systemTempOutsideProject(projectRoot, [dir]),
  ): GoModInfo {
    if (!fs.existsSync(path.join(dir, "go.mod"))) {
      return emptyGoModInfo();
    }

    // `go mod edit` takes the file as an argument, so the tool runs from a
    // private parent outside the project, normally the system temporary
    // directory, rather than from `dir`: a copy of an external
    // source mirrors its absolute path below the build's scratch directory, and
    // Windows refuses a working directory longer than MAX_PATH even where every
    // path the build itself opens is fine.
    const result = spawnGoTool(
      goBinary,
      ["mod", "edit", "-json", path.join(dir, "go.mod")],
      {
        cwd,
        projectRoot,
        additionalProjectRoots: [dir],
        encoding: "utf8",
        env: GoSourceInputs.goBuildEnv(goBinary, undefined, env),
        windowsHide: true,
      },
    );
    OwnedSynchronousProcess.checkpoint();
    if (result.error) {
      throw new Error(
        goSpawnFailureMessage(
          `reading go.mod for plugin "${pluginName}"`,
          pluginName,
          goBinary,
          cwd,
          result.error,
        ),
      );
    }
    if (result.status !== 0) {
      throw new Error(
        `ttsc: reading go.mod for plugin "${pluginName}" failed:\n${goCommandFailure(result)}`,
      );
    }

    let json: unknown;
    try {
      json = JSON.parse(result.stdout);
    } catch (error) {
      throw new Error(
        `ttsc: reading go.mod for plugin "${pluginName}" returned invalid JSON: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    // A JSON value of another shape is not a manifest without directives: read
    // as one, it would silently drop every replacement the module declares.
    const manifest =
      typeof json === "object" && json !== null && !Array.isArray(json)
        ? (json as GoModJson)
        : undefined;
    const info =
      manifest === undefined
        ? undefined
        : recallGoModInfo({
            modulePath: manifest.Module?.Path ?? null,
            directives: manifest.Replace ?? [],
          });
    if (info === undefined)
      throw new Error(
        `ttsc: reading go.mod for plugin "${pluginName}" returned no module record: ${result.stdout.trim().slice(0, 200)}`,
      );
    return info;
  }

  function emptyGoModInfo(): GoModInfo {
    return {
      modulePath: null,
      directives: [],
      replacements: [],
    };
  }

  /** Answer family of `go mod edit -json` parses (`PluginLoadAnswers`). */
  const GO_MOD_SYNTAX = "go-mod-syntax";

  /**
   * Everything besides the manifest bytes that decides how `go mod edit -json`
   * parses them, by content: the launcher, the `GOROOT/bin/go` the live query
   * reported, the `GOENV` file that can select another toolchain, and the Go
   * variables the command receives. `undefined` when an executable cannot be
   * identified or the file cannot be read, so the parse runs.
   */
  function goModToolIdentity(
    goBinary: string,
    goRoot: string,
    goEnv: string,
    env: NodeJS.ProcessEnv,
    identities: PluginContentIdentities.Store,
  ): unknown {
    const dispatchedPath = path.join(
      goRoot,
      "bin",
      process.platform === "win32" ? "go.exe" : "go",
    );
    // Only an executable the store can prove from metadata may key the record:
    // streaming both executables on a device without a reference would cost
    // more than the parse it replaces.
    const samePath = goBinary === dispatchedPath;
    if (
      !provableFromMetadata(goBinary, identities) ||
      (!samePath && !provableFromMetadata(dispatchedPath, identities))
    )
      return undefined;
    const launcher = runtimeExecutableIdentity(goBinary, identities);
    const dispatched = samePath
      ? launcher
      : runtimeExecutableIdentity(dispatchedPath, identities);
    if (launcher === undefined || dispatched === undefined) return undefined;
    let goEnvFile: string | null;
    if (goEnv === "off") goEnvFile = "off";
    else
      try {
        goEnvFile = crypto
          .createHash("sha256")
          .update(fs.readFileSync(goEnv))
          .digest("hex");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          return undefined;
        goEnvFile = null;
      }
    return [
      1,
      launcher,
      goRoot,
      dispatched,
      goEnv,
      goEnvFile,
      GoSourceInputs.commandVariables(
        GoSourceInputs.goBuildEnv(goBinary, undefined, env),
        "command",
      ),
    ];
  }

  /**
   * Whether the file's stamp is separable from the store's reference on its
   * device, the precondition for proving its bytes from a record.
   */
  function provableFromMetadata(
    file: string,
    identities: PluginContentIdentities.Store,
  ): boolean {
    try {
      return PluginContentIdentities.separable(
        identities.references,
        fs.statSync(file, { bigint: true }),
      );
    } catch {
      return false;
    }
  }

  /**
   * A parse of `go mod edit -json`, fresh or recorded, or `undefined` when the
   * value does not have its shape.
   */
  function recallGoModInfo(value: unknown): GoModInfo | undefined {
    if (typeof value !== "object" || value === null) return undefined;
    const record = value as { modulePath?: unknown; directives?: unknown };
    if (
      (record.modulePath !== null && typeof record.modulePath !== "string") ||
      !Array.isArray(record.directives) ||
      !record.directives.every(isReplaceDirective)
    )
      return undefined;
    const directives = record.directives as NonNullable<GoModJson["Replace"]>;
    return {
      modulePath: record.modulePath,
      directives,
      replacements: directives
        .map(jsonReplacementToGoModReplacement)
        .filter((replacement) => replacement !== null),
    };
  }

  function isReplaceDirective(value: unknown): boolean {
    if (typeof value !== "object" || value === null) return false;
    const directive = value as Record<string, unknown>;
    return [directive.Old, directive.New].every(
      (side) =>
        side === undefined ||
        (typeof side === "object" &&
          side !== null &&
          ["Path", "Version"].every((key) => {
            const field = (side as Record<string, unknown>)[key];
            return field === undefined || typeof field === "string";
          })),
    );
  }

  function jsonReplacementToGoModReplacement(
    replacement: NonNullable<GoModJson["Replace"]>[number],
  ): GoModReplacement | null {
    const modulePath = replacement.Old?.Path;
    if (modulePath === undefined) {
      return null;
    }
    return {
      modulePath,
    };
  }

  /**
   * Describe a failed Go launch without confusing missing cwd and missing tool.
   *
   * @evidence contracts/common.md#principled-implementation ENOENT means missing toolchain only when the selected absolute executable is not present; other failures retain executable/cwd/system error.
   * @evidence contracts/common.md#clear-and-simple-design One diagnostic adapter serves workspace and build commands.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing cwd is not mislabeled as a missing compiler.
   * @evidence contracts/common.md#meaningful-documentation Native prose states this operation's authority and delegated boundaries; fields retain separate native comments.
   * @evidence contracts/portability.md#os-neutral-implementation Native absolute-path/existence checks respect OS path semantics and original error codes.
   * @evidence contracts/performance.md#efficient-algorithms Fixed error/path checks and diagnostic text construction delegate native lookup costs.
   * @evidence contracts/performance.md#reuse-equivalent-work Current failure observations are interpreted independently, with no diagnostic cache.
   * @evidence contracts/performance.md#bound-retention-and-release-resources No native handle or retained failure registry is acquired.
   */
  export function goSpawnFailureMessage(
    action: string,
    pluginName: string,
    goBinary: string,
    cwd: string,
    error: Error,
  ): string {
    if (
      (error as NodeJS.ErrnoException).code === "ENOENT" &&
      !(path.isAbsolute(goBinary) && fs.existsSync(goBinary))
    ) {
      return goToolchainNotFoundMessage(pluginName);
    }
    return `ttsc: ${action} failed to spawn ${goBinary} in ${cwd}: ${error.message}`;
  }

  function goToolchainNotFoundMessage(pluginName: string): string {
    return (
      `ttsc: building plugin "${pluginName}" failed because the Go toolchain was not found. ` +
      `Reinstall ttsc with optional dependencies so the bundled Go compiler is present, ` +
      `or set TTSC_GO_BINARY to an absolute path.`
    );
  }

  /**
   * The directory `TTSC_TSGO_SOURCE` names in env: the source of the Go module
   * the project's own compiler was built from, which plugin and compiler hosts
   * then build against in place of the revision ttsc pins. An existing symbolic
   * link or junction is followed to its physical directory, so the key, copy,
   * watch and report name one real directory. Missing targets and POSIX targets
   * without a UTF-8 spelling retain the declaration for native lookups.
   * Undefined when the variable is unset or empty. A relative path is refused,
   * since the builds of one load run from different working directories.
   *
   * @evidence contracts/common.md#principled-implementation The variable is read from the load's effective environment, as TTSC_TSGO_BINARY is, so a programmatic env override declares the source for exactly the builds it selects the compiler for. Native resolution supplies the physical path when it is representable. Otherwise the existing lexical path remains the I/O address and the host input proof compares the target witness separately.
   * @evidence contracts/common.md#clear-and-simple-design One accessor owns the variable's reading, its absolute-path rule and best-effort physical resolution; every overlay list, watch projection and the workspace writer ask it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A relative value is refused instead of being resolved against whichever working directory a caller happens to have; failed realpath keeps the resolved lexical spelling rather than fabricating a physical path.
   * @evidence contracts/common.md#meaningful-documentation States what the directory is, when lexical spelling remains the I/O address, the undefined result and why a relative path is refused.
   * @evidence contracts/portability.md#os-neutral-implementation SidecarEnvironment.read applies the platform's variable-name policy, path.isAbsolute and path.resolve apply the native path grammar, and the native realpath witness distinguishes POSIX byte paths from directly usable strings.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One environment read, path normalization and native realpath lookup own no population-processing strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller owns a mutable environment and links may change, so no earlier reading has a validity identity to reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no state, handle or task.
   */
  export function compilerSource(env: NodeJS.ProcessEnv): string | undefined {
    const declaration = compilerSourceDeclaration(env);
    if (declaration === undefined) return undefined;
    try {
      const target = RuntimeFilesystem.realpathWitness(declaration);
      return RuntimeFilesystem.rawRealpath(target) === undefined
        ? target
        : declaration;
    } catch {
      return declaration;
    }
  }

  /**
   * Read the lexical compiler source declaration before resolving its links.
   *
   * @evidence contracts/common.md#principled-implementation Preserves the absolute address whose current target selects the compiler.
   * @evidence contracts/common.md#clear-and-simple-design The physical source accessor and watch input selection share the environment read and validation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A relative declaration fails under the existing working-directory contract.
   * @evidence contracts/common.md#meaningful-documentation Separates the reported declaration from the physical build root.
   * @evidence contracts/portability.md#os-neutral-implementation Uses native path grammar and environment-name identity.
   * @evidence contracts/performance.md#efficient-algorithms Performs one environment lookup and lexical normalization without reading the source tree.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Reads the caller's current environment each time.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no state or handle.
   */
  export function compilerSourceDeclaration(
    env: NodeJS.ProcessEnv,
  ): string | undefined {
    const value = SidecarEnvironment.read(
      env,
      SourcePluginAdmission.COMPILER_SOURCE_ENV,
    );
    if (value === undefined || value === "") return undefined;
    if (!path.isAbsolute(value))
      throw new Error(
        `ttsc: ${SourcePluginAdmission.COMPILER_SOURCE_ENV} must be an absolute ` +
          `directory path, not ${JSON.stringify(value)}.`,
      );
    return path.resolve(value);
  }

  /**
   * The overlay modules of a build or selection: base, the caller's ttsc and
   * shim overlays, with the project's compiler source when env declares one. As
   * an overlay the source is keyed, copied into the scratch tree and proven
   * against its key exactly as ttsc's own modules are, and {@link writeGoWork}
   * replaces the compiler module with it. Reporting among `pluginSources` and
   * watching do not come from the overlay list because ttsc's own overlays are
   * omitted from both; `loadProjectPlugins` adds the declared source to its
   * watch interests and build directories separately because it lies outside
   * the installed package. Without a declared source this is base itself.
   *
   * @evidence contracts/common.md#principled-implementation Overlays are the existing class of source outside the plugin that the builder keys, copies into the scratch tree and proves against its key, and writeGoWork replaces the compiler module with the declared overlay. Reporting among pluginSources and watching do not come from the overlay list because ttsc's own overlays are omitted from both; loadProjectPlugins adds the declared source to its watch interests and build directories because it lies outside the installed package. The premise is that every consumer of the overlay list calls this with the same environment, which the load's shared reading and the selection's helper provide.
   * @evidence contracts/common.md#clear-and-simple-design The caller keeps its own base list, and this adds at most one directory to it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Without a declared source the caller's list is returned itself, so no existing key, copy or watch changes.
   * @evidence contracts/common.md#meaningful-documentation States what joining the overlays buys, who replaces the module, and the undeclared result.
   * @evidence contracts/portability.md#os-neutral-implementation Delegates the variable and path reading to compilerSource; the sort is the code-unit order the other overlay lists use.
   * @evidence contracts/performance.md#efficient-algorithms Copies and sorts the base list only when a source is declared; overlay lists hold tens of entries.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Recomputed from the current environment on each call; the load shares the resulting list through its readings.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The result is the caller's; nothing is retained.
   */
  export function withCompilerSource(
    base: readonly string[],
    env: NodeJS.ProcessEnv,
  ): readonly string[] {
    const source = compilerSource(env);
    return source === undefined ? base : [...base, source].sort();
  }

  /**
   * Discover the installed native compiler/shim module overlays of a compiler
   * target. Include the ttsc module, its bridges and their public facades.
   *
   * @evidence contracts/common.md#principled-implementation Existing ttsc and target shim go.mod files enter overlay selection under shared directory pruning policy; each line's tree is a separate directory, so one target's modules never enter another's workspace.
   * @evidence contracts/common.md#clear-and-simple-design One recursive walker gathers modules and one sort stabilizes ordering.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No guessed list of shim modules replaces current filesystem discovery.
   * @evidence contracts/common.md#meaningful-documentation Native prose states this operation's authority and delegated boundaries; fields retain separate native comments.
   * @evidence contracts/portability.md#os-neutral-implementation Native fs/path operations retain platform spelling and directory kinds.
   * @evidence contracts/performance.md#efficient-algorithms Visits admitted directory entries recursively and sorts discovered module paths; lookup and path-byte costs remain delegated.
   * @evidence contracts/performance.md#reuse-equivalent-work Each call observes installed layout afresh; contextual module readers separately reuse manifest content observations.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Directory arrays/path strings live only for this call/result; synchronous fs calls retain no open handle.
   */
  export function findTtscOverlayDirs(): readonly string[] {
    const dirs: string[] = [];
    if (fs.existsSync(path.join(ttscRoot, "go.mod"))) {
      dirs.push(ttscRoot);
    }
    for (const tree of ["shim", "bridge"]) {
      const root = path.join(ttscRoot, tree);
      if (fs.existsSync(root)) walkForGoMod(root, dirs);
    }
    dirs.sort();
    return dirs;
  }

  function walkForGoMod(dir: string, out: string[]): void {
    OwnedSynchronousProcess.checkpoint();
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    let hasGoMod = false;
    for (const entry of entries) {
      OwnedSynchronousProcess.checkpoint();
      if (entry.isFile() && entry.name === "go.mod") {
        hasGoMod = true;
      }
    }
    if (hasGoMod) {
      out.push(dir);
    }
    for (const entry of entries) {
      OwnedSynchronousProcess.checkpoint();
      if (!entry.isDirectory()) continue;
      if (GoSourceInputs.shouldPruneDirectory(entry.name)) continue;
      walkForGoMod(path.join(dir, entry.name), out);
    }
  }

  const TTSC_GO_MODULE_PATH = "github.com/samchon/ttsc/packages/ttsc";
}
