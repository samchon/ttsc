import type { watchDirectory } from "../../../../packages/ttsc/src/launcher/internal/watch/watchDirectory";

/**
 * Open directory watches whose events and failures the test authors.
 *
 * @param refuse Throws where the system would refuse the watch.
 * @returns The opener, and every watch it opened in order.
 */
export function authorDirectoryWatches(
  refuse: (location: string) => void = () => undefined,
): {
  open: typeof watchDirectory;
  watches: {
    active: boolean;
    fail: (error: Error) => void;
    listener: Parameters<typeof watchDirectory>[2];
    location: string;
  }[];
} {
  const watches: ReturnType<typeof authorDirectoryWatches>["watches"] = [];
  return {
    open: (location, _recursive, listener) => {
      refuse(location);
      const watch: (typeof watches)[number] = {
        active: true,
        fail: () => undefined,
        listener,
        location,
      };
      watches.push(watch);
      return {
        close: () => {
          watch.active = false;
        },
        on: (_event, report) => {
          watch.fail = report;
        },
      };
    },
    watches,
  };
}
