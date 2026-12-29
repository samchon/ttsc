import {
  compressToEncodedURIComponent,
  decompressFromEncodedURIComponent,
} from "lz-string";

import { copyToClipboard } from "./copyToClipboard";

const DEFAULT_SHARE_URL_WARN_BYTES = 2000;
const DEFAULT_SHARE_LABEL_RESET_MS = 1800;

/**
 * Feedback label rendered on the Share button.
 *
 * @evidence contracts/common.md#principled-implementation Three literal labels represent idle, confirmed clipboard copy and rejected/unavailable clipboard copy.
 * @evidence contracts/common.md#clear-and-simple-design One narrow string union drives both PlaygroundShareSession and PlaygroundShell.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every clipboard outcome is explicit; failures are never reported as copied.
 * @evidence contracts/common.md#meaningful-documentation Native prose names the button states under the documentation skill.
 */
export type PlaygroundShareLabel = "Share" | "Copied ✓" | "Copy failed";

/**
 * Host callbacks consumed by {@link PlaygroundShareSession}.
 *
 * Keeps URL history, clipboard access, timer scheduling and React state updates
 * behind plain callbacks so share ordering, stale clipboard settlements and
 * unmount cleanup are tested without a DOM.
 *
 * @evidence contracts/common.md#principled-implementation Each callback represents one browser or UI boundary needed to encode, persist and copy a share link.
 * @evidence contracts/common.md#clear-and-simple-design Isolates browser globals from share-epoch fencing and warning calculation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Production binds window/navigator directly while tests pass plain doubles without monkey-patching globals.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains the injected boundary under the documentation skill.
 */
export interface IPlaygroundShareSessionOptions {
  /**
   * Read the latest source text synchronously (avoids stale React closures).
   *
   * @evidence contracts/common.md#principled-implementation Reads the authoritative editor text at share time so keystroke listeners stay stable without encoding stale text.
   * @evidence contracts/common.md#clear-and-simple-design Decouples share encoding from React state dependencies.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Reads live source directly rather than caching an outdated snapshot.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains synchronous read rationale under the documentation skill.
   */
  getSource: () => string;

  /**
   * Read the current document URL used as the base for `?script=`.
   *
   * @evidence contracts/common.md#principled-implementation Supplies the real document location href so query encoding preserves origin, pathname and unrelated parameters.
   * @evidence contracts/common.md#clear-and-simple-design Isolates `window.location.href` access behind one callback.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Production reads `window.location.href`; tests pass plain URL strings without global mutation.
   * @evidence contracts/common.md#meaningful-documentation Native prose states URL base role under the documentation skill.
   */
  getHref: () => string;

  /**
   * Update the address bar to `url` without pushing a history entry.
   *
   * @evidence contracts/common.md#principled-implementation Persists the encoded `?script=` URL via `history.replaceState` even if clipboard writing is unavailable or fails.
   * @evidence contracts/common.md#clear-and-simple-design Keeps browser history side effects outside URL encoding logic.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Delegates to browser history replacement without mutating global history in tests.
   * @evidence contracts/common.md#meaningful-documentation Native prose states non-pushing address-bar update under the documentation skill.
   */
  replaceUrl: (url: string) => void;

  /**
   * Read the clipboard object, or undefined outside a secure context.
   *
   * @evidence contracts/common.md#principled-implementation Exposes optional clipboard availability explicitly so non-secure contexts surface failure instead of throwing.
   * @evidence contracts/common.md#clear-and-simple-design Isolates `navigator.clipboard` access behind one narrow callback.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Production reads `navigator.clipboard`; tests supply plain doubles without mutating `navigator`.
   * @evidence contracts/common.md#meaningful-documentation Native prose states undefined return outside secure contexts under the documentation skill.
   */
  getClipboard: () => Pick<Clipboard, "writeText"> | undefined;

  /**
   * Publish the current Share button label.
   *
   * @evidence contracts/common.md#principled-implementation Receives epoch-fenced idle, copied and copy-failed labels from the share session.
   * @evidence contracts/common.md#clear-and-simple-design Separates React label state from share timer management.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only publishes confirmed clipboard outcomes or timed idle resets.
   * @evidence contracts/common.md#meaningful-documentation Native prose states label publication role under the documentation skill.
   */
  onLabel: (label: PlaygroundShareLabel) => void;

  /**
   * Publish or clear the long-URL truncation warning.
   *
   * @evidence contracts/common.md#principled-implementation Reports when an encoded share link exceeds the byte threshold and clears the warning when a shorter link is shared.
   * @evidence contracts/common.md#clear-and-simple-design Keeps warning UI state outside URL length calculation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Compares real UTF-8 URL byte length against the configured threshold rather than suppressing long-link risk.
   * @evidence contracts/common.md#meaningful-documentation Native prose states warning publication and clearing under the documentation skill.
   */
  onWarning: (warning: string | null) => void;

  /** Milliseconds before the Share label resets to `"Share"`. Defaults to 1800. */
  labelResetMs?: number;

  /**
   * Byte threshold above which a truncation warning is published. Defaults to
   * 2000.
   */
  warnBytes?: number;
}

/**
 * Decode a `?script=` query parameter from a URL search string, or return null
 * when absent or unreadable.
 *
 * @evidence contracts/common.md#principled-implementation Reads the `script` query entry via URLSearchParams and decompresses it with lz-string; empty or corrupted values return null.
 * @evidence contracts/common.md#clear-and-simple-design Keeps share URL decoding beside encoding so both share one parameter name and codec.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Returns null rather than fabricating fallback source text on missing or invalid input.
 * @evidence contracts/common.md#meaningful-documentation Native prose states input form and null meaning under the documentation skill.
 */
export function decodeSharedPlaygroundSource(search: string): string | null {
  const encoded = new URLSearchParams(search).get("script");
  if (!encoded) return null;
  const decoded = decompressFromEncodedURIComponent(encoded);
  return decoded || null;
}

/**
 * Own share-URL encoding, clipboard copy epoch fencing, label-reset timers and
 * URL-length warnings independently of React rendering.
 *
 * Reading source through `getSource()` keeps the share handler identity stable
 * across keystrokes so keyboard shortcut listeners do not churn per character.
 *
 * @evidence contracts/common.md#principled-implementation Monotonic share epochs fence overlapping clipboard settlements and disposal; the address bar updates synchronously even when clipboard copying fails.
 * @evidence contracts/common.md#clear-and-simple-design Groups share encoding, warning threshold and timer ownership in one DOM-free class.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Label feedback follows actual copyToClipboard settlement rather than assuming write success.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain epoch fencing and stable callback identity under the documentation skill.
 */
export class PlaygroundShareSession {
  private epoch = 0;
  private labelTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly labelResetMs: number;
  private readonly warnBytes: number;

  public constructor(private readonly options: IPlaygroundShareSessionOptions) {
    this.labelResetMs = options.labelResetMs ?? DEFAULT_SHARE_LABEL_RESET_MS;
    this.warnBytes = options.warnBytes ?? DEFAULT_SHARE_URL_WARN_BYTES;
  }

  /**
   * Encode the latest source into `?script=`, update the URL, warn if long, and
   * copy to the clipboard with epoch-fenced label feedback.
   *
   * @evidence contracts/common.md#principled-implementation Encodes current source, updates history synchronously, evaluates the byte warning and fences the async clipboard result by epoch.
   * @evidence contracts/common.md#clear-and-simple-design One method drives click and keyboard share triggers identically.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Clipboard rejection publishes `"Copy failed"` and resets cleanly after the configured delay.
   * @evidence contracts/common.md#meaningful-documentation Native prose describes the synchronous and asynchronous effects under the documentation skill.
   */
  public share(): Promise<void> {
    const url = new URL(this.options.getHref());
    url.searchParams.set(
      "script",
      compressToEncodedURIComponent(this.options.getSource()),
    );
    const urlString = url.toString();
    // The address bar carries the link even when the clipboard refuses it.
    this.options.replaceUrl(urlString);
    if (urlString.length > this.warnBytes) {
      this.options.onWarning(
        `Share URL is ${urlString.length} bytes — some browsers truncate URLs past ~2KB. Consider sharing as a Gist instead.`,
      );
    } else {
      this.options.onWarning(null);
    }

    const epoch = ++this.epoch;
    this.clearLabelTimer();
    return copyToClipboard(urlString, this.options.getClipboard()).then(
      (accepted) => {
        if (this.epoch !== epoch) return;
        this.options.onLabel(accepted ? "Copied ✓" : "Copy failed");
        this.clearLabelTimer();
        const timer = setTimeout(() => {
          if (this.labelTimer === timer && this.epoch === epoch) {
            this.labelTimer = null;
            this.options.onLabel("Share");
          }
        }, this.labelResetMs);
        this.labelTimer = timer;
      },
    );
  }

  /**
   * Cancel pending clipboard feedback and label-reset timers on unmount.
   *
   * @evidence contracts/common.md#principled-implementation Advancing the epoch and clearing the timer guarantees no late callback publishes state after unmount.
   * @evidence contracts/common.md#clear-and-simple-design One disposal method owns all session cleanup.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Releases owned timers directly instead of relying on garbage collection.
   * @evidence contracts/common.md#meaningful-documentation Native prose states disposal effect under the documentation skill.
   */
  public dispose(): void {
    ++this.epoch;
    this.clearLabelTimer();
  }

  private clearLabelTimer(): void {
    if (this.labelTimer !== null) {
      clearTimeout(this.labelTimer);
      this.labelTimer = null;
    }
  }
}
