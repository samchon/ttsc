// Run the shim completeness audit over the bridges, forwarding the mode flags
// (-check by default, or -fix / -write-baseline). The default mode first
// requires the generated bridge files to be what their generator writes. The
// bridges are standalone modules outside the repository workspace.
const { spawnSync } = require("node:child_process");

const mode = process.argv.slice(2);
if (mode.length === 0)
  go([
    "run",
    "-modfile=tools/gen_shims/go.mod",
    "./tools/gen_shims/main.go",
    "-check",
  ]);
go([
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
]);

function go(args) {
  const result = spawnSync("go", args, {
    cwd: `${__dirname}/..`,
    env: { ...process.env, GOWORK: "off" },
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
