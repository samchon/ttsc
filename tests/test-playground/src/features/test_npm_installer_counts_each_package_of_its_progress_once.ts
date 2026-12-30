import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import { installPlaygroundDependencies } from "../../../../packages/playground/src/npm/installPlaygroundDependencies";
import type { IPlaygroundDependencyInstallOptions } from "../../../../packages/playground/src/structures/IPlaygroundDependencyInstallOptions";
import type { IPlaygroundDependencyProgress } from "../../../../packages/playground/src/structures/IPlaygroundDependencyProgress";
import { createRegistry } from "../internal/npmFixture";

/**
 * Verifies the installer reports each step of an install and counts every
 * package once.
 *
 * A finished package was added to the total again, so an install of one package
 * ended at one of two. A package that was left out and required later counted
 * twice, so the last event stayed below its total (samchon/ttsc#3671).
 *
 * 1. Install a root with a mounted and an unpublished optional dependency, and
 *    compare every event with the authored list.
 * 2. Leave out an optional range that no version meets, require the package later,
 *    and compare its steps and the last event.
 * 3. Report every difference together, since the two counts fail apart.
 *
 * @evidence contracts/testing.md#behavioral-verification The callback of installPlaygroundDependencies records every event, and phase, package, version and both counts are compared.
 * @evidence contracts/testing.md#independent-expectations The lists are written by hand from the authored manifests: a package joins the total when it is found and the completed count when it is done or left out.
 * @evidence contracts/testing.md#distinguishing-cases A downloaded, a mounted and an unpublished package take different steps; a package that returns to the queue contrasts with one that stays left out.
 * @evidence contracts/testing.md#execution-ownership This unit owns the in-memory registry and calls the real installer in process.
 */
export const test_npm_installer_counts_each_package_of_its_progress_once =
  async (): Promise<void> => {
    const install = async (
      roots: string[],
      registry: ReturnType<typeof createRegistry>,
      options: IPlaygroundDependencyInstallOptions = {},
    ) => {
      const events: IPlaygroundDependencyProgress[] = [];
      await installPlaygroundDependencies(roots, {
        ...options,
        onProgress: (event) => events.push(event),
        fetch: async (url) => registry(url),
      });
      return events.map((event) => [
        event.phase,
        event.packageName ?? null,
        event.version ?? null,
        event.completed,
        event.total,
      ]);
    };

    const differences: string[] = [];
    const compare = (name: string, actual: unknown, expected: unknown) => {
      if (!isDeepStrictEqual(actual, expected))
        differences.push(
          `${name}: ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}`,
        );
    };

    compare(
      "progress events",
      await install(
        ["root"],
        createRegistry({
          root: {
            "1.0.0": {
              dependencies: { held: "^1" },
              optionalDependencies: { ghost: "*" },
            },
          },
          held: { "1.0.0": {} },
        }),
        {
          installedDependencies: [
            {
              name: "held",
              registryName: "held",
              version: "1.0.0",
              requests: [{ optional: false, range: "^1", requester: "source" }],
            },
          ],
        },
      ),
      [
        ["queued", "root", null, 0, 1],
        ["resolve", "root", null, 0, 1],
        ["download", "root", "1.0.0", 0, 1],
        ["extract", "root", "1.0.0", 0, 1],
        ["done", "root", "1.0.0", 1, 1],
        ["queued", "held", null, 1, 2],
        ["queued", "ghost", null, 1, 3],
        ["resolve", "held", null, 1, 3],
        ["done", "held", "1.0.0", 2, 3],
        ["resolve", "ghost", null, 2, 3],
        ["skip", "ghost", null, 3, 3],
        ["done", null, null, 3, 3],
      ],
    );

    const retried = await install(
      ["root"],
      createRegistry({
        root: {
          "1.0.0": {
            dependencies: { first: "*" },
            optionalDependencies: { late: "^9" },
          },
        },
        first: { "1.0.0": { dependencies: { second: "*" } } },
        second: { "1.0.0": { dependencies: { late: "^1" } } },
        late: { "1.0.0": {} },
      }),
    );
    compare(
      "steps of the returned package",
      retried.filter(([, name]) => name === "late").map(([phase]) => phase),
      ["queued", "resolve", "skip", "resolve", "download", "extract", "done"],
    );
    compare("last progress event", retried.at(-1), ["done", null, null, 4, 4]);
    assert.equal(differences.length, 0, differences.join("\n"));
  };
