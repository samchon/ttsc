import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { ExperimentCommands } from "../../shared/src/ExperimentCommands.ts";
import { ExperimentTarballs } from "../../shared/src/ExperimentTarballs.ts";
import { assertConsoleOutput } from "../../shared/src/assertConsoleOutput.ts";

const experimentRoot = path.resolve(import.meta.dirname, "..");
const root = path.resolve(experimentRoot, "../..");
const commands = new ExperimentCommands();
const tarballs = new ExperimentTarballs(root, commands);
const workspace = path.join(experimentRoot, ".tmp", "project");
const skipPack = process.argv.includes("--skip-pack");
const consumer = process.argv
  .find((argument) => argument.startsWith("--consumer="))
  ?.slice("--consumer=".length);
const platformKey = `${process.platform}-${process.arch}`;
const platformPackage = `@ttsc/${platformKey}`;
const platformTarball = `ttsc-${platformKey}`;
const packageTarballs = ["banner", "lint", "paths", "strip"];
const allTarballs = ["ttsc", platformTarball, ...packageTarballs];
const registryDependencies = ["typescript@^7.0.2"];
const { runIndependent } = createRequire(import.meta.url)(
  "../../test-unplugin/src/contracts/run-independent.cjs",
);

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

async function main() {
  if (consumer !== undefined) {
    const relative = path.relative(
      path.join(experimentRoot, ".tmp"),
      path.resolve(consumer),
    );
    assert(
      relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative),
      "shared consumer must stay outside this scenario's temporary root",
    );
  } else if (!skipPack) {
    tarballs.pack(allTarballs, process.env.TTSC_INSTALL_SKIP_BUILD !== "1");
  }
  prepareWorkspace();
  if (consumer === undefined) {
    tarballs.install(workspace, registryDependencies, allTarballs);
  } else {
    // Both packed contracts use one actual dependency install. Keep this
    // scenario's sources separate from the adapter's mutable build fixtures.
    const modules = path.join(path.resolve(consumer), "node_modules");
    const destination = path.join(workspace, "node_modules");
    fs.mkdirSync(destination);
    for (const name of fs.readdirSync(modules)) {
      const source = path.join(
        modules,
        name === "typescript" ? "typescript-native" : name,
      );
      if (!fs.statSync(source).isDirectory()) continue;
      fs.symlinkSync(
        source,
        path.join(destination, name),
        process.platform === "win32" ? "junction" : "dir",
      );
    }
    const manifestPath = path.join(workspace, "package.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    // Retain this scenario's original automatic plugin discovery as well as
    // the explicit transforms and native TypeScript package resolution.
    manifest.dependencies = Object.fromEntries(
      [
        "ttsc",
        platformPackage,
        "typescript",
        ...packageTarballs.map((name) => `@ttsc/${name}`),
      ].map((name) => [name, name === "typescript" ? "^7.0.2" : "*"]),
    );
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  }
  const failed = await runIndependent(
    [
      verifyInstalledPackages,
      verifyTtscBuild,
      verifyTtsxRun,
      verifyLintConfigLoaderWithRealpathTemp,
    ],
    (verify) => {
      verify();
      return 0;
    },
  );
  assert(
    failed.length === 0,
    `Failed compiler installation contracts: ${failed.map((verify) => verify.name).join(", ")}`,
  );
  console.log("Success");
}

function prepareWorkspace() {
  fs.rmSync(path.join(experimentRoot, ".tmp"), {
    recursive: true,
    force: true,
  });
  fs.mkdirSync(path.join(workspace, "src"), { recursive: true });
  fs.mkdirSync(path.join(workspace, "src", "lib"), { recursive: true });
  fs.writeFileSync(
    path.join(workspace, "package.json"),
    JSON.stringify(
      {
        private: true,
        name: "@ttsc/experiment-install-consumer",
        version: "0.0.0",
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(workspace, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "commonjs",
          strict: true,
          declaration: true,
          declarationMap: true,
          sourceMap: true,
          outDir: "dist",
          rootDir: "src",
          paths: {
            "@lib/*": ["./src/lib/*"],
          },
          plugins: [
            {
              transform: "@ttsc/paths",
            },
            {
              transform: "@ttsc/banner",
            },
            {
              transform: "@ttsc/strip",
            },
          ],
        },
        include: ["src"],
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(workspace, "lint.config.json"),
    JSON.stringify({}, null, 2),
  );
  fs.writeFileSync(
    path.join(workspace, "banner.config.json"),
    JSON.stringify({ text: "License MIT" }, null, 2),
  );
  fs.writeFileSync(
    path.join(workspace, "strip.config.json"),
    JSON.stringify(
      { calls: ["console.debug"], statements: ["debugger"] },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(workspace, "src", "lib", "message.ts"),
    [
      "export interface Payload {",
      "  text: string;",
      "}",
      "",
      'export const message: Payload = { text: "installed-runner-ok" };',
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(workspace, "src", "main.ts"),
    [
      'import { message, type Payload } from "@lib/message";',
      "",
      'console.debug("strip-me");',
      "debugger;",
      "export const value: Payload = message;",
      "console.log(value.text);",
      "",
    ].join("\n"),
  );
}

function verifyInstalledPackages() {
  const platformBin = path.join(
    workspace,
    "node_modules",
    "@ttsc",
    platformKey,
    "bin",
    process.platform === "win32" ? "ttsc.exe" : "ttsc",
  );
  const platformGo = path.join(
    workspace,
    "node_modules",
    "@ttsc",
    platformKey,
    "bin",
    "go",
    "bin",
    process.platform === "win32" ? "go.exe" : "go",
  );
  assert(fs.existsSync(platformBin), `${platformPackage} binary must exist`);
  assert(
    fs.existsSync(platformGo),
    `${platformPackage} bundled Go compiler must exist`,
  );
  assert(
    !fs.existsSync(path.join(workspace, "node_modules", "ttsc", "native")),
    "ttsc package must not ship a workspace-local native fallback",
  );

  const platformVersion = commands.execute(
    platformBin,
    ["--version"],
    workspace,
    `${path.relative(workspace, platformBin)} --version`,
  ).stdout;
  assert(
    /^ttsc platform helper /m.test(platformVersion) &&
      /commit .+, built .+, .+\/.+, go /m.test(platformVersion),
    "the exact installed platform binary must print build metadata",
  );

  const version = commands.run("npx ttsc --version", workspace).stdout;
  assert(/^ttsc /m.test(version), "npx ttsc --version must print ttsc banner");
  const ttsx = commands.run("npx ttsx --version", workspace).stdout;
  assert(/^ttsx /m.test(ttsx), "npx ttsx --version must print ttsx banner");
}

function verifyTtscBuild() {
  runInstalledTtsc(["--cwd", ".", "--emit"], workspace);
  const output = path.join(workspace, "dist", "main.js");
  const messageOutput = path.join(workspace, "dist", "lib", "message.js");
  assert(fs.existsSync(output), "ttsc must emit dist/main.js");
  assert(fs.existsSync(messageOutput), "ttsc must emit dist/lib/message.js");
  const declaration = path.join(workspace, "dist", "main.d.ts");
  const jsMapFile = path.join(workspace, "dist", "main.js.map");
  const dtsMapFile = path.join(workspace, "dist", "main.d.ts.map");
  assert(fs.existsSync(declaration), "ttsc must emit dist/main.d.ts");
  assert(fs.existsSync(jsMapFile), "ttsc must emit dist/main.js.map");
  assert(fs.existsSync(dtsMapFile), "ttsc must emit dist/main.d.ts.map");
  const emitted = fs.readFileSync(output, "utf8");
  const emittedMessage = fs.readFileSync(messageOutput, "utf8");
  const emittedDeclaration = fs.readFileSync(declaration, "utf8");
  const expectedBanner = bannerPreamble("License MIT");
  assert(
    countOccurrences(emitted, expectedBanner) === 1,
    "ttsc must build and run @ttsc/banner from tarball with the bundled Go compiler",
  );
  assert(
    emittedDeclaration.startsWith(expectedBanner) &&
      countOccurrences(emittedDeclaration, expectedBanner) === 1,
    "ttsc must emit @ttsc/banner into declarations",
  );
  assert(
    /require\("\.\/lib\/message\.js"\)/.test(emitted),
    "ttsc must build and run @ttsc/paths from tarball for JavaScript output",
  );
  assert(
    /from "\.\/lib\/message\.js"/.test(emittedDeclaration),
    "ttsc must build and run @ttsc/paths from tarball for declaration output",
  );
  assert(
    !/console\.debug|strip-me|\bdebugger\b/.test(emitted),
    "ttsc must build and run @ttsc/strip from tarball before emit",
  );
  assert(
    emittedMessage.includes('"installed-runner-ok"'),
    "emitted JavaScript must contain the source string literal",
  );
  assert(
    /console\.log\(/.test(emitted),
    "emitted JavaScript must preserve the intended console.log call",
  );
  assert(
    JSON.parse(fs.readFileSync(jsMapFile, "utf8")).version === 3,
    "JavaScript source map must be valid version 3 JSON",
  );
  assert(
    JSON.parse(fs.readFileSync(dtsMapFile, "utf8")).version === 3,
    "declaration source map must be valid version 3 JSON",
  );
  assertConsoleOutput(
    "node dist/main.js",
    commands.execute(
      process.execPath,
      [output],
      workspace,
      "node dist/main.js",
    ).stdout,
    "installed-runner-ok",
  );
}

function verifyTtsxRun() {
  assertConsoleOutput(
    "npx ttsx --cwd . src/main.ts",
    commands.run("npx ttsx --cwd . src/main.ts", workspace).stdout,
    "installed-runner-ok",
  );
}

function verifyLintConfigLoaderWithRealpathTemp() {
  const base = path.join(experimentRoot, ".tmp", "realpath-temp");
  const realTemp = path.join(base, "private", "var");
  const linkTemp = path.join(base, "var");
  const project = path.join(base, "Users", "project");

  fs.rmSync(base, { recursive: true, force: true });
  fs.mkdirSync(realTemp, { recursive: true });
  fs.mkdirSync(path.join(project, "src"), { recursive: true });
  fs.symlinkSync(
    realTemp,
    linkTemp,
    process.platform === "win32" ? "junction" : "dir",
  );
  fs.symlinkSync(
    path.join(workspace, "node_modules"),
    path.join(project, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  fs.writeFileSync(
    path.join(project, "package.json"),
    JSON.stringify(
      {
        private: true,
        name: "@ttsc/experiment-lint-realpath-temp",
        version: "0.0.0",
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(project, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "commonjs",
          strict: true,
          noEmit: true,
          rootDir: "src",
          plugins: [
            {
              transform: "@ttsc/lint",
              configFile: "./lint.config.ts",
            },
          ],
        },
        include: ["src"],
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(project, "lint.config.ts"),
    [
      "export default {",
      "  rules: {",
      '    "no-var": "error",',
      "  },",
      "};",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(path.join(project, "src", "main.ts"), "var value = 1;\n");

  const result = spawnInstalledTtsc(["--cwd", ".", "--noEmit"], project, {
    TMPDIR: linkTemp,
    TMP: linkTemp,
    TEMP: linkTemp,
  });
  assert(
    result.status !== 0,
    "installed ttsc lint realpath-temp check must report the configured rule",
  );
  assert(
    result.stderr.includes("[no-var]"),
    `installed ttsc lint realpath-temp check must load lint.config.ts and report no-var, got:\n${result.stderr}`,
  );
  assert(
    !result.stderr.includes("ERR_MODULE_NOT_FOUND"),
    `installed ttsc lint realpath-temp check must not lose lint.config.ts through loader realpath drift:\n${result.stderr}`,
  );
}

function bannerPreamble(text) {
  const lines = text.split(/\r?\n/).filter((line, index, all) => {
    return index < all.length - 1 || line.trim() !== "";
  });
  const sep = "-".repeat(64);
  return [
    "/**",
    ` * ${sep}`,
    ...lines.map((line) => ` * ${line.replaceAll("*/", "* /")}`),
    " *",
    " * @packageDocumentation",
    " */",
  ]
    .join("\n")
    .concat("\n");
}

function countOccurrences(text, search) {
  return text.split(search).length - 1;
}

function runInstalledTtsc(args, cwd) {
  const result = spawnInstalledTtsc(args, cwd);
  assert(
    result.status === 0,
    `installed ttsc failed with status ${result.status}`,
  );
  return result;
}

function spawnInstalledTtsc(args, cwd, extraEnv = {}) {
  const launcher = path.join(
    cwd,
    "node_modules",
    "ttsc",
    "lib",
    "launcher",
    "ttsc.js",
  );
  const embeddedGo = path.join(
    cwd,
    "node_modules",
    "@ttsc",
    platformKey,
    "bin",
    "go",
    "bin",
    process.platform === "win32" ? "go.exe" : "go",
  );
  assert(fs.existsSync(launcher), "installed ttsc launcher must exist");
  assert(fs.existsSync(embeddedGo), "embedded Go compiler must exist");
  const ttsx = path.join(
    cwd,
    "node_modules",
    "ttsc",
    "lib",
    "launcher",
    "ttsx.js",
  );
  assert(fs.existsSync(ttsx), "installed ttsx launcher must exist");

  return commands.observe(
    process.execPath,
    [launcher, ...args],
    cwd,
    `node ${path.relative(cwd, launcher)} ${args.join(" ")}`,
    { ...extraEnv, TTSC_GO_BINARY: embeddedGo, TTSC_TTSX_BINARY: ttsx },
  );
}
