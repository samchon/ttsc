import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

// The full build remains the release and cross-platform verification boundary.
// E2E installs only the platform packages of its own system, so `--host` leaves
// out those of the others and builds every remaining package.
const root = fileURLToPath(new URL("../", import.meta.url));
const options = process.argv.slice(2);
if (options.some((option) => option !== "--host"))
  throw new Error("Unknown build option: " + options.join(" "));

const filters = ["./packages/*", "lint-contributor-demo"];
if (options.includes("--host")) {
  for (const [owner, prefix] of [
    ["ttsc", "@ttsc/"],
    ["graph", "@ttsc/graph-"],
  ]) {
    const manifest = JSON.parse(
      fs.readFileSync(new URL(`../packages/${owner}/package.json`, import.meta.url), "utf8"),
    );
    const nativePackages = Object.keys(manifest.optionalDependencies).filter((name) =>
      name.startsWith(prefix),
    );
    const host = `${prefix}${process.platform}-${process.arch}`;
    if (!nativePackages.includes(host))
      throw new Error("No platform package for this build host: " + host);
    for (const name of nativePackages)
      if (name !== host) filters.push("!" + name);
  }
}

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
