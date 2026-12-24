import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { setImmediate as nextTurn } from "node:timers/promises";

import { installPlaygroundDependencies } from "../../../../packages/playground/src/npm/installPlaygroundDependencies";
import type { IPlaygroundDependencyInstallOptions } from "../../../../packages/playground/src/structures/IPlaygroundDependencyInstallOptions";
import { createTarball } from "../internal/tarball";

/**
 * Verifies the installer asks the registry for nothing an install does not need
 * and leaves no listener on the caller's signal.
 *
 * Each package name costs requests of its own, so a rule that forgets a mounted
 * package, a skip list or the scope of a declaration package shows in the list
 * of requests even where the installed files stay the same.
 *
 * 1. Install roots whose dependencies are optional, skipped, mounted, or without
 *    declarations.
 * 2. Compare every request and every installed name with the authored lists.
 * 3. Count the abort listeners that remain on the signal.
 *
 * @evidence contracts/testing.md#behavioral-verification installPlaygroundDependencies resolves each authored root, and the complete sorted request list, the installed names and the listeners left on the signal are compared.
 * @evidence contracts/testing.md#independent-expectations The lists follow from the authored manifests and npm's rules: an entry of optionalDependencies overrides the same name in dependencies, and DefinitelyTyped has no declarations of declaration packages.
 * @evidence contracts/testing.md#distinguishing-cases A name that is optional and regular, a name of the legacy skip list, a mounted package behind one that is still downloading, and a missing declaration of an ordinary against an @types package.
 * @evidence contracts/testing.md#execution-ownership This unit owns the in-memory registry and calls the real installer in process. The one delayed answer waits for event-loop turns and not for elapsed time.
 */
export const test_npm_installer_requests_only_what_an_install_needs =
  async (): Promise<void> => {
    const registry = new Map<string, () => Response>();
    const publish = (
      name: string,
      declared: boolean,
      manifest: Record<string, unknown> = {},
    ): void => {
      const tarball = `https://tar.invalid/${encodeURIComponent(name)}.tgz`;
      const bytes = createTarball([
        {
          body: JSON.stringify({ name, version: "1.0.0", ...manifest }),
          path: "package/package.json",
        },
        ...(declared ? [{ body: "export {};", path: "package/a.d.ts" }] : []),
      ]);
      registry.set(name, () =>
        Response.json({
          name,
          versions: {
            "1.0.0": { name, version: "1.0.0", dist: { tarball } },
          },
        }),
      );
      registry.set(`${name}.tgz`, () => new Response(bytes));
    };
    publish("root", true, {
      dependencies: { ghost: "*" },
      optionalDependencies: { ghost: "*" },
    });
    publish("first", true);
    publish("held", true);
    publish("plain", false);
    publish("@types/empty", false);

    const rows: {
      name: string;
      roots: string[];
      options?: IPlaygroundDependencyInstallOptions;
      requests: string[];
      installed: string[];
    }[] = [
      {
        name: "an unpublished dependency that is also optional is left out",
        roots: ["root"],
        requests: ["ghost", "root", "root.tgz"],
        installed: ["root"],
      },
      {
        name: "a name of the skip list costs no request",
        roots: ["held"],
        options: { installedPackages: ["held"] },
        requests: [],
        installed: [],
      },
      {
        name: "a mounted package is validated without its tarball",
        roots: ["first", "held"],
        options: {
          installedDependencies: [
            {
              name: "held",
              registryName: "held",
              version: "1.0.0",
              requests: [{ optional: false, range: "^1", requester: "source" }],
            },
          ],
        },
        requests: ["first", "first.tgz", "held"],
        installed: ["first"],
      },
      {
        name: "a package without declarations asks for its @types package",
        roots: ["plain"],
        requests: ["@types/plain", "plain", "plain.tgz"],
        installed: ["plain"],
      },
      {
        name: "an @types package has no @types package of its own",
        roots: ["@types/empty"],
        requests: ["@types/empty", "@types/empty.tgz"],
        installed: ["@types/empty"],
      },
    ];

    const failures: unknown[] = [];
    for (const row of rows)
      try {
        const requests: string[] = [];
        const { signal } = new AbortController();
        const result = await installPlaygroundDependencies(row.roots, {
          ...row.options,
          signal,
          fetch: async (url) => {
            const asked = decodeURIComponent(
              url.slice(url.lastIndexOf("/") + 1),
            );
            requests.push(asked);
            // Leave the packages behind this one time to ask for too much.
            if (asked === "first.tgz")
              for (let turn = 0; turn < 20; ++turn) await nextTurn();
            return (
              registry.get(asked)?.() ?? new Response(null, { status: 404 })
            );
          },
        });
        assert.deepEqual(requests.sort(), row.requests, row.name);
        assert.deepEqual(
          result.packages.map(({ name }) => name),
          row.installed,
          row.name,
        );
        assert.equal(getEventListeners(signal, "abort").length, 0, row.name);
      } catch (error) {
        failures.push(error);
      }
    if (failures.length)
      throw new AggregateError(failures, "Install request matrix failed");
  };
