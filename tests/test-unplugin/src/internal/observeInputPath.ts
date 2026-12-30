import { realpath } from "../../../../packages/unplugin/src/core/observer/realpath";

/**
 * The path that the Windows observer names an input by, where `native` stands
 * for the answers of the system.
 */
export const observeInputPath = (
  location: string,
  native: (location: string) => string,
): string | undefined => realpath(location, native, "win32");
