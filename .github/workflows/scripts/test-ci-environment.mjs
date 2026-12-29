import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { isMainModule } from "./is-main-module.mjs";

const repository = new URL("../../../", import.meta.url);
const read = (name) =>
  JSON.parse(fs.readFileSync(new URL(name, repository), "utf8"));

/**
 * Choose a distinct already-released Go toolchain adjacent to `installed` for
 * the Go delegation regression without hardcoding one release number.
 *
 * Decrements the patch version when positive (e.g. `go1.27.4` -> `go1.27.3`),
 * and falls back to the preceding minor `.0` release on a `.0` patch (e.g.
 * `go1.28.0` -> `go1.27.0`) so it never names an unreleased future patch.
 */
export function selectSecondGoToolchain(installed) {
  const match = /^go(\d+)\.(\d+)\.(\d+)$/.exec(installed.trim());
  if (match === null)
    throw new Error(`Unexpected Go toolchain version: ${installed}`);
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (patch > 0) return `go${major}.${minor}.${patch - 1}`;
  if (minor > 0) return `go${major}.${minor - 1}.0`;
  throw new Error(`No earlier Go toolchain exists before ${installed}`);
}

if (isMainModule(import.meta.url, process.argv[1], import.meta.main)) {
  const nodeRequest = process.env.TTSC_CI_NODE_REQUEST;
  if (process.argv[2] === "node") {
    let version = nodeRequest;
    if (nodeRequest === "floor") {
      const floor = read("packages/ttsc/package.json").engines?.node;
      const match =
        typeof floor === "string"
          ? /^>=\s*(\d+\.\d+\.\d+)$/.exec(floor.trim())
          : null;
      if (match === null)
        throw new Error(
          "engines.node must declare an exact >=major.minor.patch floor",
        );
      version = match[1];
    } else if (nodeRequest === "current") {
      const response = await fetch("https://nodejs.org/dist/index.json");
      if (!response.ok)
        throw new Error("Cannot read Node release index: " + response.status);
      const releases = await response.json();
      const stable = releases
        .map(({ version }) => version)
        .filter((version) => /^v\d+\.\d+\.\d+$/.test(version))
        .sort((left, right) =>
          left.localeCompare(right, "en", { numeric: true }),
        );
      if (stable.length === 0)
        throw new Error("Node release index has no stable version");
      version = stable.at(-1).slice(1);
    } else if (nodeRequest !== "24.x") {
      throw new Error("Unknown test runtime Node request: " + nodeRequest);
    }
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
    console.log(
      `Test runtime Node request: ${nodeRequest} resolved to ${version}`,
    );
  } else if (process.argv[2] === "second-go") {
    const installed = execFileSync("go", ["env", "GOVERSION"], {
      env: { ...process.env, GOTOOLCHAIN: "local" },
      encoding: "utf8",
    }).trim();
    const expected = selectSecondGoToolchain(installed);
    const second = execFileSync("go", ["env", "GOVERSION"], {
      env: { ...process.env, GOTOOLCHAIN: expected },
      encoding: "utf8",
    }).trim();
    if (second !== expected)
      throw new Error(`Expected Go ${expected}, observed ${second}`);
    fs.appendFileSync(
      process.env.GITHUB_ENV,
      `TTSC_CI_SECOND_GO_VERSION=${second}\n`,
    );
    console.log(
      `Prepared second Go toolchain: ${second} (installed ${installed})`,
    );
  } else if (process.argv[2] === "profile") {
    const require = createRequire(
      new URL("tests/test-e2e/package.json", repository),
    );
    const compiler = require("typescript/package.json");
    const traceRoot = process.env.TTSC_E2E_TRACE;
    const checkout = execFileSync(
      "git",
      ["--no-optional-locks", "rev-parse", "HEAD"],
      {
        cwd: repository,
        encoding: "utf8",
      },
    ).trim();
    if (checkout !== process.env.GITHUB_SHA)
      throw new Error(`Unexpected CI checkout ${checkout}`);
    const profile = {
      suite: process.env.TTSC_CI_SUITE,
      cell: process.env.TTSC_CI_CELL,
      head: process.env.TTSC_CI_HEAD,
      checkout,
      event: process.env.GITHUB_EVENT_NAME,
      run: process.env.GITHUB_RUN_ID,
      attempt: process.env.GITHUB_RUN_ATTEMPT,
      runner: {
        platform: process.platform,
        arch: process.arch,
        image: process.env.ImageOS ?? null,
        version: process.env.ImageVersion ?? null,
      },
      node: { request: nodeRequest, version: process.versions.node },
      go: process.env.TTSC_CI_GO_VERSION,
      secondGo: process.env.TTSC_CI_SECOND_GO_VERSION ?? null,
      workspaceCompiler: {
        version: compiler.version,
        gitHead: compiler.gitHead ?? null,
      },
    };
    if (!path.isAbsolute(traceRoot ?? ""))
      throw new Error("Test observation directory must be absolute");
    fs.mkdirSync(traceRoot, { recursive: true });
    fs.writeFileSync(
      path.join(traceRoot, "ci-profile.json"),
      JSON.stringify(profile, null, 2) + "\n",
    );
    console.log(`TTSC_CI_PROFILE ${JSON.stringify(profile)}`);
  } else {
    throw new Error("Expected node, second-go, or profile");
  }
}
