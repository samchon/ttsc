import * as vscode from "vscode";
import {
  CloseAction,
  type ErrorHandler,
  LanguageClient,
  State,
} from "vscode-languageclient/node";

import type { EditorClient } from "./EditorClient";
import { createExtension } from "./createExtension";
import {
  type ExpectedServerRestartHandler,
  createExpectedServerRestartHandler,
} from "./expectedServerRestart";

const expectedRestartHandlers = new WeakMap<
  TtscLanguageClient,
  ExpectedServerRestartHandler
>();

class TtscLanguageClient extends LanguageClient implements EditorClient {
  public override createDefaultErrorHandler(
    maxRestartCount?: number,
  ): ErrorHandler {
    const controller = createExpectedServerRestartHandler(
      super.createDefaultErrorHandler(maxRestartCount),
      {
        action: CloseAction.Restart,
        handled: true,
        message: "ttsc plugin selection changed; restarting language server.",
      },
      {
        action: CloseAction.DoNotRestart,
        handled: true,
        message: "ttsc language server ended.",
      },
    );
    // The base constructor calls this method before any field of this class
    // exists, so the controller cannot be stored in one.
    expectedRestartHandlers.set(this, controller);
    return controller.errorHandler;
  }

  /**
   * Log an error, and show it only while the client is running. The registry
   * reports a failed start once, where the library would raise three messages.
   */
  public override error(
    message: string,
    data?: unknown,
    showNotification?: boolean | "force",
  ): void {
    super.error(
      message,
      data,
      expectedRestartHandlers.get(this)?.phase === "running"
        ? showNotification
        : false,
    );
  }

  public expectPluginSelectionRestart(): void {
    expectedRestartHandlers.get(this)?.expectRestart();
  }

  public async launch(): Promise<void> {
    // When the connection closes early, the library forgets the start it is
    // running and that call resolves as if the server were ready. A second call
    // returns the start in progress itself, which does reject.
    this.start().catch(() => undefined);
    await this.start();
    const controller = expectedRestartHandlers.get(this);
    if (controller?.phase === "starting") controller.phase = "running";
  }

  public retire(): void {
    const controller = expectedRestartHandlers.get(this);
    if (controller) controller.phase = "retired";
  }

  public get starting(): Promise<void> | undefined {
    return this.state === State.Starting ? this.start() : undefined;
  }
}

const extension = createExtension({
  editor: vscode,
  createClient: (name, serverOptions, clientOptions) =>
    new TtscLanguageClient("ttsc", name, serverOptions, clientOptions),
});

/**
 * Register extension commands and workspace events, then reconcile
 * project-owned language clients.
 *
 * One serialized queue prevents overlapping root plans. It does not wait for
 * servers to become ready, so one stuck start blocks neither the other roots
 * nor the restart command. Active documents select their own project; a startup
 * failure is shown once and waits for the user. Client entries own config
 * watchers; subscriptions own command and event handlers and the trace
 * channel.
 *
 * @evidence contracts/common.md#principled-implementation
 *   VS Code commands/events, RelativePattern, WorkspaceEdit and the
 *   LanguageClient subclass error-handler override are supported extension
 *   points. Extension-owned client routing, warning history and trace state
 *   change through these boundaries.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   Activation registers editor boundaries and delegates root planning, client
 *   lifetime and saved-state edits to named helpers. One queue serializes all
 *   reconciliation, including command-initiated startup and workspace events.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Reconciliation sorts d open documents and plans r roots in O(d log d +
 *   r squared) local work beyond project discovery. Root sets are workspace
 *   projects, not source files. Within one reconciliation, each distinct
 *   document-directory/workspace-boundary pair has one discovery result,
 *   including absence. Launcher discovery belongs to that result; toolchain
 *   resolution occurs only when a client starts, not once per document.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   The registry and each entry's ready promise share existing and in-flight
 *   clients by physical root identity. Within one reconciliation, documents in
 *   the same directory share one discovery result, and the active launch spec
 *   serves both the candidate set and the preferred-root decision. Server
 *   launch options are built only when a client starts. Later events rediscover
 *   configuration instead of caching stale disk state.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   The context owns subscriptions and the trace channel. Client entries own
 *   transports and config watchers for planned roots; superseded roots stop
 *   before replacements, failed starts release watchers, and deactivation
 *   attempts every retained client's stop and releases its watcher.
 *   Serialized event tasks remain queued until processed; there is no hard
 *   backlog cap, and stop failures are reported rather than certified as release.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Disk-backed commands reject dirty targets before sending and before
 *   applying results; real server failures are surfaced without test-mode
 *   branches or replaced foreign methods.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   File URIs use Uri.fsPath for Node resolution and Uri.parse/Uri.file at
 *   explicit conversion boundaries. Shared root identity handles native
 *   aliases; server launchers use platform-specific argument preparation.
 *   Protocol ranges remain zero-based UTF-16, not compiler byte offsets.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   JSDoc separates command/event registration, serialized reconciliation,
 *   startup failure handling and subscription ownership. Purpose, conditions
 *   and reasons use separate native paragraphs under the documentation skill;
 *   member comments remain beside their fields.
 */
export function activate(context: vscode.ExtensionContext): Promise<void> {
  return extension.activate(context);
}

/**
 * Stop every retained language client and release its config watcher after
 * queued reconciliation, then clear the shared trace reference.
 *
 * Closing the registry makes queued startup tasks no-ops. It attempts every
 * stop and logs rejected stops, so one failure does not prevent other client
 * teardown. Each watcher is released even when its client stop rejects.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The supported LanguageClient.stop lifecycle and Promise queue own
 *   teardown. Clearing the owned map before awaiting stops prevents stale
 *   routing; errors are reported instead of pretending every process stopped.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One teardown waits for reconciliation and collects all stop outcomes.
 *   The finalizer clears the trace reference even if teardown fails, while
 *   the closed registry prevents queued work from reopening clients.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   With r retained clients, teardown creates O(r) stop promises and inspects
 *   O(r) outcomes. Independent stops proceed together and the registry reports
 *   each rejection.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   Client stops are ownership-ending effects, not equivalent computations to
 *   cache or share across subsequent activation sessions.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   The extension clears client routing, awaits every retained transport's
 *   stop and releases its watcher, trace reference and warning history. Context
 *   subscriptions own editor registrations and channel disposal. Rejected
 *   stops are logged; successful OS process release is not assumed on failure.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   No foreign methods or host globals are patched.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   No new process command or filesystem operation occurs here. Each client
 *   owns its supported native transport shutdown; all roots follow the same
 *   settled-results policy.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   JSDoc explains the closed registry, queue ordering, all-client stop
 *   attempts and rejected-stop logging so one failure does not skip teardown.
 *   Purpose, conditions and reasons use separate native paragraphs under the
 *   documentation skill; member comments remain beside their fields.
 */
export function deactivate(): Promise<void> {
  return extension.deactivate();
}
