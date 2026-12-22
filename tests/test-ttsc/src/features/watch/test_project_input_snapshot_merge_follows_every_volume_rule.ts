import assert from "node:assert/strict";
import path from "node:path";

import { mergeProjectInputSnapshots } from "../../../../../packages/ttsc/src/compiler/internal/build/mergeProjectInputSnapshots";
import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the snapshot merge under every rule a Windows, Linux or macOS volume
 * can have, on each system (samchon/ttsc#2747).
 *
 * Producers name one project through links, short names and other cases. A rule
 * applied wrongly watches one file twice, or takes two files for one and misses
 * the edit of the other.
 *
 * 1. For each platform, merge producers that name the project by its physical path
 *    and by each alias, in both orders: one physical entry per input, and every
 *    spelling declared.
 * 2. For each platform, merge names that differ only in case on a volume that
 *    keeps them apart, on one that folds them, and on one whose rule is unknown:
 *    entries that stand follow the volume, missing ones fold only under a known
 *    rule.
 * 3. On the same volumes, take a root that differs only in case: refused where the
 *    case tells two directories apart, accepted where it does not.
 *
 * @evidence contracts/testing.md#behavioral-verification The production merge and identity resolver run on every system; whole published snapshots and the root refusal are compared.
 * @evidence contracts/testing.md#independent-expectations Entries, aliases and expected names are literals; the volume only looks a spelling up among its entries.
 * @evidence contracts/testing.md#distinguishing-cases Each platform, alias kind, producer order and case rule, standing and missing entries and all four lists are told apart, and every row reports.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over supplied platform, realpath and case answers; no process starts and no file is touched. The packaging.snapshot-merge E2E shows real volumes answer so.
 */
export function test_project_input_snapshot_merge_follows_every_volume_rule(): void {
  const ledger = new TestFailureLedger();

  // 1. Every alias of one project.
  for (const [name, volume, aliases] of ALIASED)
    ledger.row(name, () => {
      const physical = volume.entries[0]!;
      const roots = [physical, ...aliases];
      const inputs: ILists = {
        files: ["docs/spec.md", "future/missing.md"],
        globs: ["api/**/*.json"],
        reloadDirectories: ["api", "future/packages"],
        reloadFiles: ["docs/spec.md", "future/config.json"],
      };
      const snapshots = roots.map((root) => ({
        root,
        ...spell(volume, [root], inputs),
      }));
      for (const order of [snapshots, [...snapshots].reverse()])
        assert.deepEqual(
          mergeProjectInputSnapshots(physical, order, identities(volume)),
          {
            root: physical,
            ...published(volume, [physical], inputs),
            declared: published(volume, roots, inputs),
          },
        );
    });

  // 2. and 3. Names that differ only in case.
  for (const platform of ["win32", "linux", "darwin"] as const) {
    const parent = platform === "win32" ? "C:\\case" : "/case";
    const separator = platform === "win32" ? "\\" : "/";
    const root = `${parent}${separator}Project`;
    const other = `${parent}${separator}project`;
    const both: ILists = {
      files: [
        "docs/Spec.md",
        "docs/spec.md",
        "Future/missing.md",
        "future/missing.md",
      ],
      globs: ["Api/**/*.json", "api/**/*.json"],
      reloadDirectories: ["Api", "api", "Future/packages", "future/packages"],
      reloadFiles: [
        "docs/Spec.md",
        "docs/spec.md",
        "Future/config.json",
        "future/config.json",
      ],
    };
    const table: [
      name: string,
      rule: Pick<IVolume, "folds" | "sensitive">,
      twins: boolean,
      expected: ILists,
    ][] = [
      ["keeps cases apart", { folds: false, sensitive: true }, true, both],
      [
        "folds cases",
        { folds: true, sensitive: false },
        false,
        {
          files: ["docs/spec.md", "future/missing.md"],
          globs: ["api/**/*.json"],
          reloadDirectories: ["api", "future/packages"],
          reloadFiles: ["docs/spec.md", "future/config.json"],
        },
      ],
      [
        "folds cases, but does not tell",
        { folds: true, sensitive: undefined },
        false,
        {
          files: ["docs/spec.md", "Future/missing.md", "future/missing.md"],
          globs: ["api/**/*.json"],
          reloadDirectories: ["api", "Future/packages", "future/packages"],
          reloadFiles: [
            "docs/spec.md",
            "Future/config.json",
            "future/config.json",
          ],
        },
      ],
    ];
    for (const [name, rule, twins, expected] of table) {
      const standing = ["docs", "docs/spec.md", "api"];
      const volume: IVolume = {
        ...rule,
        entries: [
          root,
          ...[...standing, ...(twins ? ["docs/Spec.md", "Api"] : [])].map(
            (entry) => under(root, entry, separator),
          ),
          ...(twins ? [other] : []),
        ],
        links: {},
        platform,
      };
      ledger.row(`${platform}: a volume that ${name}`, () => {
        const all = published(volume, [root], both);
        assert.deepEqual(
          mergeProjectInputSnapshots(
            root,
            [{ root, ...spell(volume, [root], both) }],
            identities(volume),
          ),
          {
            root,
            ...published(volume, [root], expected),
            ...(twins ? {} : { declared: all }),
          },
        );
      });
      ledger.row(`${platform}: another root, on a volume that ${name}`, () => {
        const merge = () =>
          mergeProjectInputSnapshots(
            root,
            [{ files: [], globs: [], root: other }],
            identities(volume),
          );
        if (twins)
          assert.throws(merge, /differs from the selected project root/);
        else assert.equal(merge().root, root);
      });
    }
  }
  ledger.throwIfFailed("snapshot merges that did not follow their volume");
}

/** One volume: what stands on it, and how it reads a name. */
interface IVolume {
  /** Physical paths of the standing entries; the project root comes first. */
  entries: readonly string[];
  /** Whether a name of another case opens the same entry. */
  folds: boolean;
  /** Other names of standing directories: links and Windows short names. */
  links: Readonly<Record<string, string>>;
  platform: "darwin" | "linux" | "win32";
  /** What the probe of a directory's case rule answers. */
  sensitive: boolean | undefined;
}

/** Inputs of one snapshot, relative to its root and with slashes. */
interface ILists {
  files: readonly string[];
  globs: readonly string[];
  reloadDirectories: readonly string[];
  reloadFiles: readonly string[];
}

const PROJECT = ["", "docs", "docs/spec.md", "api"];
const ALIASED: [name: string, volume: IVolume, aliases: string[]][] = [
  [
    "win32: a junction, a short name, a namespaced path and another case",
    {
      entries: PROJECT.map((entry) =>
        under("C:\\work\\Physical-Project", entry, "\\"),
      ),
      folds: true,
      links: {
        "C:\\work\\linked": "C:\\work\\Physical-Project",
        "C:\\work\\PHYSIC~1": "C:\\work\\Physical-Project",
      },
      platform: "win32",
      sensitive: false,
    },
    [
      "C:\\work\\linked",
      "C:\\work\\PHYSIC~1",
      "\\\\?\\C:\\work\\Physical-Project",
      "c:\\WORK\\pHYSICAL-pROJECT",
    ],
  ],
  [
    "win32: a junction on a share, by its namespaced path too",
    {
      entries: PROJECT.map((entry) =>
        under("\\\\server\\share\\Project", entry, "\\"),
      ),
      folds: false,
      links: { "\\\\server\\share\\linked": "\\\\server\\share\\Project" },
      platform: "win32",
      sensitive: true,
    },
    ["\\\\server\\share\\linked", "\\\\?\\UNC\\server\\share\\Project"],
  ],
  [
    "linux: a link",
    {
      entries: PROJECT.map((entry) =>
        under("/home/work/Physical-Project", entry, "/"),
      ),
      folds: false,
      links: { "/home/work/linked": "/home/work/Physical-Project" },
      platform: "linux",
      sensitive: true,
    },
    ["/home/work/linked"],
  ],
  [
    "darwin: the link above a temporary directory and another case",
    {
      entries: PROJECT.map((entry) =>
        under("/private/var/Physical-Project", entry, "/"),
      ),
      folds: true,
      links: { "/var": "/private/var" },
      platform: "darwin",
      sensitive: false,
    },
    ["/var/Physical-Project", "/private/var/pHYSICAL-pROJECT"],
  ],
];

/** Read the volume as the filesystem of its platform would. */
function identities(volume: IVolume) {
  const fold = (location: string): string =>
    volume.folds ? location.toLowerCase() : location;
  const separator = volume.platform === "win32" ? "\\" : "/";
  return createProjectInputPathIdentityContext({
    caseSensitive: () => volume.sensitive,
    platform: volume.platform,
    realpath: (location) => {
      let physical = location;
      for (const [alias, target] of Object.entries(volume.links))
        if (fold(`${location}${separator}`).startsWith(fold(alias + separator)))
          physical = target + location.slice(alias.length);
      const entry = volume.entries.find(
        (candidate) => fold(candidate) === fold(physical),
      );
      if (entry === undefined)
        throw Object.assign(new Error(`missing: ${location}`), {
          code: "ENOENT",
        });
      return entry;
    },
  });
}

/** Spell every input below each root, as a producer on the platform does. */
function spell(
  volume: IVolume,
  roots: readonly string[],
  inputs: ILists,
): ILists {
  const separator = volume.platform === "win32" ? "\\" : "/";
  const each = (entries: readonly string[]): string[] =>
    roots.flatMap((root) =>
      entries.map((entry) => under(root, entry, separator)),
    );
  return {
    files: each(inputs.files),
    globs: each(inputs.globs),
    reloadDirectories: each(inputs.reloadDirectories),
    reloadFiles: each(inputs.reloadFiles),
  };
}

/** The same inputs as a snapshot publishes them: sorted, globs with slashes. */
function published(
  volume: IVolume,
  roots: readonly string[],
  inputs: ILists,
): ILists {
  const lists = spell(volume, roots, inputs);
  return {
    files: [...lists.files].sort(),
    globs: lists.globs
      .map((glob) =>
        volume.platform === "win32" ? glob.replaceAll("\\", "/") : glob,
      )
      .sort(),
    reloadDirectories: [...lists.reloadDirectories].sort(),
    reloadFiles: [...lists.reloadFiles].sort(),
  };
}

function under(root: string, entry: string, separator: string): string {
  return entry === "" ? root : [root, ...entry.split("/")].join(separator);
}
