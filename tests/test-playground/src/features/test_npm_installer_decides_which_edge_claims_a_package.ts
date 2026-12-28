import assert from "node:assert/strict";

import { installPlaygroundDependencies } from "../../../../packages/playground/src/npm/installPlaygroundDependencies";
import type { IPlaygroundInstalledDependency } from "../../../../packages/playground/src/structures/IPlaygroundInstalledDependency";
import { createRegistry } from "../internal/npmFixture";

/**
 * Verifies which dependency edge decides about a package that several edges
 * name.
 *
 * A package that was left out kept its name. A later optional range that has a
 * version was then dropped, so the installed set depended on the order of the
 * edges. An optional edge that waited for a mounted package gave its name to
 * another registry package, and the files of the first passed for the second.
 *
 * 1. Install one root from a registry whose manifests name `tool` twice, declare
 *    peers, or ask for something that does not exist.
 * 2. Compare every installed package, its registry name and the number of
 *    questions about it with the authored row, or require the error.
 * 3. Give one mounted package twice, and require one entry with both requests, or
 *    an error when the two disagree.
 *
 * @evidence contracts/testing.md#behavioral-verification installPlaygroundDependencies solves each authored graph, and the resolved names, registry names, versions, metadata requests and error texts are compared.
 * @evidence contracts/testing.md#independent-expectations npm documents that a failed optional dependency is left out alone, that a required peer is installed and an optional one is not, and that an alias mounts another package; the rows follow from that and from the authored manifests.
 * @evidence contracts/testing.md#distinguishing-cases A second edge meets a waiting, a left out, a mounted and a required first edge, each with the same and with another registry package; a range without a version contrasts with one that has a version.
 * @evidence contracts/testing.md#execution-ownership This unit owns the in-memory registry and calls the real installer in process.
 */
export const test_npm_installer_decides_which_edge_claims_a_package =
  async (): Promise<void> => {
    const mounted = (
      registryName: string,
      requester: string,
    ): IPlaygroundInstalledDependency => ({
      name: "tool",
      registryName,
      version: "1.0.0",
      requests: [{ optional: true, range: "^1", requester }],
    });
    const failures: string[] = [];
    for (const row of ROWS)
      try {
        const registry = createRegistry({
          tool: { "1.0.0": {} },
          other: { "1.0.0": {} },
          ...Object.fromEntries(
            Object.entries(row.manifests).map(([name, manifest]) => [
              name,
              { "1.0.0": manifest },
            ]),
          ),
        });
        const asked: string[] = [];
        const install = installPlaygroundDependencies(["root"], {
          installedDependencies: row.mounted
            ? [mounted(row.mounted, "source")]
            : [],
          fetch: async (url) => {
            if (url.startsWith("https://registry.npmjs.org/"))
              asked.push(url.slice(url.lastIndexOf("/") + 1));
            return registry(url);
          },
        });
        if (row.error) {
          await assert.rejects(install, row.error, row.name);
          continue;
        }
        const { resolvedDependencies } = await install;
        assert.deepEqual(
          resolvedDependencies
            .map((found) => `${found.name}=${found.registryName}`)
            .sort(),
          row.installed,
          row.name,
        );
        for (const [name, count] of Object.entries(row.asked ?? {}))
          assert.equal(
            asked.filter((other) => other === name).length,
            count,
            `${row.name}: questions about ${name}`,
          );
      } catch (error) {
        failures.push((error as Error).message);
      }
    assert.equal(failures.length, 0, failures.join("\n"));

    const fetch = async () => new Response(null, { status: 404 });
    const { resolvedDependencies } = await installPlaygroundDependencies([], {
      fetch,
      installedDependencies: [mounted("tool", "a"), mounted("tool", "b")],
    });
    assert.deepEqual(
      resolvedDependencies.map(({ name, requests }) => [
        name,
        requests.map(({ requester }) => requester),
      ]),
      [["tool", ["a", "b"]]],
      "requests of a package that is mounted twice",
    );
    await assert.rejects(
      installPlaygroundDependencies([], {
        fetch,
        installedDependencies: [mounted("tool", "a"), mounted("other", "b")],
      }),
      /Conflicting mounted identities for tool: tool@1\.0\.0 and other@1\.0\.0\./,
    );
  };

const ROWS: {
  name: string;
  manifests: Record<string, Record<string, unknown>>;
  mounted?: string;
  installed?: string[];
  asked?: Record<string, number>;
  error?: RegExp;
}[] = [
  {
    name: "a required peer is installed and an optional one is not asked for",
    manifests: {
      root: {
        peerDependencies: { tool: "^1", other: "^1" },
        peerDependenciesMeta: { other: { optional: true } },
      },
    },
    installed: ["root=root", "tool=tool"],
    asked: { other: 0 },
  },
  {
    name: "a required peer that is not published fails",
    manifests: { root: { peerDependencies: { ghost: "*" } } },
    error: /npm registry returned 404 while resolving ghost\./,
  },
  {
    name: "a required range without a version names who asked",
    manifests: { root: { dependencies: { tool: "^9" } } },
    error:
      /No version of tool satisfies "\^9"\. Requested by root requests "\^9"\./,
  },
  {
    name: "an alias without a package name fails",
    manifests: { root: { dependencies: { tool: "npm:@scope" } } },
    error: /Unsupported npm alias "npm:@scope" for tool\./,
  },
  {
    name: "a required edge takes the name of a waiting optional one",
    manifests: {
      root: {
        dependencies: { next: "*" },
        optionalDependencies: { tool: "npm:other@^1" },
      },
      next: { dependencies: { tool: "^1" } },
    },
    installed: ["next=next", "root=root", "tool=tool"],
  },
  {
    name: "a waiting optional edge keeps its name from another optional one",
    manifests: {
      root: {
        dependencies: { next: "*" },
        optionalDependencies: { tool: "npm:other@^1" },
      },
      next: { optionalDependencies: { tool: "^1" } },
    },
    installed: ["next=next", "root=root", "tool=other"],
  },
  {
    name: "two required edges cannot share a name",
    manifests: {
      root: { dependencies: { tool: "npm:other@^1", next: "*" } },
      next: { dependencies: { tool: "^1" } },
    },
    error:
      /Conflicting registry identities for tool: mounted or queued from other, but next requests "\^1" from tool\./,
  },
  {
    name: "a mounted package keeps its name while its optional edge waits",
    manifests: {
      root: {
        dependencies: { next: "*" },
        optionalDependencies: { tool: "npm:other@^1" },
      },
      next: { dependencies: { tool: "^1" } },
    },
    mounted: "other",
    error:
      /Conflicting registry identities for tool: mounted or queued from other, but next requests "\^1" from tool\./,
  },
  // `tool` is decided between `first` and `second` in the rows below.
  {
    name: "a required edge takes the name of a package that was left out",
    manifests: {
      root: {
        dependencies: { first: "*" },
        optionalDependencies: { tool: "npm:ghost@*" },
      },
      first: { dependencies: { second: "*" } },
      second: { dependencies: { tool: "^1" } },
    },
    installed: ["first=first", "root=root", "second=second", "tool=tool"],
  },
  {
    name: "an optional edge takes the name of a package that was left out",
    manifests: {
      root: {
        dependencies: { first: "*" },
        optionalDependencies: { tool: "npm:ghost@*" },
      },
      first: { dependencies: { second: "*" } },
      second: { optionalDependencies: { tool: "^1" } },
    },
    installed: ["first=first", "root=root", "second=second", "tool=tool"],
  },
  {
    name: "a later optional range that has a version is installed",
    manifests: {
      root: {
        dependencies: { first: "*" },
        optionalDependencies: { tool: "^9" },
      },
      first: { dependencies: { second: "*" } },
      second: { optionalDependencies: { tool: "^1" } },
    },
    installed: ["first=first", "root=root", "second=second", "tool=tool"],
  },
  {
    name: "a later optional range without a version asks nothing again",
    manifests: {
      root: {
        dependencies: { first: "*" },
        optionalDependencies: { tool: "^9" },
      },
      first: { dependencies: { second: "*" } },
      second: { optionalDependencies: { tool: "^8" } },
    },
    installed: ["first=first", "root=root", "second=second"],
    asked: { tool: 1 },
  },
];
