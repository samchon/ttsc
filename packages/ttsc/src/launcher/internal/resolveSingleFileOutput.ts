import path from "node:path";

import { readProjectConfig } from "../../compiler/internal/project/readProjectConfig";
import { normalizeCompilerEnumValue } from "../../flags/normalizeCompilerEnumValue";
import { readCompilerOptionValues } from "../../flags/readCompilerOptionValues";
import { resolvePhysicalPath } from "../../internal/pathIdentity/resolvePhysicalPath";
import type { ITtscParsedProjectConfig } from "../../structures/internal/ITtscParsedProjectConfig";

/**
 * Resolves the only file that positional `ttsc <source>` can materialize in the
 * user's tree.
 *
 * The compiler itself emits into a private temporary directory. The launcher
 * then copies one transformed JavaScript file to this path, so project-mode
 * declaration, map, build-info, outFile, and broad outDir products are not
 * positional outputs. Explicit output mirrors cwd for contained sources and
 * uses the source basename for outside-layout or different-volume sources. A
 * supplied invocation project owns placement without resolving the original
 * locator again. Forwarded JSX uses the supplied native argv frames and does
 * not expand response-file requests here. CLI enum normalization; an explicit
 * reset selects the default suffix instead of reviving the configured JSX.
 * Placement-setting read failures use the no-project fallback; that fallback
 * does not certify a successful build or valid configuration. Physical spelling
 * is a current native observation, not a pinned filesystem object.
 *
 * @evidence contracts/common.md#principled-implementation CLI output wins over the selected project output; a contained cwd-relative source mirrors its layout while an outside-layout or cross-volume source uses its basename inside that explicit root. Supported extensions choose the emitted suffix, and physical root/file relation preserves configured project layout through links.
 * @evidence contracts/common.md#clear-and-simple-design Output placement delegates project settings and isolates containment, extension and forwarded-option readers; it does not materialize compiler side products.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Basename placement for files outside the project root is a supported positional-output rule; no fixture path or transformed-content special case decides the destination.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish the one copied JavaScript artifact from private build products; the physical-path comment explains why lexical aliases are insufficient.
 * @evidence contracts/portability.md#os-neutral-implementation Native path operations and shared physical resolution handle volumes, separators and links; containment checks reject absolute cross-volume relatives without unconditional case folding.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Project settings, forwarded-option maps and physical-identity contexts are call-local; delegated readers/probes own native handles and completion. The returned path belongs to the caller, and this planner retains no result history or watcher.
 * @evidence contracts/performance.md#efficient-algorithms Placement delegates project/config-chain discovery/parsing, forwarded argv-frame/scalar selection and optional physical identity resolution, including native case-query costs. The frame reader retains response requests as data without opening them. Path/extension work also processes string bytes; fixed outer branch count does not bound those input scans or IO latency.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This planner computes current placement and keeps no cross-call result memo. Project/config/argv/identity owners define any delegated reuse; mutable native observations cannot be certified by caching this path alone.
 */
export function resolveSingleFileOutput(
  options: {
    cliOutDir?: string;
    cwd: string;
    file: string;
    passthrough?: readonly string[];
    tsconfig?: string;
  },
  selectedProject?: ITtscParsedProjectConfig,
): string {
  const project = readProjectSettings(options, selectedProject);
  const forwarded = readCompilerOptionValues(options.passthrough).values;
  const rawJsx = forwarded.has("jsx") ? forwarded.get("jsx") : project?.jsx;
  const extension = singleFileJavaScriptExtension(
    options.file,
    typeof rawJsx === "string" ? rawJsx : undefined,
  );
  const jsBasename =
    path.basename(options.file).replace(/\.(?:[cm]?tsx?|jsx)$/i, "") +
    extension;

  if (options.cliOutDir) {
    const relative = path.relative(options.cwd, options.file);
    const jsRelative = isOutsideSingleFileLayout(relative)
      ? jsBasename
      : relative.slice(0, relative.length - path.extname(relative).length) +
        extension;
    return path.resolve(options.cwd, options.cliOutDir, jsRelative);
  }

  // `--outDir null` clears the configured directory.
  if (project?.outDir !== undefined && forwarded.get("outDir") !== null) {
    // The project resolves to its physical directory, while the file is spelled
    // as the cwd reaches it. Related as spelled through a link, the file lies
    // outside `rootDir` and its mirrored place is lost, so both are related as
    // the filesystem names them.
    const fromRoot = path.relative(
      resolvePhysicalPath(project.rootDir),
      resolvePhysicalPath(options.file),
    );
    if (fromRoot !== "" && !isOutsideSingleFileLayout(fromRoot)) {
      const jsRelative =
        fromRoot.slice(0, fromRoot.length - path.extname(fromRoot).length) +
        extension;
      return path.resolve(project.outDir, jsRelative);
    }
    return path.resolve(project.outDir, jsBasename);
  }

  return options.file.replace(/\.(?:[cm]?tsx?|jsx)$/i, extension);
}

function readProjectSettings(
  options: { cwd: string; file: string; tsconfig?: string },
  selectedProject?: ITtscParsedProjectConfig,
): { jsx?: string; outDir?: string; rootDir: string } | null {
  try {
    const project =
      selectedProject ??
      readProjectConfig({
        cwd: options.cwd,
        file: options.file,
        tsconfig: options.tsconfig,
      });
    const outDir = project.compilerOptions.outDir;
    const rawRoot = project.compilerOptions.rootDir;
    const rootDir =
      typeof rawRoot === "string" && rawRoot.length !== 0
        ? path.isAbsolute(rawRoot)
          ? rawRoot
          : path.resolve(project.root, rawRoot)
        : project.root;
    const rawJsx = project.compilerOptions.jsx;
    return {
      jsx:
        typeof rawJsx === "string" && rawJsx.length !== 0
          ? (normalizeCompilerEnumValue(rawJsx, "json") ?? undefined)
          : undefined,
      outDir:
        typeof outDir === "string" && outDir.length !== 0 ? outDir : undefined,
      rootDir,
    };
  } catch {
    return null;
  }
}

function isOutsideSingleFileLayout(relative: string): boolean {
  return (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  );
}

function singleFileJavaScriptExtension(
  file: string,
  jsx: string | undefined,
): string {
  switch (path.extname(file).toLowerCase()) {
    case ".mts":
      return ".mjs";
    case ".cts":
      return ".cjs";
    case ".tsx":
    case ".jsx":
      return jsx === "preserve" ? ".jsx" : ".js";
    default:
      return ".js";
  }
}
