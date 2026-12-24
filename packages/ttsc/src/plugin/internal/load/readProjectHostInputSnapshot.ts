import path from "node:path";

import { readProjectConfig } from "../../../compiler/internal/project/readProjectConfig";
import { ParsedTexts } from "../../../internal/ParsedTexts";
import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import { DiscoveryManifestProjection } from "./DiscoveryManifestProjection";
import { HostInputMetadataSignatures } from "./HostInputMetadataSignatures";
import { HostInputObservationPhase } from "./HostInputObservationPhase";
import type { ProjectPluginEntries } from "./ProjectPluginEntries";
import { collectProjectHostInputs } from "./collectProjectHostInputs";
import { hashHostInputPaths } from "./hashHostInputPaths";
import { realpathHostInputPaths } from "./realpathHostInputPaths";

/**
 * Read one project configuration while its complete discovery surface remains
 * unchanged. The first selection names the input set, and a second one inside
 * equal metadata and physical paths of that set proves it. Both, the hashes and
 * discovery take one reading of each file, so what the load decides is what it
 * records, and the disk is asked again only when the load ends and the hashes
 * are revalidated (samchon/ttsc#2482). That end cannot see a file that came and
 * left in between, which only the metadata of this bracket shows. A repeatedly
 * changing project is still returned so compilation can make progress, but
 * without any cache proof for the ambiguous snapshot.
 *
 * @param options What selects the project, and whether plugins are discovered.
 * @param observe Reads the metadata of the inputs before and after the second
 *   selection.
 * @evidence contracts/common.md#principled-implementation Hashes, discovery and the returned project come from one reading of each file, and equal metadata and physical paths around the second selection show that every existence it asked about held still.
 * @evidence contracts/common.md#clear-and-simple-design One bracket proves the whole selection; an input only the second selection names has no earlier value to equal, so the two sets need no comparison of their own.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Three moved brackets give up every proof instead of blessing the last reading, and an input whose metadata cannot be read never counts as unchanged.
 * @evidence contracts/common.md#meaningful-documentation The prose states what the bracket shows that the later revalidation cannot, and the result of a project that keeps changing.
 * @evidence contracts/portability.md#os-neutral-implementation Native resolved paths, bigint metadata and physical paths are compared as each platform reports them.
 * @evidence contracts/performance.md#efficient-algorithms Two selections, one hash of each input and two metadata readings of each; an attempt repeats only when an input moved, at most twice.
 * @evidence contracts/performance.md#reuse-equivalent-work Both selections and the hashes share the bytes and values of one attempt, and the discovery readings go to the entry resolver.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Texts and signatures live for one attempt; only the snapshot is returned.
 */
export function readProjectHostInputSnapshot(
  options: {
    cwd?: string;
    file?: string;
    includePluginDiscovery: boolean;
    pluginConfigDir?: string;
    projectRoot?: string;
    tsconfig?: string;
  },
  observe: (
    files: readonly string[],
  ) =>
    | Record<string, string>
    | undefined = HostInputMetadataSignatures.observeAll,
): {
  discovery?: ProjectPluginEntries.DiscoveryReadings;
  /** Discovery projections of the manifests discovery alone read. */
  discoveryManifestProjections: Record<string, string>;
  hostInputHashes: Record<string, string | null>;
  hostInputRealpaths: Record<string, string | null>;
  hostInputs: string[];
  project: ITtscParsedProjectConfig;
} {
  const { includePluginDiscovery, pluginConfigDir, ...projectOptions } =
    options;
  const observedInputs = new Set<string>();
  for (let attempt = 1; ; attempt++) {
    const texts = new ParsedTexts();
    const select = (
      discovered?: Parameters<typeof collectProjectHostInputs>[3],
    ) => {
      const project = readProjectConfig(projectOptions, undefined, texts);
      const hostInputs = collectProjectHostInputs(
        project,
        includePluginDiscovery,
        pluginConfigDir,
        discovered,
        texts,
      );
      for (const input of hostInputs) observedInputs.add(input);
      return { hostInputs, project };
    };
    const first = select();
    const signatures = observe(first.hostInputs);
    const phase = HostInputObservationPhase.create({
      readFile: (file, noFollow) => texts.bytes(String(file), noFollow),
    });
    const hostInputHashes = hashHostInputPaths(first.hostInputs, phase);
    const hostInputRealpaths = realpathHostInputPaths(first.hostInputs, phase);
    const discovered = includePluginDiscovery
      ? {
          dependencyManifests: new Map<string, string | undefined>(),
          projectManifestInput: undefined as string | undefined,
          texts,
        }
      : undefined;
    const { hostInputs, project } = select(discovered);
    const settled = observe(hostInputs);
    if (
      signatures !== undefined &&
      settled !== undefined &&
      heldStill(signatures, settled) &&
      heldStill(
        hostInputRealpaths,
        realpathHostInputPaths(hostInputs, HostInputObservationPhase.create()),
      )
    )
      return {
        discovery: discovered,
        discoveryManifestProjections: discoveryManifestProjection(
          discovered?.projectManifestInput,
          texts,
          project,
        ),
        hostInputHashes,
        hostInputRealpaths,
        hostInputs,
        project,
      };
    if (attempt === 3)
      return {
        discoveryManifestProjections: {},
        hostInputHashes: {},
        hostInputRealpaths: {},
        hostInputs: [...observedInputs].sort(),
        project,
      };
  }
}

/**
 * The discovery projection of the project manifest discovery read, keyed by its
 * input spelling, taken from the bytes whose hash the snapshot records
 * (`DiscoveryManifestProjection`). None when discovery read no manifest, or
 * when the project configuration also reads the manifest, whose reader is not
 * bounded by the discovery member set. The package lookup of an `extends` reads
 * only `name` and `exports` of the scope around the config, and discovery's set
 * holds both.
 */
function discoveryManifestProjection(
  manifest: string | undefined,
  texts: ParsedTexts,
  project: ITtscParsedProjectConfig,
): Record<string, string> {
  if (manifest === undefined) return {};
  const bytes = texts.bytes(manifest);
  if (
    bytes === undefined ||
    (project.configPackageInputs?.get(manifest) !== "scope" &&
      [...project.configPaths, ...(project.configInputs ?? [])].some(
        (file) => path.resolve(file) === manifest,
      ))
  )
    return {};
  const projection = DiscoveryManifestProjection.of(bytes);
  return projection === undefined ? {} : { [manifest]: projection };
}

/** Whether every input of `after` had the same value before. */
function heldStill(
  before: Readonly<Record<string, string | null>>,
  after: Readonly<Record<string, string | null>>,
): boolean {
  return Object.entries(after).every(([file, value]) => before[file] === value);
}
