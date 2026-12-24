// Temporary experiment. Writes the heap of a Metro process when it ends, right
// after the host collected its garbage.
const directory = process.env.TTSC_PROBE_SNAPSHOTS;
const role = process.argv[2];
const { isMainThread } = require("node:worker_threads");
if (
  directory !== undefined &&
  isMainThread &&
  /release-host\.ts$/.test(process.argv[1] ?? "") &&
  (role === "metro" || role === "worker")
)
  process.once("exit", () => {
    const fs = require("node:fs");
    const path = require("node:path");
    const v8 = require("node:v8");
    const files = Object.keys(require.cache);
    const bytes = {};
    for (const file of files) {
      const owner =
        /node_modules[\\/](?!.*node_modules[\\/])((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(
          file,
        )?.[1] ?? "other";
      const slot = (bytes[owner] ??= { files: 0, size: 0 });
      ++slot.files;
      slot.size += fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    }
    fs.writeFileSync(
      path.join(directory, `${role}.json`),
      JSON.stringify({
        ...process.memoryUsage(),
        code: v8.getHeapCodeStatistics(),
        spaces: Object.fromEntries(
          v8
            .getHeapSpaceStatistics()
            .map((space) => [space.space_name, space.space_used_size]),
        ),
        modules: bytes,
      }),
    );
    v8.writeHeapSnapshot(path.join(directory, `${role}.heapsnapshot`));
  });
