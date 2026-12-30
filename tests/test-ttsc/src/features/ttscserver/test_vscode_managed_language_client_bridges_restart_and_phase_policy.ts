import assert from "node:assert/strict";

import {
  type ManagedLanguageClientBase,
  createManagedLanguageClientFactory,
} from "../../../../../packages/vscode/src/createManagedLanguageClient";

type FactoryActions = Parameters<typeof createManagedLanguageClientFactory>[1];
type ClientFactory = ReturnType<typeof createManagedLanguageClientFactory>;
type ServerOptions = Parameters<ClientFactory>[1];
type ClientOptions = Parameters<ClientFactory>[2];
type ErrorHandler = ReturnType<
  ManagedLanguageClientBase["createDefaultErrorHandler"]
>;

/**
 * Verifies the managed language-client factory bridges base-constructor WeakMap
 * error-handler registration, phase-gated error notifications, one-shot
 * plugin-selection restarts, launch, retire, and starting checks.
 *
 * 1. Construct a client via an in-memory FakeLanguageClient base class whose
 *    constructor invokes `createDefaultErrorHandler` before subclass fields
 *    exist (mirroring vscode-languageclient).
 * 2. Assert `error()` suppresses editor notifications while starting and after
 *    retiring, and forwards `showNotification` only while running.
 * 3. Assert `expectPluginSelectionRestart()` causes the next `closed()` to return
 *    `CloseAction.Restart` without invoking the fallback handler, while
 *    subsequent unannounced closes fall back.
 * 4. Assert `launch()` invokes `start()` twice and transitions to running,
 *    `retire()` forces `CloseAction.DoNotRestart`, and `starting` calls
 *    `start()` only when `state === State.Starting` (0 calls otherwise).
 *
 * @evidence contracts/testing.md#behavioral-verification createManagedLanguageClientFactory wires every LanguageClient override to the WeakMap-backed restart controller, enforcing phase-gated notifications, one-shot plugin restart, launch transition, retire shutdown and starting-state gating.
 * @evidence contracts/testing.md#independent-expectations CloseAction and State enum values, double-start launch contract, and phase notification rules come from the documented extension and vscode-languageclient protocols.
 * @evidence contracts/testing.md#distinguishing-cases Starting vs running vs retired phases for both error() notifications and closed() actions, announced vs unannounced close, and State.Starting vs State.Running vs State.Stopped for the starting getter.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit test over an in-memory FakeLanguageClient subclass; no VS Code host, vscode-languageclient transport, or child process starts.
 */
export async function test_vscode_managed_language_client_bridges_restart_and_phase_policy(): Promise<void> {
  const CLOSE_DO_NOT_RESTART = 1 as FactoryActions["doNotRestart"];
  const CLOSE_RESTART = 2 as FactoryActions["restart"];
  const STATE_STOPPED = 1 as FactoryActions["startingState"];
  const STATE_RUNNING = 2 as FactoryActions["startingState"];
  const STATE_STARTING = 3 as FactoryActions["startingState"];

  let fallbackClosedCalls = 0;
  const loggedErrors: Array<{
    message: string;
    data: unknown;
    showNotification: boolean | "force" | undefined;
  }> = [];

  class FakeBaseClient implements ManagedLanguageClientBase {
    public state: FactoryActions["startingState"] = STATE_STOPPED;
    public readonly handler: ErrorHandler;
    public startCalls = 0;
    public readonly id: string;
    public readonly name: string;

    public constructor(
      id: string,
      name: string,
      _serverOptions: ServerOptions,
      _clientOptions: ClientOptions,
    ) {
      this.id = id;
      this.name = name;
      // Mirror vscode-languageclient: invoke createDefaultErrorHandler during
      // super() before any subclass field exists.
      this.handler = this.createDefaultErrorHandler(4);
    }

    public createDefaultErrorHandler(_maxRestartCount?: number): ErrorHandler {
      return {
        error: () => ({ action: 1 }),
        closed: () => {
          fallbackClosedCalls++;
          return { action: CLOSE_DO_NOT_RESTART, message: "fallback" };
        },
      };
    }

    public error(
      message: string,
      data?: unknown,
      showNotification?: boolean | "force",
    ): void {
      loggedErrors.push({ message, data, showNotification });
    }

    public async start(): Promise<void> {
      this.startCalls++;
    }

    public async stop(): Promise<void> {}

    public onNotification = (() => ({
      dispose: () => undefined,
    })) as unknown as ManagedLanguageClientBase["onNotification"];

    public sendRequest = (async () =>
      null) as unknown as ManagedLanguageClientBase["sendRequest"];

    public protocol2CodeConverter =
      {} as ManagedLanguageClientBase["protocol2CodeConverter"];
  }

  const createClient = createManagedLanguageClientFactory(FakeBaseClient, {
    restart: CLOSE_RESTART,
    doNotRestart: CLOSE_DO_NOT_RESTART,
    startingState: STATE_STARTING,
  });

  const client = createClient(
    "ttsc (demo)",
    {} as ServerOptions,
    {} as ClientOptions,
  );
  assert.equal(client.id, "ttsc");
  assert.equal(client.name, "ttsc (demo)");

  // 1. While starting: notifications suppressed, unannounced close ends.
  client.error("boot failure", { code: 1 }, true);
  assert.deepEqual(loggedErrors.at(-1), {
    message: "boot failure",
    data: { code: 1 },
    showNotification: false,
  });
  assert.deepEqual(await client.handler.closed(), {
    action: CLOSE_DO_NOT_RESTART,
    handled: true,
    message: "ttsc language server ended.",
  });
  assert.equal(fallbackClosedCalls, 0);

  // Work-count guard: `starting` calls start() ONLY when state === State.Starting.
  client.state = STATE_STOPPED;
  assert.equal(client.starting, undefined);
  assert.equal(client.startCalls, 0);
  client.state = STATE_RUNNING;
  assert.equal(client.starting, undefined);
  assert.equal(client.startCalls, 0);
  client.state = STATE_STARTING;
  await client.starting;
  assert.equal(client.startCalls, 1);

  // 2. launch() calls start() twice and transitions phase to running.
  client.startCalls = 0;
  await client.launch();
  assert.equal(client.startCalls, 2);

  client.error("runtime issue", undefined, "force");
  assert.deepEqual(loggedErrors.at(-1), {
    message: "runtime issue",
    data: undefined,
    showNotification: "force",
  });

  // 3. Announced plugin restart consumes one close without spending crash budget.
  client.expectPluginSelectionRestart();
  assert.deepEqual(await client.handler.closed(), {
    action: CLOSE_RESTART,
    handled: true,
    message: "ttsc plugin selection changed; restarting language server.",
  });
  assert.equal(fallbackClosedCalls, 0);

  // Unannounced close while running delegates to fallback.
  assert.deepEqual(await client.handler.closed(), {
    action: CLOSE_DO_NOT_RESTART,
    message: "fallback",
  });
  assert.equal(fallbackClosedCalls, 1);

  // 4. retire() suppresses notifications and refuses restarts.
  client.retire();
  client.error("shutdown noise", undefined, true);
  assert.deepEqual(loggedErrors.at(-1), {
    message: "shutdown noise",
    data: undefined,
    showNotification: false,
  });
  client.expectPluginSelectionRestart();
  assert.deepEqual(await client.handler.closed(), {
    action: CLOSE_DO_NOT_RESTART,
    handled: true,
    message: "ttsc language server ended.",
  });
  assert.equal(fallbackClosedCalls, 1);
}
