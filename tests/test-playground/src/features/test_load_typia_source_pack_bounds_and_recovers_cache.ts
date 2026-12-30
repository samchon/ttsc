import assert from "node:assert/strict";
import { getEventListeners } from "node:events";

import { loadTypiaSourcePack } from "../../../../packages/playground/src/compiler/loadTypiaSourcePack";
import { loadTypiaRuntimePack } from "../../../../packages/playground/src/sandbox/loadTypiaRuntimePack";

/**
 * Verifies source-pack fetch and JSON reads are caller-cancellable, retryable,
 * and single-flight while healthy.
 *
 * A response can deliver headers but leave its body pending forever. Because
 * the URL cache held that pending promise, every later worker boot inherited
 * the same dead request instead of attempting recovery. Nothing here imposes a
 * deadline — how long a network fetch takes is the network's business — so the
 * caller's `signal` is the whole recovery story and it has to actually release
 * the cache entry.
 *
 * 1. Abort a stalled JSON body, then retry that URL successfully.
 * 2. Abort two callers sharing a stalled fetch, then retry from a fresh fetch.
 * 3. Resolve two healthy callers through one fetch and one shared promise.
 * 4. Load the same URL by another transport, by the fetch of the host and by the
 *    runtime loader, and require no shared pack.
 *
 * @evidence contracts/testing.md#behavioral-verification loadTypiaSourcePack aborts stalled JSON/fetch, evicts failed attempts, shares a healthy load and preserves fulfilled promise/record identity only within the same URL and fetch transport.
 * @evidence contracts/testing.md#independent-expectations Independent source-text records, captured AbortSignals and fetch counters determine retries and reuse; a second transport returns distinct literal bytes for the same URL, excluding URL-only cache contamination.
 * @evidence contracts/testing.md#distinguishing-cases JSON cancellation, shared-fetch joiner cancellation, successful retry, concurrent healthy callers and fulfilled reuse each retain a concrete assertion; the same URL by another transport and by the runtime loader contrasts with that reuse.
 * @evidence contracts/testing.md#execution-ownership This source-unit entry owns its local injected fetch implementations, controlled response promises and every cache row; it calls the loader directly without WASM boot or a Worker, and the fetch of the host reads one data URL.
 */
export const test_load_typia_source_pack_bounds_and_recovers_cache =
  async (): Promise<void> => {
    const jsonUrl = "https://pack.invalid/source-stalled-json.json";
    let jsonCalls = 0;
    let jsonSignal: AbortSignal | undefined;
    let jsonBodyCancelled = 0;
    const jsonFetch = async (
      _input: string,
      init?: RequestInit,
    ): Promise<Response> => {
      jsonSignal = init?.signal ?? undefined;
      if (jsonCalls++ === 0) {
        return {
          ok: true,
          body: {
            cancel: () => {
              jsonBodyCancelled++;
              return Promise.reject(new Error("cancel rejected"));
            },
          },
          json: () => new Promise(() => undefined),
        } as unknown as Response;
      }
      return {
        ok: true,
        json: async () => ({ "typia/index.ts": "export {};" }),
      } as Response;
    };

    const stalledController = new AbortController();
    const stalled = loadTypiaSourcePack({
      url: jsonUrl,
      fetch: jsonFetch,
      signal: stalledController.signal,
    });
    await Promise.resolve();
    stalledController.abort(new Error("reader gave up"));
    await assert.rejects(
      stalled,
      /aborted while reading JSON from .*source-stalled-json\.json/,
    );
    assert.equal(jsonSignal?.aborted, true);
    assert.equal(
      jsonBodyCancelled,
      1,
      "aborting a pending JSON read must cancel response.body",
    );
    assert.deepEqual(
      await loadTypiaSourcePack({
        url: jsonUrl,
        fetch: jsonFetch,
      }),
      { "typia/index.ts": "export {};" },
    );
    assert.equal(jsonCalls, 2);

    const sharedUrl = "https://pack.invalid/source-shared-fetch.json";
    let sharedCalls = 0;
    let sharedSignal: AbortSignal | undefined;
    const sharedFetch = async (
      _input: string,
      init?: RequestInit,
    ): Promise<Response> => {
      sharedSignal = init?.signal ?? undefined;
      if (sharedCalls++ === 0) return new Promise(() => undefined);
      return {
        ok: true,
        json: async () => ({ "typia/lib/index.ts": "export {};" }),
      } as Response;
    };

    const first = loadTypiaSourcePack({
      url: sharedUrl,
      fetch: sharedFetch,
    });
    const controller = new AbortController();
    const second = loadTypiaSourcePack({
      url: sharedUrl,
      fetch: sharedFetch,
      signal: controller.signal,
    });
    assert.equal(first, second);
    const cause = new Error("worker boot cancelled");
    controller.abort(cause);
    await assert.rejects(first, (error) => {
      assert.match(
        (error as Error).message,
        /aborted while fetching .*source-shared-fetch\.json/,
      );
      assert.equal((error as Error & { cause?: unknown }).cause, cause);
      return true;
    });
    await assert.rejects(second);
    assert.equal(sharedSignal?.aborted, true);
    assert.deepEqual(
      await loadTypiaSourcePack({
        url: sharedUrl,
        fetch: sharedFetch,
      }),
      { "typia/lib/index.ts": "export {};" },
    );
    assert.equal(sharedCalls, 2);

    const healthyUrl = "https://pack.invalid/source-healthy.json";
    let healthyCalls = 0;
    let resolveHealthy!: (response: Response) => void;
    const healthyResponse = new Promise<Response>((resolve) => {
      resolveHealthy = resolve;
    });
    const healthyFetch = async (): Promise<Response> => {
      healthyCalls++;
      return healthyResponse;
    };
    const healthyFirst = loadTypiaSourcePack({
      url: healthyUrl,
      fetch: healthyFetch,
    });
    const healthySecond = loadTypiaSourcePack({
      url: healthyUrl,
      fetch: healthyFetch,
    });
    assert.equal(healthyFirst, healthySecond);
    assert.equal(healthyCalls, 1);
    resolveHealthy({
      ok: true,
      json: async () => ({ "typia/package.json": "{}" }),
    } as Response);
    assert.deepEqual(await healthyFirst, { "typia/package.json": "{}" });
    assert.deepEqual(await healthySecond, { "typia/package.json": "{}" });
    const cached = loadTypiaSourcePack({
      url: healthyUrl,
      fetch: healthyFetch,
    });
    assert.equal(
      cached,
      healthyFirst,
      "fulfilled source loads retain promise identity",
    );
    assert.equal(await cached, await healthyFirst);
    // Settled cache hits must attach zero abort listeners and never mutate the
    // settled load's controller when a later caller supplies a live or aborted signal.
    const lateController = new AbortController();
    const cachedWithSignal = loadTypiaSourcePack({
      url: healthyUrl,
      fetch: healthyFetch,
      signal: lateController.signal,
    });
    assert.equal(
      getEventListeners(lateController.signal, "abort").length,
      0,
      "settled pack cache hit must attach zero abort listeners",
    );
    assert.equal(await cachedWithSignal, await healthyFirst);
    assert.equal(
      await loadTypiaSourcePack({
        url: healthyUrl,
        fetch: healthyFetch,
        signal: AbortSignal.abort(new Error("late abort")),
      }),
      await healthyFirst,
    );
    assert.equal(
      healthyCalls,
      1,
      "fulfilled source loads must not fetch again",
    );
    let independentCalls = 0;
    const independent = await loadTypiaSourcePack({
      url: healthyUrl,
      fetch: async () => {
        independentCalls++;
        return Response.json({
          "typia/package.json": '{"transport":"second"}',
        });
      },
    });
    assert.deepEqual(independent, {
      "typia/package.json": '{"transport":"second"}',
    });
    assert.equal(
      independentCalls,
      1,
      "another transport must own its own same-URL load",
    );
    await loadTypiaRuntimePack(healthyUrl, { fetch: healthyFetch });
    assert.equal(healthyCalls, 2, "the two loaders share no pack");
    assert.deepEqual(
      await loadTypiaSourcePack({
        url: `data:application/json,${encodeURIComponent('{"typia/package.json":"HOST"}')}`,
      }),
      { "typia/package.json": "HOST" },
    );

    // Non-OK HTTP response cancels response.body without masking the HTTP error.
    let failedBodyCancelled = 0;
    await assert.rejects(
      () =>
        loadTypiaSourcePack({
          url: "https://pack.invalid/source-500.json",
          fetch: async () =>
            ({
              ok: false,
              status: 500,
              body: {
                cancel: () => {
                  failedBodyCancelled++;
                  return Promise.reject(new Error("body cancel failed"));
                },
              },
              json: async () => ({}),
            }) as unknown as Response,
        }),
      /failed to fetch https:\/\/pack\.invalid\/source-500\.json: 500/,
    );
    assert.equal(
      failedBodyCancelled,
      1,
      "non-OK pack response must cancel response.body",
    );
  };
