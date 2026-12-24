import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/**
 * Verifies both publish scripts release every package once and after the
 * workspace packages an installation of it resolves.
 *
 * A package published before its `ttsc` peer cannot be installed until the
 * script reaches `ttsc`, and stays broken if a later command fails.
 *
 * 1. Expand each script's pnpm filters over the actual package manifests.
 * 2. Require every package in exactly one command.
 * 3. Require each dependency in an earlier command, or in the same recursive one
 *    under an entry that pnpm sorts by.
 *
 * @evidence contracts/testing.md#behavioral-verification The scripts that the release workflow runs are read from the root manifest and expanded over the real packages.
 * @evidence contracts/testing.md#independent-expectations The packages' own dependency, optional and peer entries decide the order; no order is written in the case.
 * @evidence contracts/testing.md#distinguishing-cases Platform packages precede their optional dependents, `ttsc` precedes its peers, and dependents within one recursive command need a sortable entry. A missing or repeated package fails separately from a wrong order.
 * @evidence contracts/testing.md#execution-ownership The case only reads manifests of the checkout and publishes nothing.
 */
export function test_publish_scripts_release_dependencies_first(): void {
  const read = (directory: string): IManifest =>
    JSON.parse(
      fs.readFileSync(
        path.join(TestProject.WORKSPACE_ROOT, directory, "package.json"),
        "utf8",
      ),
    );
  const packages = new Map(
    fs
      .readdirSync(path.join(TestProject.WORKSPACE_ROOT, "packages"))
      .map((name) => `packages/${name}`)
      .filter((directory) =>
        fs.existsSync(
          path.join(TestProject.WORKSPACE_ROOT, directory, "package.json"),
        ),
      )
      .map((directory) => [directory, read(directory)] as const)
      .filter(([, manifest]) => !manifest.private),
  );
  const matches = (directory: string, name: string, filter: string): boolean =>
    filter.startsWith("./")
      ? path.posix.matchesGlob(directory, filter.slice(2))
      : name === filter;

  const { scripts } = read(".");
  for (const script of ["package:latest:publish", "package:next:publish"]) {
    const commands = scripts![script]!.split(" && ").map((command) => {
      const filters = [...command.matchAll(/--filter[= ](\S+)/g)].map(
        (match) => match[1]!,
      );
      const excluded = filters
        .filter((filter) => filter.startsWith("!"))
        .map((filter) => filter.slice(1));
      const included = filters.filter((filter) => !filter.startsWith("!"));
      return {
        recursive: command.includes(" -r publish "),
        names: [...packages]
          .filter(
            ([directory, { name }]) =>
              included.some((filter) => matches(directory, name, filter)) &&
              !excluded.some((filter) => matches(directory, name, filter)),
          )
          .map(([, { name }]) => name),
      };
    });
    assert.deepEqual(
      commands.flatMap(({ names }) => names).sort(),
      [...packages.values()].map(({ name }) => name).sort(),
      `${script} publishes every package once`,
    );

    const order = (name: string): number =>
      commands.findIndex(({ names }) => names.includes(name));
    for (const manifest of packages.values()) {
      const sorted = {
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.optionalDependencies,
      };
      for (const dependency of Object.keys({
        ...manifest.dependencies,
        ...manifest.optionalDependencies,
        ...manifest.peerDependencies,
      })) {
        const required = order(dependency);
        if (required === -1) continue;
        const own = order(manifest.name);
        assert.ok(
          required < own ||
            (required === own &&
              commands[own]!.recursive &&
              dependency in sorted),
          `${script} publishes ${manifest.name} before ${dependency}`,
        );
      }
    }
  }
}

interface IManifest {
  name: string;
  private?: boolean;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}
