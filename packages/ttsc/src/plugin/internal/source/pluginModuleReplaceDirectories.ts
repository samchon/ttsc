import fs from "node:fs";
import path from "node:path";

import { resolvePhysicalPath } from "../../../internal/pathIdentity/resolvePhysicalPath";
import { RuntimeFilesystem } from "../../../launcher/internal/runtime/RuntimeFilesystem";
import { isMissingPathError } from "../../../system/path/isMissingPathError";
import { GoToolResolution } from "./GoToolResolution";
import type { IPluginModuleReplaceDirectory } from "./IPluginModuleReplaceDirectory";
import type { PluginContentIdentities } from "./PluginContentIdentities";
import { SourcePluginWorkspace } from "./SourcePluginWorkspace";
import { resolveGoCompiler } from "./resolveGoCompiler";
import { selectPluginModuleReplaceDirectories } from "./selectPluginModuleReplaceDirectories";

/**
 * The local directories a plugin's Go module needs to track separately or
 * redirect when the build prepares its scratch sources.
 *
 * A `replace` whose target is a filesystem path (Go's rule: absolute, or
 * beginning with `./` or `../`) makes the build compile that directory as the
 * replaced module. A target in the module snapshot is copied and keyed with it.
 * An outside or pruned target supplies its own sources. The key digests it, the
 * load reports its state among `pluginSources`, and a watch observes it.
 * buildSourcePlugin snapshots and proves that target's copy, then anchors the
 * replacement to the copy before compiling. A relative target also has to
 * resolve from the module's own directory, as it does for `go build` there, and
 * not from the scratch copy the build runs in. A non-UTF-8 physical POSIX path
 * cannot supply the string addresses used for selection and copying.
 *
 * The directives are read through `go mod edit -json`, Go's own reading of
 * `go.mod`, not a copy of its grammar. Only the main module's directives count,
 * as Go ignores the `replace` directives of every other module.
 *
 * @param source The original module root for watch selection. A build also
 *   specifies where to read the manifest, keeping relative paths anchored at
 *   the original root when verifying the copy.
 * @param env The build's effective environment.
 * @param goBinary The Go tool the build runs, or `undefined` to resolve it as
 *   the build does.
 * @param identities The load's record store, carried by a reader this call
 *   registers so the load's later reads reuse recorded syntax.
 * @returns External replacements and, for builds, internal paths needing a
 *   rewrite, sorted by module path. Each record carries the replaced module
 *   path and version, the target as `go.mod` spells it, and the target's
 *   absolute path.
 * @throws When an existing manifest cannot be read, on unusable Go query
 *   results, or on a local replacement whose physical path cannot be
 *   represented as UTF-8. A no-marker manifest skips Go parsing here.
 * @evidence contracts/common.md#principled-implementation When the replace marker triggers a query, Go parses its grammar. Unversioned local targets selected outside best-effort root/target spellings are reported, resolving relative paths from the original module; unavailable identity resolution does not certify complete physical containment.
 * @evidence contracts/common.md#clear-and-simple-design A cheap no-replace scan avoids unnecessary parsing; the common selected-tool/load reader owns Go syntax, and this operation owns current physical containment.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The implementation uses Go's supported mod-edit interface instead of a handwritten grammar or special-casing particular dependency names.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain external versus internal replacement ownership, original-directory resolution and returned spellings; failure behavior is documented.
 * @evidence contracts/portability.md#os-neutral-implementation Native Go path syntax and physical-path resolution determine containment. POSIX byte paths are qualified before use, and a missing suffix retains established best-effort behavior after its existing ancestry is checked.
 * @evidence contracts/performance.md#efficient-algorithms Full manifest read/UTF-8 marker scan can skip Go parsing. Otherwise selected-tool reader acquisition and a current manifest read precede a pass over all parsed directives, not only returned ones. Equivalent bytes share Go JSON acquisition only in the supplied fixed-environment load registry; a new syntax record pays native tool/env/capture and full JSON costs; each selected local target uses native best-effort identity resolution, which can traverse ancestors/probe case. Sorting returned module/version strings processes their bytes, with complete manifest/output/path arrays retained transiently and no replacement content digest scan here.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work The optional pinned-tool/load reader or registry shares Go parsing of identical current bytes with package observation and workspace creation. Physical replacement containment is recomputed every call, never borrowed from that syntax memo.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This operation acquires no retained handle; the supplied load registry retains syntax readers until its caller releases the load. Without it the reader is call-owned. Native capture cleanup remains delegated and can fail; current physical identity contexts are call-owned and returned directories do not pin future state.
 */
export function pluginModuleReplaceDirectories(
  source: string | { moduleRoot: string; manifestDirectory: string },
  env: NodeJS.ProcessEnv,
  goBinary?: string,
  reader?: SourcePluginWorkspace.GoModReader,
  readers?: Map<string, SourcePluginWorkspace.GoModReader>,
  identities?: PluginContentIdentities.Store,
  projectRoot?: string,
): IPluginModuleReplaceDirectory[] {
  const root = path.resolve(
    typeof source === "string" ? source : source.moduleRoot,
  );
  const manifest =
    typeof source === "string" ? root : path.resolve(source.manifestDirectory);
  let text: string;
  try {
    text = fs.readFileSync(path.join(manifest, "go.mod"), "utf8");
  } catch (error) {
    if (isMissingPathError(error)) return [];
    throw error;
  }
  // Every `replace` directive spells the word, so a file without it has none,
  // and Go need not be run to read it. A file with it is read by Go itself.
  if (!text.includes("replace")) return [];
  const go =
    goBinary ??
    GoToolResolution.resolveGoToolForBuild(
      resolveGoCompiler(env).binary,
      env,
      root,
    );
  const parsed = (
    reader ??
    // WARNING (#1739): the first reader registered for a Go binary serves the
    // whole load, so it must carry the load's record store, or every later
    // reader request of the load gets a store-less one and the go.mod syntax
    // records are never read or written.
    SourcePluginWorkspace.createGoModReader(
      go,
      root,
      env,
      readers,
      identities,
      projectRoot,
    )
  ).read(manifest);
  // Parsed syntax may be shared; physical containment is current native state
  // and must be recomputed even when these manifest bytes are unchanged.
  return selectPluginModuleReplaceDirectories(
    root,
    parsed.directives,
    resolveReplacementPath,
    typeof source !== "string",
  );
}

/** Qualify the existing target or ancestry before using a string spelling. */
function resolveReplacementPath(location: string): string {
  if (process.platform === "win32") return resolvePhysicalPath(location);
  // Go checks an absolute replacement's literal lookup, but joins its manifest
  // and package paths with filepath.Join. Require both lookups to agree before
  // moving the replacement into the build's snapshot.
  if (/(?:^|\/)\.\.(?:\/|$)/.test(location)) {
    let native: string;
    try {
      native = RuntimeFilesystem.realpathWitness(location);
      if (
        !native.includes("\0") &&
        native === RuntimeFilesystem.realpathWitness(path.resolve(location))
      )
        return native;
    } catch {
      // A missing literal or joined lookup cannot qualify the replacement.
    }
    throw new Error(
      `ttsc: local Go replacement has no consistent physical path: ${location}`,
    );
  }
  let current = location;
  for (;;) {
    let physical: string | undefined;
    try {
      physical = RuntimeFilesystem.realpathWitness(current);
    } catch {
      // The original resolution permits missing or unavailable components.
    }
    if (physical !== undefined) {
      if (physical.includes("\0"))
        throw new Error(
          `ttsc: local Go replacement has no UTF-8 physical path: ${location}`,
        );
      return current === location
        ? physical
        : resolvePhysicalPath(
            path.join(physical, path.relative(current, location)),
          );
    }
    const parent = path.dirname(current);
    if (parent === current) return location;
    current = parent;
  }
}
