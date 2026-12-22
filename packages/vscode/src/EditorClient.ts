import type { LanguageClient } from "vscode-languageclient/node";

import type { ManagedClient } from "./ManagedClient";

/** What the extension asks of a language client. */
export type EditorClient = ManagedClient &
  Pick<
    LanguageClient,
    "onNotification" | "protocol2CodeConverter" | "sendRequest"
  > & {
    /**
     * Restart the server when it ends next, instead of reporting a crash.
     *
     * @evidence contracts/common.md#principled-implementation
     *   The server announces that end, so no crash has to be guessed.
     *
     * @evidence contracts/common.md#clear-and-simple-design
     *   It takes no argument, because only the next end is announced.
     *
     * @evidence contracts/common.md#prohibited-implementation-shortcuts
     *   Later ends keep the ordinary crash policy.
     *
     * @evidence contracts/common.md#meaningful-documentation
     *   The comment names the one end it applies to.
     *
     * @evidenceExclude contracts/portability.md#os-neutral-implementation
     *   It is a function type and opens no file or process.
     *
     * @evidenceExclude contracts/performance.md#efficient-algorithms
     *   It is a function type with no computation to cost.
     *
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work
     *   It is a function type; its implementation owns any reuse.
     *
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
     *   It is a function type and holds no state, handle or task.
     */
    expectPluginSelectionRestart: () => void;
  };
