import type {
  CloseAction,
  ErrorHandler,
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  State,
} from "vscode-languageclient/node";

import type { EditorClient } from "./EditorClient";
import {
  type ExpectedServerRestartHandler,
  createExpectedServerRestartHandler,
} from "./expectedServerRestart";

/**
 * Minimal language-client base surface required by
 * {@link createManagedLanguageClientFactory}.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Declares only the public LanguageClient lifecycle, error-handler and
 *   request surface that extension management wraps.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   Structural typing allows both vscode-languageclient's LanguageClient and
 *   in-memory unit doubles to supply the base class without globals.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Exposes standard client methods rather than internal transport fields.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   JSDoc identifies the minimal base-class contract.
 *
 * @evidenceExclude contracts/portability.md#os-neutral-implementation
 *   Type definition only; performs no path or process work.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   Type definition only; owns no computation.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   Type definition only; coordinates no cache.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   Type definition only; retains no resource.
 */
export type ManagedLanguageClientBase = Pick<
  LanguageClient,
  | "createDefaultErrorHandler"
  | "error"
  | "onNotification"
  | "protocol2CodeConverter"
  | "sendRequest"
  | "start"
  | "state"
  | "stop"
>;

interface BaseClassInstance {
  readonly state: State;
  createDefaultErrorHandler(maxRestartCount?: number): ErrorHandler;
  error(
    message: string,
    data?: unknown,
    showNotification?: boolean | "force",
  ): void;
  start(): Promise<void>;
  stop(): Promise<void>;
  onNotification: ManagedLanguageClientBase["onNotification"];
  protocol2CodeConverter: ManagedLanguageClientBase["protocol2CodeConverter"];
  sendRequest: ManagedLanguageClientBase["sendRequest"];
}

/**
 * Build a language-client factory whose clients bridge plugin-selection
 * restarts, phase-gated error notifications, and safe start/retire semantics.
 *
 * The base `LanguageClient` constructor invokes `createDefaultErrorHandler`
 * before subclass fields initialize, so each instance's restart controller
 * lives in a per-factory `WeakMap`.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Subclasses the supplied base constructor via the documented
 *   createDefaultErrorHandler and error overrides and delegates phase/restart
 *   policy to createExpectedServerRestartHandler.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   Separates lifecycle subclass behavior from extension.ts's VS Code host
 *   imports so pure unit tests can exercise every override in process.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Uses constructor parameterization instead of monkey-patching LanguageClient
 *   prototypes or global module hooks.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs explain the WeakMap base-constructor ordering constraint
 *   and the bridged lifecycle behaviors.
 *
 * @evidenceExclude contracts/portability.md#os-neutral-implementation
 *   Delegates transport and process management to the supplied base client.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   Subclass definition runs once per factory; each override performs O(1)
 *   WeakMap lookup and forwarding.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   One generated subclass serves every client created by the factory.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Restart controllers live in a WeakMap keyed by client instance and are
 *   reclaimed automatically when each client is garbage-collected.
 */
export function createManagedLanguageClientFactory<
  TBase extends ManagedLanguageClientBase,
>(
  BaseClient: new (
    id: string,
    name: string,
    serverOptions: ServerOptions,
    clientOptions: LanguageClientOptions,
  ) => TBase,
  actions: {
    restart: CloseAction;
    doNotRestart: CloseAction;
    startingState: State;
  },
): (
  name: string,
  serverOptions: ServerOptions,
  clientOptions: LanguageClientOptions,
) => TBase & EditorClient {
  const expectedRestartHandlers = new WeakMap<
    object,
    ExpectedServerRestartHandler
  >();

  const Base = BaseClient as unknown as new (
    ...args: unknown[]
  ) => BaseClassInstance;

  class ManagedLanguageClient extends Base implements EditorClient {
    public override createDefaultErrorHandler(
      maxRestartCount?: number,
    ): ErrorHandler {
      const controller = createExpectedServerRestartHandler(
        super.createDefaultErrorHandler(maxRestartCount),
        {
          action: actions.restart,
          handled: true,
          message: "ttsc plugin selection changed; restarting language server.",
        },
        {
          action: actions.doNotRestart,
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
     * reports a failed start once, where the library would raise three
     * messages.
     */
    public override error(
      message: string,
      data?: unknown,
      showNotification?: boolean | "force",
    ): void {
      super.error(
        message,
        data,
        expectedRestartHandlers.get(this)?.notification(showNotification) ??
          false,
      );
    }

    public expectPluginSelectionRestart(): void {
      expectedRestartHandlers.get(this)?.expectRestart();
    }

    public launch(): Promise<void> {
      // The base constructor always creates the controller.
      return expectedRestartHandlers.get(this)!.launch(() => this.start());
    }

    public retire(): void {
      expectedRestartHandlers.get(this)!.phase = "retired";
    }

    public get starting(): Promise<void> | undefined {
      return this.state === actions.startingState ? this.start() : undefined;
    }
  }

  return (name, serverOptions, clientOptions) =>
    new ManagedLanguageClient(
      "ttsc",
      name,
      serverOptions,
      clientOptions,
    ) as unknown as TBase & EditorClient;
}
