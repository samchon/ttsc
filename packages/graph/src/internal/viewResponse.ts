/** What the viewer serves once its graph is prepared. */
interface IViewPage {
  graphJson: string;
  indexHtml: Buffer;
  viewerJs: Buffer;
}

/** One HTTP answer of the viewer. */
interface IViewResponse {
  status: number;
  headers: Record<string, string>;
  body: string | Buffer;
}

/**
 * Decide what the viewer answers to one request.
 *
 * Without a page, before the graph is prepared or after the viewer was stopped,
 * the answer is 503 and closes the connection. The query of an address selects
 * nothing, and an address that names no asset is the page itself.
 *
 * @evidence contracts/common.md#principled-implementation The presence of the page alone decides readiness, so no request can be answered from a graph that is not there.
 * @evidence contracts/common.md#clear-and-simple-design The mapping from page and address to response is separate from the server that owns connections and lifetime.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing page answers unavailable instead of an empty graph.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the two unready moments and how an address is read.
 * @evidence contracts/performance.md#reuse-equivalent-work Every answer refers to the page's prepared bytes; nothing is encoded or read again per request.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Three comparisons of one short address.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns a small record over buffers the caller owns and retains nothing.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Maps a URL path to bytes in memory; no file, path or process.
 */
export function viewResponse(
  page: IViewPage | undefined,
  address: string | undefined,
): IViewResponse {
  if (page === undefined)
    return {
      status: 503,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        connection: "close",
      },
      body: "The graph viewer is not ready.\n",
    };
  const [type, body] = ((): [string, string | Buffer] => {
    switch ((address ?? "/").split("?")[0]) {
      case "/graph.json":
        return ["application/json", page.graphJson];
      case "/viewer.js":
        return ["application/javascript; charset=utf-8", page.viewerJs];
      default:
        return ["text/html; charset=utf-8", page.indexHtml];
    }
  })();
  return { status: 200, headers: { "content-type": type }, body };
}
