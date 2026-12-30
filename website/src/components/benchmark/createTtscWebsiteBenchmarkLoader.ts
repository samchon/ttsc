/**
 * Makes the loader of one published JSON file.
 *
 * All parts of a page share one request and its answer. A failure is not kept,
 * so the next part that asks requests the file again.
 *
 * @param url Path of the file on the site.
 * @param absent The answer when the site has no such file. Without it, a missing
 *   file is a failure like any other.
 * @param request Sends the request, with `fetch` by default.
 */
export default function createTtscWebsiteBenchmarkLoader<T>(
  url: string,
  absent?: { value: T },
  request: (url: string) => Promise<Response> = (target) => fetch(target),
): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    if (pending === undefined) {
      pending = request(url).then((response) => {
        if (response.status === 404 && absent !== undefined)
          return absent.value;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<T>;
      });
      pending.catch(() => {
        pending = undefined;
      });
    }
    return pending;
  };
}
