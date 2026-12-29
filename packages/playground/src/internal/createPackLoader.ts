import type { PlaygroundFetch } from "../structures/IPlaygroundDependencyInstallOptions";

interface IPackLoad {
  controller: AbortController;
  promise: Promise<Record<string, string>>;
  settled: boolean;
}

/**
 * Create a loader of JSON packs, each a map from a path to its source text.
 *
 * The loader fetches a pack once per URL and transport and keeps it. Concurrent
 * callers share one load, so the abort of any of them ends it for all. A load
 * that fails leaves the cache, and the next call starts from scratch. Nothing
 * else ends a load: how long a fetch takes belongs to the network.
 *
 * @param name Public function that the errors name.
 * @evidence contracts/common.md#principled-implementation Fetch, AbortController and Promise sharing carry the site's pack. A transport may ignore its signal, so each wait also ends by the abort itself.
 * @evidence contracts/common.md#clear-and-simple-design The source pack and the runtime pack differ in their purpose alone, so one loader owns sharing, cancellation and the shape of both.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Failures stay failures: a rejected load is evicted instead of becoming an empty pack, and no deadline is invented.
 * @evidence contracts/common.md#meaningful-documentation The comment states what is shared, what ends a load and why no timeout exists.
 */
export function createPackLoader(
  name: string,
): (
  url: string,
  options: { fetch?: PlaygroundFetch; signal?: AbortSignal },
) => Promise<Record<string, string>> {
  const caches = new WeakMap<PlaygroundFetch, Map<string, IPackLoad>>();
  return (url, options) => {
    // Both are called alone and never as a member, as the browser requires.
    const transport: PlaygroundFetch = options.fetch ?? fetch;
    let cache = caches.get(transport);
    if (cache === undefined) caches.set(transport, (cache = new Map()));
    let load = cache.get(url);
    if (load === undefined) {
      const owner = cache;
      let created!: IPackLoad;
      created = start(name, url, transport, () => {
        if (owner.get(url) === created) owner.delete(url);
      });
      load = created;
      cache.set(url, load);
    }
    follow(load, options.signal);
    return load.promise;
  };
}

function start(
  name: string,
  url: string,
  transport: PlaygroundFetch,
  onFailure: () => void,
): IPackLoad {
  const controller = new AbortController();
  const { signal } = controller;
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  // Silence rejections when aborted settles outside a live race.
  void aborted.catch(() => {});
  let phase = `fetching ${url}`;
  const load: IPackLoad = {
    controller,
    promise: undefined as unknown as Promise<Record<string, string>>,
    settled: false,
  };
  const read = async (): Promise<Record<string, string>> => {
    const response = await Promise.race([transport(url, { signal }), aborted]);
    try {
      if (!response.ok)
        throw new Error(`${name}: failed to fetch ${url}: ${response.status}`);
      phase = `reading JSON from ${url}`;
      const pack: unknown = await Promise.race([response.json(), aborted]);
      if (!isPack(pack))
        throw new Error(`${name}: expected a source-text record map.`);
      return pack;
    } catch (error) {
      void response.body?.cancel().catch(() => undefined);
      throw error;
    }
  };
  load.promise = read()
    .catch((error: unknown) => {
      onFailure();
      throw signal.aborted
        ? new Error(`${name}: aborted while ${phase}.`, {
            cause: signal.reason,
          })
        : error;
    })
    .finally(() => {
      load.settled = true;
      signal.removeEventListener("abort", onAbort);
    });
  return load;
}

/** End the load when the caller aborts, as long as it runs. */
function follow(load: IPackLoad, caller: AbortSignal | undefined): void {
  if (caller === undefined || load.settled) return;
  const abort = (): void => load.controller.abort(caller.reason);
  if (caller.aborted) return abort();
  caller.addEventListener("abort", abort, { once: true });
  const unlink = (): void => caller.removeEventListener("abort", abort);
  void load.promise.then(unlink, unlink);
}

function isPack(pack: unknown): pack is Record<string, string> {
  return (
    typeof pack === "object" &&
    pack !== null &&
    !Array.isArray(pack) &&
    Object.values(pack).every((value) => typeof value === "string")
  );
}
