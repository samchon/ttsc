import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";

import { installPlaygroundDependencies } from "../../../../packages/playground/src/npm/installPlaygroundDependencies";
import { createNpmFixtureTarball } from "../internal/npmFixture";

/**
 * Verifies the installer overlaps its registry requests while every decision
 * still follows queue order.
 *
 * One package needs its metadata and then its tarball, so a solver that waits
 * for each request pays two round trips per package. The next packages can be
 * requested early, but an early answer only guesses: a range found later can
 * change the version, and an early failure must not count before its turn.
 *
 * 1. Install a root with twelve dependencies while later requests answer first,
 *    and count the requests that run together and in total.
 * 2. Deliver a narrower range after the wrong tarball was requested early, and
 *    fail that tarball.
 * 3. Make a missing optional package required after its early request.
 * 4. End an install by a failure and by its caller while requests still run.
 *
 * @evidence contracts/testing.md#behavioral-verification installPlaygroundDependencies runs nine requests together, asks for each URL once, installs in declaration order, takes the version that all ranges accept, reports the registry error of a package that became required, and aborts every running request when it ends.
 * @evidence contracts/testing.md#independent-expectations Nine is one package under solution and the eight behind it, and twenty-six is a metadata and a tarball request for thirteen authored packages. Versions, order and error texts are literals of the authored registry.
 * @evidence contracts/testing.md#distinguishing-cases A sequential solver peaks at one, an unbounded one at twelve, and one that trusts early answers installs in arrival order, mounts shared@2.0.0 or fails on its tarball; a failed install contrasts with an aborted one by the reason that reaches the requests.
 * @evidence contracts/testing.md#execution-ownership This unit owns the in-memory registry and calls the real installer, extraction and version selection in process. It waits for conditions in event-loop turns and compares no elapsed time.
 */
export const test_npm_installer_overlaps_requests_in_queue_order =
  async (): Promise<void> => {
    const names = Array.from({ length: 12 }, (_, index) => `p${index}`);
    const wide = createRegistry({
      root: {
        "1.0.0": {
          dependencies: Object.fromEntries(names.map((name) => [name, "*"])),
        },
      },
      ...Object.fromEntries(names.map((name) => [name, { "1.0.0": {} }])),
    });
    const requests: string[] = [];
    const completed: string[] = [];
    let running = 0;
    let peak = 0;
    const installed = await installPlaygroundDependencies(["root"], {
      onProgress: ({ phase, packageName }) => {
        if (phase === "done" && packageName) completed.push(packageName);
      },
      fetch: async (url) => {
        requests.push(url);
        peak = Math.max(peak, ++running);
        const turns = names.length - (requests.length % names.length);
        for (let turn = 0; turn < turns; ++turn) await nextTurn();
        --running;
        return wide(url);
      },
    });
    assert.equal(peak, 9);
    assert.equal(requests.length, 26);
    assert.equal(new Set(requests).size, 26, "no request is repeated");
    assert.deepEqual(
      installed.packages.map(({ name }) => name),
      ["root", ...names],
    );
    assert.deepEqual(completed, ["root", ...names]);

    const guess = "https://tar.invalid/shared-2.0.0.tgz";
    const narrow = createRegistry({
      first: { "1.0.0": { dependencies: { shared: "^1" } } },
      shared: { "1.0.0": {}, "2.0.0": {} },
    });
    const asked: string[] = [];
    const narrowed = await installPlaygroundDependencies(["first", "shared"], {
      fetch: async (url) => {
        asked.push(url);
        if (url === guess) return new Response(null, { status: 500 });
        // The range of `first` always arrives after the guess it contradicts.
        if (url.endsWith("/first-1.0.0.tgz"))
          for (let turn = 0; turn < 10_000 && !asked.includes(guess); ++turn)
            await nextTurn();
        return narrow(url);
      },
    });
    assert.ok(asked.includes(guess), "the wrong version was requested early");
    assert.deepEqual(
      narrowed.packages.map(({ name, version }) => `${name}@${version}`),
      ["first@1.0.0", "shared@1.0.0"],
    );

    const missing = createRegistry({
      root: {
        "1.0.0": {
          dependencies: { first: "*" },
          optionalDependencies: { ghost: "*" },
        },
      },
      first: { "1.0.0": { dependencies: { ghost: "*" } } },
    });
    await assert.rejects(
      installPlaygroundDependencies(["root"], {
        fetch: async (url) => missing(url),
      }),
      /npm registry returned 404 while resolving ghost/,
    );

    for (const aborted of [false, true]) {
      const controller = new AbortController();
      const reason = new DOMException("superseded", "AbortError");
      const pending: AbortSignal[] = [];
      const installing = installPlaygroundDependencies(
        ["broken", "slow", "slower"],
        {
          signal: controller.signal,
          fetch: (url, init) => {
            if (url.endsWith("/broken") && !aborted)
              return Promise.resolve(new Response(null, { status: 500 }));
            pending.push(init!.signal!);
            return new Promise<Response>(() => undefined);
          },
        },
      );
      if (aborted) controller.abort(reason);
      await assert.rejects(
        installing,
        aborted
          ? (error: unknown) => error === reason
          : /npm registry returned 500 while resolving broken/,
      );
      assert.equal(pending.length, aborted ? 3 : 2);
      assert.ok(pending.every((signal) => signal.aborted));
      if (aborted)
        assert.ok(pending.every((signal) => signal.reason === reason));
    }
  };

/** A registry of packages by version and manifest; anything else is a 404. */
function createRegistry(
  packages: Record<string, Record<string, Record<string, unknown>>>,
): (url: string) => Response {
  const responses = new Map<string, () => Response>();
  for (const [name, manifests] of Object.entries(packages)) {
    const versions: Record<string, unknown> = {};
    for (const [version, manifest] of Object.entries(manifests)) {
      const tarball = `https://tar.invalid/${name}-${version}.tgz`;
      const bytes = createNpmFixtureTarball({ name, version, ...manifest });
      versions[version] = { name, version, dist: { tarball } };
      responses.set(tarball, () => new Response(bytes));
    }
    responses.set(`https://registry.npmjs.org/${name}`, () =>
      Response.json({ name, versions }),
    );
  }
  return (url) => responses.get(url)?.() ?? new Response(null, { status: 404 });
}
