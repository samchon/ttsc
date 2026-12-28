import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import TtscWebsiteBenchmarkGraphSearchParam from "../../../../../website/src/components/benchmark/graph/TtscWebsiteBenchmarkGraphSearchParam.ts";

/**
 * Verifies a chosen benchmark tab changes only its own parameter of the
 * address.
 *
 * A reader comes to a section of the page by its hash and shares the address
 * after a choice. Without the hash the link leads to the top of the page.
 *
 * 1. Choose a tab at addresses with and without a hash and other parameters.
 * 2. Read the choice back, and read and write without a window, as the server
 *    does.
 *
 * @evidence contracts/testing.md#behavioral-verification The module that every tab of the page calls writes into the supplied history.
 * @evidence contracts/testing.md#independent-expectations Each expected address is written out by hand.
 * @evidence contracts/testing.md#distinguishing-cases A hash, a foreign parameter and an older choice are each there and missing, so a loss of either one shows.
 * @evidence contracts/testing.md#execution-ownership The window is a value of the case and is removed afterwards. No page is opened.
 */
export function test_benchmark_tab_choice_keeps_the_rest_of_the_address(): void {
  const { initial, write } = TtscWebsiteBenchmarkGraphSearchParam;
  const ledger = new TestFailureLedger();
  const own = Object.getOwnPropertyDescriptor(globalThis, "window");
  const open = (address: string): string[] => {
    const written: string[] = [];
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        location: { href: `https://ttsc.dev${address}` },
        history: {
          replaceState: (_state: unknown, _title: string, next: string) =>
            void written.push(next),
        },
      },
    });
    return written;
  };
  try {
    for (const [address, expected] of [
      ["/docs/benchmark/", "/docs/benchmark/?model=sol"],
      ["/docs/benchmark/#graph", "/docs/benchmark/?model=sol#graph"],
      [
        "/docs/benchmark/?model=terra&project=zod#graph",
        "/docs/benchmark/?model=sol&project=zod#graph",
      ],
    ] as const)
      ledger.row(address, () => {
        const written = open(address);
        write("model", "sol");
        assert.deepEqual(written, [expected]);
        open(expected);
        assert.equal(initial("model"), "sol");
        assert.equal(initial("absent"), null);
      });
    ledger.row("server", () => {
      Reflect.deleteProperty(globalThis, "window");
      write("model", "sol");
      assert.equal(initial("model"), null);
    });
  } finally {
    if (own === undefined) Reflect.deleteProperty(globalThis, "window");
    else Object.defineProperty(globalThis, "window", own);
  }
  ledger.throwIfFailed("a choice changed more than its own parameter");
}
