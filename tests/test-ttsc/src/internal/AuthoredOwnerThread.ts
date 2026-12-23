import { EventEmitter } from "node:events";

import type { ResidentCheckProcess } from "../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcess";
import type { ResidentCheckProcessProtocol } from "../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessProtocol";

/**
 * The owner thread of a resident host, without a thread.
 *
 * It keeps every command it hears. Retired before it was given a host, it ends
 * in a later turn of the event loop, as the real one does. Any other event is
 * the test's to emit.
 */
export class AuthoredOwnerThread extends EventEmitter {
  /** What it was sent, in order. */
  public readonly commands: ResidentCheckProcessProtocol.Command[] = [];

  /** It, as the product's `open` returns one. */
  public get worker(): ReturnType<typeof ResidentCheckProcess.open> {
    return this as unknown as ReturnType<typeof ResidentCheckProcess.open>;
  }

  public postMessage(command: ResidentCheckProcessProtocol.Command): void {
    this.commands.push(command);
    if (command.kind === "retire" && this.commands.length === 1)
      setImmediate(() => this.emit("exit", 0));
  }

  public unref(): void {}
}
