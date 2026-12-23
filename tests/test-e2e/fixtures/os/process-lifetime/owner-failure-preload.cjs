const { isMainThread } = require("node:worker_threads");

// Exercise actual owner-thread failure before it can acquire a native child.
// The owner thread inherits the environment, not the observer's arguments.
if (isMainThread) process.env.TTSC_TEST_OWNER_FAILURE = process.argv.at(-1);
else {
  if (process.env.TTSC_TEST_OWNER_FAILURE === "error") throw new Error("authored resident owner startup error");
  process.exit(7);
}
