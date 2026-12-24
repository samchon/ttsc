import type { ITtscPluginContributor } from "../../../structures/ITtscPluginContributor";
import type { ITtscLoadedNativePlugin } from "../../../structures/internal/ITtscLoadedNativePlugin";

/**
 * Decide which Go packages each native host of a project contains.
 *
 * An executable transform brings its own host. Linked transforms go into every
 * executable transform host, or into the generated utility host when there is
 * none. A lone check with a linkable adapter joins the one transform host when
 * every transform preserves the sources the check reads. A project without a
 * transform joins it to the utility host only when the caller transforms.
 *
 * The packages of a host initialize in the order of their names, and the driver
 * pairs them with the manifest by position. The check's names therefore sort
 * behind the linked transforms.
 *
 * @param records The selected plugins in manifest order.
 * @param options What the caller runs, and how a package path is resolved.
 * @returns The hosts, what is linked into each, and the check that shares one.
 * @evidence contracts/common.md#principled-implementation Ownership kind, stage and declared capabilities decide the composition. No plugin name does.
 * @evidence contracts/common.md#clear-and-simple-design One function owns the composition; the loader admits and builds what it returns.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A transform that does not preserve check sources keeps the check in its own binary.
 * @evidence contracts/common.md#meaningful-documentation The prose states each placement rule and why the check's names sort last.
 * @evidence contracts/portability.md#os-neutral-implementation Source paths pass through unchanged, and contributor names are plain identifiers.
 * @evidence contracts/performance.md#efficient-algorithms Fixed passes over the selected plugins and their contributors.
 * @evidence contracts/performance.md#reuse-equivalent-work A check that shares a host adds no second host to the project.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The result belongs to the caller; nothing is kept or acquired.
 */
export function composeNativeHosts<
  T extends Pick<
    ITtscLoadedNativePlugin,
    "capabilities" | "contributors" | "kind" | "source" | "stage"
  > & { linkedCheckSource?: string; linkedContributorName?: string },
>(
  records: readonly T[],
  options: {
    /** Resolves the package directory of the check's linkable adapter. */
    resolveSource(source: string): string;

    /** The caller transforms, so a check alone can use the utility host. */
    sourceTransform?: boolean;

    /** The caller owns a workspace's host and links no check. */
    workspaceOwner?: boolean;
  },
): {
  /** Package of the shared check, when a host takes it in. */
  adapter: string | undefined;

  /** Whether one transform host serves the project. */
  hasTransform: boolean;

  /** Linked transforms, which every transform host contains. */
  linkedContributors: ITtscPluginContributor[];

  /** The check that runs inside the transform host. */
  sharedCheck: T | undefined;

  /** Everything linked into the host that takes the check in. */
  sharedLinkedContributors: ITtscPluginContributor[];

  /** The executable host that takes the check in. */
  sharedTransformHost: T | undefined;

  /** Executable transforms, each its own host. */
  transformHosts: T[];

  /** Whether the generated utility host holds the linked packages. */
  utility: boolean;
} {
  const linkedContributors = records.flatMap((record) =>
    record.stage === "transform" && record.kind === "linked"
      ? [{ name: record.linkedContributorName!, source: record.source }]
      : [],
  );
  const transformHosts = records.filter(
    (record) => record.stage === "transform" && record.kind === "executable",
  );
  const checks = records.filter((record) => record.stage === "check");
  const hasTransform =
    transformHosts.length === 1 ||
    (transformHosts.length === 0 && linkedContributors.length !== 0);
  const sharedCheck =
    !options.workspaceOwner &&
    (hasTransform ||
      (options.sourceTransform === true && transformHosts.length === 0)) &&
    checks.length === 1 &&
    checks[0]!.linkedCheckSource !== undefined &&
    records.every(
      (record) =>
        record.stage !== "transform" ||
        record.capabilities?.preservesCheckSources === true,
    )
      ? checks[0]
      : undefined;
  const adapter =
    sharedCheck?.linkedCheckSource === undefined
      ? undefined
      : options.resolveSource(sharedCheck.linkedCheckSource);
  const sharedLinkedContributors = [
    ...linkedContributors,
    ...(adapter === undefined
      ? []
      : [
          { name: "zz_linked_check", source: adapter },
          ...(sharedCheck!.contributors ?? []).map((contributor, index) => ({
            name: `zz_linked_check_contrib_${String(index).padStart(6, "0")}_${contributor.name}`,
            source: contributor.source,
          })),
        ]),
  ];
  return {
    adapter,
    hasTransform,
    linkedContributors,
    sharedCheck,
    sharedLinkedContributors,
    sharedTransformHost:
      sharedCheck !== undefined && transformHosts.length === 1
        ? transformHosts[0]
        : undefined,
    transformHosts,
    utility:
      transformHosts.length === 0 && sharedLinkedContributors.length !== 0,
  };
}
