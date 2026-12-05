import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const repository = new URL("../../../", import.meta.url);
const nodeRequest = process.env.TTSC_CI_NODE_REQUEST;
const read = (name) =>
  JSON.parse(fs.readFileSync(new URL(name, repository), "utf8"));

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
} else if (process.argv[2] === "legacy-typescript") {
  const { version } = read(
    "tests/test-e2e/fixtures/ttsc/compiler-target-probe/typescript-7.1.json",
  );
  const file = new URL("pnpm-workspace.yaml", repository);
  const before = fs.readFileSync(file, "utf8");
  const after = before.replace(
    /^(catalogs:\s+typescript:\s+typescript: ).*$/m,
    (_, prefix) => prefix + version,
  );
  if (after === before)
    throw new Error(
      "pnpm-workspace.yaml has no typescript catalog entry to replace",
    );
  fs.writeFileSync(file, after);
  console.info("TypeScript catalog: " + version);
} else if (process.argv[2] === "profile") {
  const require = createRequire(
    new URL("tests/test-e2e/package.json", repository),
  );
  const compiler = require("typescript/package.json");
  const traceRoot = process.env.TTSC_E2E_TRACE;
  const checkout = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repository,
    encoding: "utf8",
  }).trim();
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
    cache: {
      mode: process.env.TTSC_CI_CACHE_MODE,
      goMatch: process.env.TTSC_CI_GO_CACHE_MATCH || null,
      pnpmHit: process.env.TTSC_CI_PNPM_CACHE_HIT === "true",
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
  throw new Error("Expected node, legacy-typescript, or profile");
}
