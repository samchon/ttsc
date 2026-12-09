// Start the real graph viewer, then run the shared sleep a plugin build wait in
// its preparation runs, and report which of the viewer's own termination
// listeners a signal would reach: once installed, right after the wait, and
// once the event loop turned. The child ends before preparation starts, so the
// producer named by TTSC_GRAPH_BINARY never runs.
const { runView } = require(process.env.VIEW_MODULE);
const { OwnedSynchronousProcess } = require(process.env.SLEEP_MODULE);

const signals = ["SIGINT", "SIGTERM"];
const before = new Map(
  signals.map((signal) => [signal, new Set(process.listeners(signal))]),
);
runView(["--cwd", process.env.PROJECT, "--port", "0", "--no-open"]);
const viewer = signals.flatMap((signal) =>
  process
    .listeners(signal)
    .filter((listener) => !before.get(signal).has(listener))
    .map((listener) => [signal, listener]),
);
const reachable = () =>
  viewer.filter(([signal, listener]) =>
    process.listeners(signal).includes(listener),
  ).length;
const installed = reachable();
OwnedSynchronousProcess.sleep(1);
const waiting = reachable();
setImmediate(() => {
  process.stdout.write(
    JSON.stringify({ installed, waiting, turned: reachable() }),
  );
  process.exit(0);
});
