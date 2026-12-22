import type { TtscTransformFilesystemOperations } from "../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";

/**
 * Supply a plugin build environment instead of reading one through Go.
 *
 * `host` is what the environment is now, which a case changes. A reading stays
 * qualified until the label of its directory changes, as the native reader's
 * does while its witnesses hold.
 */
export function supplyBuildEnvironments(label: string): {
  host: {
    /** Label of every directory without one of its own. */
    label: string;
    /** Labels of single directories. */
    directories: Map<string, string>;
    /** Directories an async owner prepared, in order. */
    prepared: string[];
  };
  readings: NonNullable<TtscTransformFilesystemOperations["buildEnvironments"]>;
} {
  const host = {
    label,
    directories: new Map<string, string>(),
    prepared: [] as string[],
  };
  const known = new Map<string, string>();
  const current = (directory: string): string =>
    host.directories.get(directory) ?? host.label;
  const read = (directory: string): string => {
    known.set(directory, current(directory));
    return current(directory);
  };
  return {
    host,
    readings: {
      cachedAll: (directories) =>
        new Map(
          [...directories].map((directory) => [
            directory,
            known.get(directory) === current(directory)
              ? known.get(directory)
              : undefined,
          ]),
        ),
      read,
      prepare: async (directory) => {
        host.prepared.push(directory);
        return read(directory);
      },
    },
  };
}
