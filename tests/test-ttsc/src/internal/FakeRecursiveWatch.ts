import type { FilesystemWatch } from "../../../../packages/ttsc/src/launcher/internal/watch/FilesystemWatch";

/**
 * An injectable `fs.watch` that records each native watch, so a case delivers
 * the events and the failure itself.
 */
export class FakeRecursiveWatch {
  public readonly opened: INativeWatch[] = [];

  public readonly watch = ((
    location: string,
    options: unknown,
    listener: INativeWatch["listener"],
  ) => {
    const native: INativeWatch = {
      closes: 0,
      fail: () => {
        throw new Error("nobody listens for the failure");
      },
      listener,
      location,
      options,
    };
    this.opened.push(native);
    return {
      close: () => {
        native.closes += 1;
      },
      on: (_event: "error", fail: INativeWatch["fail"]) => {
        native.fail = fail;
      },
    };
  }) as unknown as FilesystemWatch;
}

interface INativeWatch {
  closes: number;
  fail: (error: Error) => void;
  listener: (event: string, filename: string | null) => void;
  location: string;
  options: unknown;
}
