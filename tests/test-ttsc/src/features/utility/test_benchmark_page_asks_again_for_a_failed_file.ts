import assert from "node:assert/strict";

import createTtscWebsiteBenchmarkLoader from "../../../../../website/src/components/benchmark/createTtscWebsiteBenchmarkLoader.ts";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a benchmark page takes only a missing file for one that does not
 * exist, and asks again after every failure (#3958).
 *
 * 1. Answer a file that may be missing with status 404, with status 500, with
 *    broken JSON and with no connection, and load it twice each time.
 * 2. Load a file that must exist and is missing.
 * 3. Load a file from two parts of the page at once, and once more later.
 *
 * @evidence contracts/testing.md#behavioral-verification Every hook of the benchmark pages loads its file by this function, and the case reads what two loads answer.
 * @evidence contracts/testing.md#independent-expectations HTTP gives status 404 to a resource that is not there. Every other failure says nothing about the file.
 * @evidence contracts/testing.md#distinguishing-cases The same status 404 is an answer for an optional file and a failure for a required one. A kept answer costs one request, and a failed one two.
 * @evidence contracts/testing.md#execution-ownership The case answers the requests itself and opens no connection.
 */
export async function test_benchmark_page_asks_again_for_a_failed_file(): Promise<void> {
  const failures = new TestFailureLedger();
  const rows: [
    name: string,
    first: () => Response,
    optional: boolean,
    expected: [first: unknown, second: unknown, requests: number],
  ][] = [
    [
      "an optional file that is missing",
      () => new Response("", { status: 404 }),
      true,
      [null, null, 1],
    ],
    [
      "a required file that is missing",
      () => new Response("", { status: 404 }),
      false,
      ["HTTP 404", "file", 2],
    ],
    [
      "a failure of the server",
      () => new Response("", { status: 500 }),
      true,
      ["HTTP 500", "file", 2],
    ],
    [
      "a lost connection",
      () => {
        throw new TypeError("Failed to fetch");
      },
      true,
      ["Failed to fetch", "file", 2],
    ],
  ];
  for (const [name, first, optional, expected] of rows)
    await failures.rowAsync(name, async () => {
      const { load, requests } = page(first, optional);
      const answers = [await answer(load()), await answer(load())];
      assert.deepEqual([...answers, requests()], expected);
    });

  await failures.rowAsync("a broken file", async () => {
    const { load, requests } = page(() => new Response("{"), true);
    await assert.rejects(load(), SyntaxError);
    assert.deepEqual([await load(), requests()], ["file", 2]);
  });
  await failures.rowAsync("two parts of a page", async () => {
    const { load, requests } = page(() => Response.json("file"), false);
    assert.deepEqual(await Promise.all([load(), load()]), ["file", "file"]);
    assert.deepEqual([await load(), requests()], ["file", 1]);
  });
  failures.throwIfFailed("a benchmark page keeps a failure");
}

/** A page whose first request gets `first`, and every later one the file. */
function page(
  first: () => Response,
  optional: boolean,
): { load: () => Promise<string | null>; requests: () => number } {
  let requests = 0;
  return {
    load: createTtscWebsiteBenchmarkLoader<string | null>(
      "/benchmark/file.json",
      optional ? { value: null } : undefined,
      async () => (++requests === 1 ? first() : Response.json("file")),
    ),
    requests: () => requests,
  };
}

/** The answer of a load, or the message of its failure. */
const answer = (load: Promise<unknown>): Promise<unknown> =>
  load.catch((error: Error) => error.message);
