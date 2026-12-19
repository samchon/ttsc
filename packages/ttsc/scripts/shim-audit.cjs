// Run the shim completeness audit over the bridges, forwarding the mode flags
// (-check by default, or -fix / -write-baseline). The bridges are standalone
// modules outside the repository workspace.
const { spawnSync } = require("node:child_process");

const mode = process.argv.slice(2);
const result = spawnSync(
  "go",
  [
    "-C",
    "tools/shim_audit",
    "run",
    "-mod=readonly",
    ".",
    ...(mode.length === 0 ? ["-check"] : mode),
    "-anchor",
    "../../bridge/ast",
    "-shim",
    "../../bridge",
  ],
  {
    cwd: `${__dirname}/..`,
    env: { ...process.env, GOWORK: "off" },
    stdio: "inherit",
  },
);
if (result.error) throw result.error;
process.exit(result.status ?? 1);
