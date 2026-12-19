import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The full build remains the release and cross-platform verification boundary.
const root = fileURLToPath(new URL("../", import.meta.url));
const options = process.argv.slice(2);
if (options.length > 0)
  throw new Error("Unknown build option: " + options.join(" "));

const filters = ["./packages/*", "lint-contributor-demo"];
// @ttsc/graph builds typia's transform, which cannot compile against the
// TypeScript 7.1.2 target until samchon/typia#2572 is released. Graph and its
// platform packages sit out every build until then.
filters.push("!@ttsc/graph", "!@ttsc/graph-*");

const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error("Run the build through pnpm run build");
// pnpm is a JavaScript entry under corepack and npm installs, and a native
// executable under its standalone installer; only the former runs through Node.
const script = /\.[cm]?js$/i.test(pnpm);
const result = spawnSync(
  script ? process.execPath : pnpm,
  [
    ...(script ? [pnpm] : []),
    ...filters.flatMap((filter) => ["--filter", filter]),
    "-r",
    "--workspace-concurrency=1",
    "build",
  ],
  { cwd: root, stdio: "inherit", windowsHide: true },
);
if (result.error) throw result.error;
if (result.signal) throw new Error("Build terminated by signal " + result.signal);
process.exitCode = result.status ?? 1;
