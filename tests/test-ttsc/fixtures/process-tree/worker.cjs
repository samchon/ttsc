// A prebuild-like worker: it follows its owner, then runs a long-lived child
// synchronously, as a worker runs the compiler, so its own thread is blocked.
const { spawnSync } = require("node:child_process");
const { ProcessTree } = require(process.env.PROCESS_TREE_MODULE);
ProcessTree.followOwner(Number(process.argv[2]));
spawnSync(
  process.execPath,
  [
    "-e",
    'require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60000);',
    process.env.GRANDCHILD_PID_FILE,
  ],
  { stdio: "ignore", windowsHide: true },
);
