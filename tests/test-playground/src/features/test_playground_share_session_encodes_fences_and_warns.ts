import assert from "node:assert/strict";

import {
  type PlaygroundShareLabel,
  PlaygroundShareSession,
  decodeSharedPlaygroundSource,
} from "../../../../packages/playground/src/react/internal/PlaygroundShareSession";
import { expireTimer } from "../../../utils/src/internal/expireTimer";

/**
 * Verifies the playground share session encodes/decodes `?script=` URLs,
 * updates history regardless of clipboard outcome, warns on long URLs, fences
 * overlapping clipboard writes by epoch, and clears timers on dispose.
 *
 * 1. Share a short source through an accepting clipboard and verify URL
 *    round-trip, null warning, `"Copied ✓"`, and reset to `"Share"` on timer.
 * 2. Update the source without recreating the session to exceed `warnBytes`,
 *    overlap a slow rejecting clipboard write with a fast accepting one, and
 *    verify the stale rejection cannot overwrite the newer label.
 * 3. Share without a clipboard (plain HTTP) to verify `"Copy failed"` while
 *    history still updates, then dispose before a pending write settles.
 *
 * @evidence contracts/testing.md#behavioral-verification PlaygroundShareSession and decodeSharedPlaygroundSource run over injected URL, history and clipboard doubles; real timers are ended deterministically via expireTimer.
 * @evidence contracts/testing.md#independent-expectations Round-tripped source matches the authored text verbatim; byte warning threshold, literal button labels and history URLs derive directly from the contract.
 * @evidence contracts/testing.md#distinguishing-cases Short vs long URLs, accepting vs rejecting vs missing clipboard, out-of-order settlement and disposal after share each have distinct assertions.
 * @evidence contracts/testing.md#execution-ownership Runs in-process with injected browser boundaries and expireTimer; no DOM, React render or real clipboard runs.
 */
export const test_playground_share_session_encodes_fences_and_warns =
  async (): Promise<void> => {
    assert.equal(decodeSharedPlaygroundSource(""), null);
    assert.equal(decodeSharedPlaygroundSource("?other=1"), null);

    let currentSource = "export const greeting = 'hello';";
    const replacedUrls: string[] = [];
    const labels: PlaygroundShareLabel[] = [];
    const warnings: Array<string | null> = [];
    let clipboard: Pick<Clipboard, "writeText"> | undefined = {
      writeText: async () => undefined,
    };

    const session = new PlaygroundShareSession({
      getSource: () => currentSource,
      getHref: () => "https://ttsc.dev/playground/?tab=js",
      replaceUrl: (url) => replacedUrls.push(url),
      getClipboard: () => clipboard,
      onLabel: (label) => labels.push(label),
      onWarning: (warning) => warnings.push(warning),
      labelResetMs: 1800,
      warnBytes: 120,
    });

    await session.share();
    assert.equal(replacedUrls.length, 1);
    const firstUrl = new URL(replacedUrls[0]!);
    assert.equal(firstUrl.searchParams.get("tab"), "js");
    assert.equal(decodeSharedPlaygroundSource(firstUrl.search), currentSource);
    assert.deepEqual(warnings, [null]);
    assert.deepEqual(labels, ["Copied ✓"]);

    await expireTimer(1800);
    assert.deepEqual(labels, ["Copied ✓", "Share"]);

    // Overlapping clipboard calls: slow first failure must not overwrite fast second success.
    currentSource =
      "export const longPayload = " + JSON.stringify("x".repeat(400)) + ";";
    let rejectFirst!: (error: Error) => void;
    let resolveSecond!: () => void;
    let writeCall = 0;
    clipboard = {
      writeText: () => {
        writeCall++;
        if (writeCall === 1) {
          return new Promise<void>((_resolve, reject) => {
            rejectFirst = reject;
          });
        }
        return new Promise<void>((resolve) => {
          resolveSecond = resolve;
        });
      },
    };
    const firstShare = session.share();
    assert.match(warnings.at(-1) ?? "", /Share URL is \d+ bytes/);
    const secondShare = session.share();
    resolveSecond();
    await secondShare;
    rejectFirst(new Error("clipboard denied"));
    await firstShare;
    assert.deepEqual(labels, ["Copied ✓", "Share", "Copied ✓"]);

    // Plain HTTP (no clipboard): history still updates and label reports Copy failed.
    clipboard = undefined;
    currentSource = "const short = 1;";
    await session.share();
    assert.equal(warnings.at(-1), null);
    assert.equal(
      decodeSharedPlaygroundSource(new URL(replacedUrls.at(-1)!).search),
      "const short = 1;",
    );
    assert.equal(labels.at(-1), "Copy failed");

    // Dispose fences pending clipboard settlement and clears active timer.
    let resolveDisposed!: () => void;
    clipboard = {
      writeText: () =>
        new Promise<void>((resolve) => {
          resolveDisposed = resolve;
        }),
    };
    const countBeforeDispose = labels.length;
    const disposedShare = session.share();
    session.dispose();
    resolveDisposed();
    await disposedShare;
    assert.equal(labels.length, countBeforeDispose);
  };
