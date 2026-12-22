import type { LanguageClient } from "vscode-languageclient/node";

import type { ManagedClient } from "./ManagedClient";

/**
 * What the extension asks of a language client.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The members are the client's own, and the server announces the end that
 *   `expectPluginSelectionRestart` waits for, so no crash has to be guessed.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   Only what the extension calls is asked for.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Ends after the announced one keep the ordinary crash policy.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The added member's comment names the one end it applies to.
 *
 * @evidenceExclude contracts/portability.md#os-neutral-implementation
 *   It is a type and opens no file or process.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   It is a type with no computation to cost.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   It is a type; its implementation owns any reuse.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   It is a type and holds no state, handle or task.
 */
export type EditorClient = ManagedClient &
  Pick<
    LanguageClient,
    "onNotification" | "protocol2CodeConverter" | "sendRequest"
  > & {
    /** Restart the server when it ends next, instead of reporting a crash. */
    expectPluginSelectionRestart: () => void;
  };
