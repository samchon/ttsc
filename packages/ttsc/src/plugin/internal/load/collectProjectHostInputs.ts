import { createRequire } from "node:module";
import path from "node:path";

import type { ParsedTexts } from "../../../internal/ParsedTexts";
import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import { PluginPackageResolution } from "./PluginPackageResolution";
import { ProjectPluginEntries } from "./ProjectPluginEntries";
import { moduleResolutionBaseSelects } from "./moduleResolutionBaseSelects";

/**
 * Return config ancestry and package-discovery manifest inputs, including
 * missing nearer candidates that could redirect the selected package later.
 * Discovery uses the selected config directory or explicit pluginConfigDir,
 * matching the entry resolver independently of the compiler's source root.
 *
 * @evidence contracts/common.md#principled-implementation Config ancestry, lexical selection and missing config candidates influence selection; automatic discovery additionally observes nearest manifest and dependency search candidates through the selecting root. The project reader separately states whether these config observations are complete.
 * @evidence contracts/common.md#clear-and-simple-design The collector obtains package resolution from its owner and assembles universal loader inputs, leaving source Program dependencies to the native reference graph.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing candidates are real future selection inputs; farther unconsulted roots are not added as compensating guesses, and explicit plugin lists can avoid automatic discovery.
 * @evidence contracts/common.md#meaningful-documentation Native JSDoc identifies ancestry and missing discovery candidates; the private helper explains the selected-root stopping condition, with paragraph/tag separation following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Native resolve/dirname/join and Node createRequire search paths construct OS-neutral host inputs; package-name slash splitting is package-specifier grammar, not filesystem parsing.
 * @evidence contracts/performance.md#efficient-algorithms Config paths are natively normalized and indexed; discovery additionally walks nearest-manifest ancestors, reads/parses manifest bytes and resolves each direct dependency through Node search roots and physical candidate checks. Candidate generation/query work can repeat before Set deduplication. Final sorting costs depend on unique input count and path-text comparisons; native metadata, path/topology and manifest/name bytes remain part of the cost.
 * @evidence contracts/performance.md#reuse-equivalent-work The operation assembles one shared universal input population for the load; identical candidate paths are retained once by the Set, one project-manifest createRequire instance and its bare-package search-path list are reused across direct dependencies of this call, and an optional caller-owned discovery record captures the resolved project manifest and direct-dependency manifest paths so the same load's entry resolver can reuse those bracketed observations without re-resolving every dependency. A caller that collects again to prove stability shares the manifest's parse through `texts`, and its read once those hold the bytes that caller observed.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The Set and returned array belong to this call, with no cross-call retention or acquired open resource.
 */
export function collectProjectHostInputs(
  project: ITtscParsedProjectConfig,
  includePluginDiscovery: boolean = true,
  pluginConfigDir?: string,
  discovered?: {
    dependencyManifests: Map<string, string | undefined>;
    projectManifest?: PluginPackageResolution.PackageManifest;
    projectPackageJson?: string;
    /** The selected project manifest's spelling among the returned inputs. */
    projectManifestInput?: string;
  },
  texts?: ParsedTexts,
): string[] {
  const inputs = new Set<string>(
    [...project.configPaths, ...(project.configInputs ?? [])].map((file) =>
      path.resolve(file),
    ),
  );
  if (!includePluginDiscovery) return [...inputs].sort();
  const { candidates: manifestCandidates, manifest } =
    PluginPackageResolution.findNearestPackageJsonWithCandidates(
      ProjectPluginEntries.resolvePluginBaseDir(project, pluginConfigDir),
    );
  for (const candidate of manifestCandidates) inputs.add(candidate);
  if (manifest !== undefined) {
    const projectManifest = PluginPackageResolution.readPackageManifest(
      manifest,
      texts,
    );
    const projectRoot = path.dirname(manifest);
    const resolvedManifest =
      discovered === undefined
        ? undefined
        : PluginPackageResolution.resolveRealPath(manifest);
    const samePhysicalRoot =
      resolvedManifest !== undefined &&
      path.dirname(resolvedManifest) === projectRoot;
    if (discovered !== undefined) {
      discovered.projectPackageJson = resolvedManifest;
      discovered.projectManifest = projectManifest;
      discovered.projectManifestInput = path.resolve(manifest);
    }
    if (projectManifest !== undefined) {
      const requireFromManifest = createRequire(manifest);
      let bareSearchPaths: readonly string[] | null | undefined;
      // Discovery asks for the manifest, so a package named like a builtin
      // (`events`, `buffer`) is searched for as any other: asking for the bare
      // name would report no path at all, and its later installation would move
      // no recorded input.
      const searchPathsFor = (packageName: string): readonly string[] => {
        const request = `${packageName}/package.json`;
        if (
          packageName.startsWith(".") ||
          packageName.startsWith("#") ||
          path.isAbsolute(packageName)
        ) {
          return requireFromManifest.resolve.paths(request) ?? [];
        }
        bareSearchPaths ??= requireFromManifest.resolve.paths(request);
        return bareSearchPaths ?? [];
      };
      for (const dependency of PluginPackageResolution.directDependencyNames(
        projectManifest,
      )) {
        const dependencyManifest =
          PluginPackageResolution.resolveDependencyPackageJson(
            dependency,
            projectRoot,
            requireFromManifest,
          );
        // Only record dependency manifests when the lexical project root
        // matches the physical root ProjectPluginEntries resolves from.
        if (samePhysicalRoot) {
          discovered?.dependencyManifests.set(dependency, dependencyManifest);
        }
        for (const candidate of collectDependencyManifestCandidates(
          dependency,
          searchPathsFor(dependency),
          dependencyManifest,
        )) {
          inputs.add(candidate);
        }
        if (dependencyManifest !== undefined) {
          inputs.add(path.resolve(dependencyManifest));
        }
      }
    }
  }
  return [...inputs].sort();
}

/**
 * Record package manifests whose later appearance can redirect discovery: the
 * manifest of each search root's package directory, through the root that
 * selects the manifest discovery read (`moduleResolutionBaseSelects`), or every
 * root when none was found.
 */
function collectDependencyManifestCandidates(
  packageName: string,
  searchPaths: readonly string[],
  selectedManifest: string | undefined,
): string[] {
  const out: string[] = [];
  for (const searchPath of searchPaths) {
    const packageDirectory = path.join(searchPath, ...packageName.split("/"));
    out.push(path.join(packageDirectory, "package.json"));
    if (moduleResolutionBaseSelects(packageDirectory, selectedManifest, []))
      break;
  }
  return out;
}
