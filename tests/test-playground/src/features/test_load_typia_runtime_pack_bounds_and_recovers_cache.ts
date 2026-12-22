import assert from "node:assert/strict";

import { loadTypiaRuntimePack } from "../../../../packages/playground/src/sandbox/loadTypiaRuntimePack";

/**
 * Verifies runtime-pack fetch and JSON reads are caller-cancellable and
 * retryable after a shared load rejects.
 *
 * Nothing imposes a deadline — how long a network fetch takes is the network's
 * business — so the caller's `signal` is the whole recovery story and it has to
 * actually release the cache entry.
 *
 * 1. Abort a stalled JSON read and require a phase-specific error.
 * 2. Retry that URL and cache the successful pack.
 * 3. Join one stalled fetch from two callers, abort the joiner, and require the
 *    shared attempt and forwarded fetch signal to cancel.
 * 4. Retry the shared URL, share a healthy pending and fulfilled load, and retry
 *    HTTP, malformed, fetch and JSON failures without retaining rejected
 *    entries.
 * 5. Load with a signal that was aborted before, abort one after its load, and
 *    load through the fetch of the host.
 *
 * @evidence contracts/testing.md#behavioral-verification loadTypiaRuntimePack aborts stalled JSON/fetch, forwards cancellation, evicts failures and shares healthy pending and fulfilled promise/record identity. Repeated calls at the failed URL recover actual authored module-text records.
 * @evidence contracts/testing.md#independent-expectations Controlled fetch counters and authored module-text records fix retry2 and healthy cache reuse. Exact phase diagnostics and cause identity distinguish cancellation; HTTP404, array, nonstring record and authored fetch/JSON errors independently distinguish rejected attempts.
 * @evidence contracts/testing.md#distinguishing-cases Stalled JSON/shared fetch abort and retry contrast with healthy pending/fulfilled sharing. HTTP404, array, nonstring record, fetch rejection and JSON rejection each evict before a successful retry. A signal aborted before, during and after a load; an authored transport against the host's own.
 * @evidence contracts/testing.md#execution-ownership This exported source unit calls the authored runtime loader with its own fetcher and leaves the global one alone, which reads one data URL. It owns every URL scenario, gate and cache assertion; other responses are doubles and no network or host runs.
 */
export const test_load_typia_runtime_pack_bounds_and_recovers_cache =
  async (): Promise<void> => {
    let transport: typeof fetch;
    const route: typeof fetch = (...request) => transport(...request);
    const load = (url: string, options: { signal?: AbortSignal } = {}) =>
      loadTypiaRuntimePack(url, { ...options, fetch: route });
    const jsonUrl = "https://pack.invalid/stalled-json.json";
    let jsonCalls = 0;
    let jsonSignal: AbortSignal | undefined;
    transport = (async (_input, init) => {
      jsonSignal = init?.signal ?? undefined;
      if (jsonCalls++ === 0)
        return {
          ok: true,
          json: () => new Promise(() => undefined),
        } as Response;
      return {
        ok: true,
        json: async () => ({ "typia/index.js": "module.exports = {};" }),
      } as Response;
    }) as typeof fetch;

    const stalledController = new AbortController();
    const stalled = load(jsonUrl, {
      signal: stalledController.signal,
    });
    stalledController.abort(new Error("reader gave up"));
    await assert.rejects(stalled, /aborted while reading JSON/);
    assert.equal(jsonSignal?.aborted, true);
    assert.deepEqual(await load(jsonUrl), {
      "typia/index.js": "module.exports = {};",
    });
    assert.equal(jsonCalls, 2);
    const recovered = load(jsonUrl);
    const recoveredAgain = load(jsonUrl);
    assert.equal(recoveredAgain, recovered);
    assert.equal(await recoveredAgain, await recovered);
    assert.equal(jsonCalls, 2, "fulfilled runtime packs must not fetch again");

    const sharedUrl = "https://pack.invalid/shared-fetch.json";
    let sharedCalls = 0;
    let sharedSignal: AbortSignal | undefined;
    transport = (async (_input, init) => {
      sharedSignal = init?.signal ?? undefined;
      if (sharedCalls++ === 0) return new Promise(() => undefined);
      return {
        ok: true,
        json: async () => ({ "typia/lib/index.js": "exports.ok = true;" }),
      } as Response;
    }) as typeof fetch;

    const first = load(sharedUrl);
    const controller = new AbortController();
    const second = load(sharedUrl, {
      signal: controller.signal,
    });
    assert.equal(first, second);
    const cause = new Error("new Execute started");
    controller.abort(cause);
    await assert.rejects(first, (error) => {
      assert.match(
        (error as Error).message,
        /aborted while fetching .*shared-fetch\.json/,
      );
      assert.equal((error as Error & { cause?: unknown }).cause, cause);
      return true;
    });
    await assert.rejects(second);
    assert.equal(sharedSignal?.aborted, true);

    assert.deepEqual(await load(sharedUrl), {
      "typia/lib/index.js": "exports.ok = true;",
    });
    assert.equal(sharedCalls, 2);

    const healthyUrl = "https://pack.invalid/runtime-healthy.json";
    let healthyCalls = 0;
    let resolveHealthy!: (response: Response) => void;
    const healthyResponse = new Promise<Response>((resolve) => {
      resolveHealthy = resolve;
    });
    transport = (async () => {
      healthyCalls++;
      return healthyResponse;
    }) as typeof fetch;
    const healthy = load(healthyUrl);
    const joined = load(healthyUrl);
    assert.strictEqual(joined, healthy);
    assert.equal(healthyCalls, 1);
    resolveHealthy(Response.json({ "typia/index.js": "HEALTHY" }));
    assert.deepEqual(await healthy, { "typia/index.js": "HEALTHY" });
    assert.strictEqual(await joined, await healthy);
    assert.strictEqual(load(healthyUrl), healthy);
    assert.equal(healthyCalls, 1);

    const malformedUrl = "https://pack.invalid/runtime-malformed.json";
    const malformedResponses = [
      new Response(null, { status: 404 }),
      Response.json(["not", "a", "record"]),
      Response.json({ "typia/index.js": 1 }),
      Response.json({ "typia/index.js": "RECOVERED" }),
    ];
    let malformedCalls = 0;
    transport = (async () =>
      malformedResponses[malformedCalls++]!) as typeof fetch;
    await assert.rejects(load(malformedUrl), /failed to fetch .*: 404/);
    await assert.rejects(
      load(malformedUrl),
      /expected a source-text record map/,
    );
    await assert.rejects(
      load(malformedUrl),
      /expected a source-text record map/,
    );
    assert.deepEqual(await load(malformedUrl), {
      "typia/index.js": "RECOVERED",
    });
    assert.equal(malformedCalls, 4);

    const rejectedUrl = "https://pack.invalid/runtime-rejected.json";
    const fetchError = new Error("authored fetch rejection");
    const jsonError = new Error("authored JSON rejection");
    let rejectedCalls = 0;
    transport = (async () => {
      if (++rejectedCalls === 1) throw fetchError;
      if (rejectedCalls === 2)
        return {
          ok: true,
          json: async () => {
            throw jsonError;
          },
        } as unknown as Response;
      return Response.json({ "typia/index.js": "RETRIED" });
    }) as typeof fetch;
    await assert.rejects(load(rejectedUrl), (error) => error === fetchError);
    await assert.rejects(load(rejectedUrl), (error) => error === jsonError);
    assert.deepEqual(await load(rejectedUrl), {
      "typia/index.js": "RETRIED",
    });
    assert.equal(rejectedCalls, 3);

    // This transport answers later and ignores its signal, so only the loader
    // can end the load of a caller that gave up before.
    const signals: (AbortSignal | null | undefined)[] = [];
    transport = (async (_input, init) => {
      signals.push(init?.signal);
      await new Promise((resolve) => setImmediate(resolve));
      return Response.json({ "typia/index.js": "LATER" });
    }) as typeof fetch;
    const signalUrl = "https://pack.invalid/runtime-signal.json";
    await assert.rejects(
      load(signalUrl, { signal: AbortSignal.abort() }),
      /aborted while fetching .*runtime-signal\.json/,
    );
    const finished = new AbortController();
    assert.deepEqual(await load(signalUrl, { signal: finished.signal }), {
      "typia/index.js": "LATER",
    });
    finished.abort();
    assert.deepEqual(
      signals.map((signal) => signal?.aborted),
      [true, false],
      "every fetch gets the signal of its load, which ignores its caller once it ended",
    );

    // The same call reaches the host's fetch, so the rows above hold its signal.
    assert.deepEqual(
      await loadTypiaRuntimePack(
        `data:application/json,${encodeURIComponent('{"typia/index.js":"HOST"}')}`,
      ),
      { "typia/index.js": "HOST" },
    );
  };
