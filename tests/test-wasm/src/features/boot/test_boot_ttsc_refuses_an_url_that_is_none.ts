import { TestValidator } from "@nestia/e2e";
import { bootTtsc } from "@ttsc/wasm";

/**
 * Verifies a boot with an unreadable URL rejects before it touches the page.
 *
 * The default runtime script is a sibling of the binary, so a binary without a
 * readable URL has none. The failure must reach the caller as a rejection, and
 * it must not occupy the API name.
 *
 * 1. Boot an URL whose host is no address.
 * 2. Require the rejection of the URL parser, twice.
 * 3. Require that no filesystem was installed.
 *
 * @evidence contracts/testing.md#behavioral-verification bootTtsc is called without any stub of the page, so a synchronous throw, a fetch or an installed global fails.
 * @evidence contracts/testing.md#independent-expectations The WHATWG URL standard refuses an open bracket as a host, and Node reports it with ERR_INVALID_URL.
 * @evidence contracts/testing.md#distinguishing-cases The second call shows that the first left no boot behind to join or to wait for; valid URLs belong to the other boot units.
 * @evidence contracts/testing.md#execution-ownership The unit calls the authored bootTtsc in Node and starts no runtime.
 */
export const test_boot_ttsc_refuses_an_url_that_is_none =
  async (): Promise<void> => {
    const boot = (): Promise<string | undefined> =>
      bootTtsc({ apiName: "ttscNoUrl", wasmUrl: "http://[" }).then(
        () => undefined,
        (error: NodeJS.ErrnoException) => error.code,
      );
    TestValidator.equals(
      "rejections",
      [await boot(), await boot()],
      ["ERR_INVALID_URL", "ERR_INVALID_URL"],
    );
    TestValidator.equals("installed filesystem", "fs" in globalThis, false);
  };
