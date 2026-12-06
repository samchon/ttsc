import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { waitFor } from "../../../../../../utils/src/internal/waitFor";
import { createLinkedWorkspaceFixture } from "../../../../internal/unplugin/internal/adapter-vite-serve/createLinkedWorkspaceFixture";
import { mainModuleNode } from "../../../../internal/unplugin/internal/adapter-vite-serve/mainModuleNode";
import { observeReloadEvents } from "../../../../internal/unplugin/internal/adapter-vite-serve/observeReloadEvents";
import { requestMainModule } from "../../../../internal/unplugin/internal/adapter-vite-serve/requestMainModule";
import { startViteServer } from "../../../../internal/unplugin/internal/adapter-vite-serve/startViteServer";

/**
 * Verifies a dev server retransforms an importer when a missing resolution
 * candidate that would win appears.
 *
 * The compiler recorded an absent candidate that outranks the file it selected.
 * Creating that candidate changes which module the import resolves to, so the
 * adapter's compiler watcher must invalidate the importer and announce a
 * reload.
 *
 * 1. Start a dev server and request the entry module.
 * 2. Create an unrelated file outside the app and require the same cached
 *    transform.
 * 3. Create the superseding candidate, require invalidation and observe a full
 *    reload.
 * 4. Request the entry module again.
 *
 * @evidence contracts/testing.md#behavioral-verification An unrelated creation keeps the exact cached transform after several poll intervals. Preferred candidate creation clears it, sends full-reload and permits another entry request.
 * @evidence contracts/testing.md#independent-expectations The unrelated sibling is outside the app and compiler observations. Resolver priority of supersedingSource requires invalidation on its creation. Literal full-reload identifies the client's event.
 * @evidence contracts/testing.md#distinguishing-cases An unrecorded creation preserves the live generation, while creation of the recorded preferred candidate invalidates it and forces a new delivery.
 * @evidence contracts/testing.md#execution-ownership The unplugin.vite-serve receipt awaits this function, and `retainedLegacyBoundaries` runs this export under its own name on the Linux x64 (7.1) cell. The actual Vite server, compiler watcher and HMR client own the invalidation proof.
 * @evidence contracts/e2e.md#necessary-boundary Actual Vite server/compiler watcher/HMR client connection detects missing-candidate subscription loss.
 * @evidence contracts/e2e.md#shared-execution One server and one fixture serve the cold request and the request after the preferred candidate appears. Both use the same native artifacts.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Private fixture paths separate mutable inputs and cache identity across entries. The original client closes before the server. Body and closure failures retain their own causes. Tracked roots end at process exit.
 * @evidence contracts/e2e.md#preserved-coverage The same server retains the 1.6 second unrelated-file control from test_vite_serve_ignores_an_unrelated_missing_file_creation, the preferred-candidate invalidation, full reload and successful re-request. The separate control runs as a retained boundary.
 */
export async function test_vite_serve_retransforms_the_importer_when_a_superseding_candidate_appears(): Promise<void> {
  const fixture = createLinkedWorkspaceFixture();
  const server = await startViteServer(fixture);
  const failures: unknown[] = [];
  let events: Awaited<ReturnType<typeof observeReloadEvents>> | undefined;
  try {
    await requestMainModule(server);
    const node = await mainModuleNode(server);
    const original = node.transformResult;
    assert.ok(original, "the first request must cache the importer");
    fs.writeFileSync(
      path.join(path.dirname(fixture.app), "unrelated.ts"),
      "export const unrelated: number = 1;\n",
      "utf8",
    );
    // Keep the old control's observation window across the 500ms fallback poll.
    await delay(1_600);
    assert.equal(
      node.transformResult,
      original,
      "an unrelated creation must keep the cached importer",
    );
    events = await observeReloadEvents(server);

    fs.writeFileSync(
      fixture.supersedingSource,
      'export const linked: string = "ts";\n',
      "utf8",
    );
    await waitFor(
      () => node.transformResult === null || node.transformResult === undefined,
      "the importer to be invalidated after the candidate appeared",
      { check: () => events!.check() },
    );
    await waitFor(
      () => events!.length !== 0,
      "the HMR client to receive a reload",
      { check: () => events!.check() },
    );
    assert.ok(
      events!.some((event) => event.type === "full-reload"),
      "creating the superseding candidate must announce a full reload",
    );
    await requestMainModule(server);
  } catch (error) {
    failures.push(error);
  } finally {
    // The client finishes its close handshake before the server stops: a server
    // closing first resets the HMR socket still closing, which Darwin and
    // Windows report to the client as an error.
    const closes = await Promise.allSettled([
      Promise.resolve().then(() => events?.close()),
    ]);
    closes.push(
      ...(await Promise.allSettled([
        Promise.resolve().then(() => server.close()),
      ])),
    );
    for (const close of closes)
      if (close.status === "rejected") failures.push(close.reason);
  }
  if (failures.length)
    throw new AggregateError(
      failures,
      "Vite delivery and original client/server closes",
    );
}
