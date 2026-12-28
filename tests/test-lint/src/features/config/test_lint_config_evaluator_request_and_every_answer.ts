import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { evaluateConfigWithTtsx } from "../../../../../packages/lint/src/createTtscPlugin";
import { LintConfigCase } from "../internal/LintConfigCase";

type Host = NonNullable<Parameters<typeof evaluateConfigWithTtsx>[3]>;
type Answer = ReturnType<Host["run"]>;
type Request = {
  command: string;
  args: readonly string[];
  options: Parameters<Host["run"]>[2];
};

/**
 * Verifies the contract between the descriptor factory and the ttsx process
 * that evaluates a lint config.
 *
 * The evaluation runs beside the user's project, whose `node_modules` its
 * private directory links. A request that names a path below that link writes
 * into the installation, and an answer that is taken for more than it says
 * drops contributors without a word.
 *
 * 1. Capture the requests for a config of every package scope. Require the
 *    interpreter, the arguments, the environment and the two files they name.
 *    Require every path the evaluation may write to in the private directory,
 *    which links the config's own installation and is gone afterward, and an
 *    unchanged project.
 * 2. Install the compiler and the launcher beside the config, the project and the
 *    descriptor, and nowhere. Require the first anchor that has each.
 * 3. Answer the interpreter probe in every way, on each platform, and require the
 *    first capable candidate or the refusal.
 * 4. Give every class of answer to the evaluation and require the payload or the
 *    exact failure.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the production evaluation up to each process start and through everything after it.
 * @evidence contracts/testing.md#independent-expectations The documented ttsx command line, Node's package-scope rule, literal result files and authored messages define the contract.
 * @evidence contracts/testing.md#distinguishing-cases A script launcher contrasts with a native one, a capable interpreter with six that are not, and a case-insensitive variable with a case-sensitive one. A status with a reason, one without, a signal, a failed start and three unusable files are separate.
 * @evidence contracts/testing.md#execution-ownership The process is a supplied function, so the case starts none. The loader the request names is run by test_lint_config_loaders_answer_through_their_private_file.
 */
export function test_lint_config_evaluator_request_and_every_answer(): void {
  const root = LintConfigCase.tree({
    "record/identities/keep.txt": "",
    "project/package.json": "{}\n",
    "project/tsconfig.json": "{}\n",
    "project/lint.config.ts": "export default {};\n",
    "project/lint.config.json": "{}\n",
    "project/lint.config.mts": "export default {};\n",
    "project/module/package.json": '\uFEFF{"type":"module"}\n',
    "project/module/lint.config.ts": "export default {};\n",
    "project/module/untyped/package.json": "{}\n",
    "project/module/untyped/lint.config.ts": "export default {};\n",
    "project/module/broken/package.json": "{",
    "project/module/broken/lint.config.js": "export default {};\n",
    "project/node_modules/ttsc/package.json": '{"name":"ttsc"}\n',
    "project/node_modules/ttsc/lib/launcher/ttsx.js": "",
  });
  const project = path.join(root, "project");
  const record = path.join(root, "record");
  const launcher = path.join(project, "node_modules/ttsc/lib/launcher/ttsx.js");
  const node = path.join(root, "node");
  const capable = JSON.stringify({
    bun: false,
    registerHooks: true,
    executable: node,
  });
  const ended: Answer = { pid: 7, signal: null, status: 0, stdout: "" };
  const evaluate = (
    name: string,
    props: {
      answer?: (output: string) => Answer;
      env?: NodeJS.ProcessEnv;
      platform?: NodeJS.Platform;
      probe?: (candidate: string) => Answer;
      /** The directories that anchor both tools, instead of the project. */
      sites?: { config: string; descriptor: string; project: string };
    } = {},
  ) => {
    const config = path.join(props.sites?.config ?? project, name);
    const probes: Request[] = [];
    const requests: (Request & {
      files: Record<string, string>;
      /** Where the `node_modules` of the private directory leads. */
      modules?: string;
    })[] = [];
    let failure: Error | undefined;
    let payload: LintConfigCase.Result | undefined;
    try {
      payload = evaluateConfigWithTtsx(
        {
          ...LintConfigCase.context(config, props.sites?.project ?? project),
          ...(props.sites === undefined
            ? {}
            : { dirname: path.join(props.sites.descriptor, "src") }),
        },
        config,
        ["outer.json", config],
        {
          env: {
            NODE_PATH: "inherited-modules",
            TTSC_PLUGIN_RECORD_ROOT: record,
            TTSC_TSGO_BINARY: "pinned-tsgo",
            ...props.env,
          },
          execPath: "/host/runtime",
          platform: props.platform ?? "linux",
          run: (command, args, options) => {
            const request = { command, args, options };
            if (args[0] === "-e") {
              probes.push(request);
              return (props.probe ?? (() => ({ ...ended, stdout: capable })))(
                command,
              );
            }
            const directory = String(options.cwd);
            requests.push({
              ...request,
              files: Object.fromEntries(
                ["loader.mts", "tsconfig.json"].map((file) => [
                  file,
                  fs.readFileSync(path.join(directory, file), "utf8"),
                ]),
              ),
              modules: linkedTo(path.join(directory, "node_modules")),
            });
            const output = path.join(directory, "result.json");
            if (props.answer !== undefined) return props.answer(output);
            fs.writeFileSync(output, '{"entries":[]}');
            return ended;
          },
        },
      );
    } catch (error) {
      failure = error as Error;
    }
    assert.deepEqual(
      fs.readdirSync(path.join(record, "identities")),
      ["keep.txt"],
      `${name} left its private directory`,
    );
    return { config, failure, payload, probes, requests };
  };

  // The request, and what it may write to.
  const before = snapshot(project);
  for (const [name, module] of [
    ["lint.config.ts", "CommonJS"],
    ["lint.config.mts", "ESNext"],
    ["lint.config.json", "ESNext"],
    ["module/lint.config.ts", "ESNext"],
    ["module/untyped/lint.config.ts", "CommonJS"],
    ["module/broken/lint.config.js", "CommonJS"],
  ] as const) {
    const { config, failure, payload, probes, requests } = evaluate(name);
    assert.equal(failure, undefined, name);
    assert.deepEqual(payload, { entries: [] });
    assert.equal(probes.length, 1);
    assert.equal(requests.length, 1);
    const { args, command, files, modules, options } = requests[0]!;
    assert.equal(modules, path.join(project, "node_modules"), name);
    const directory = String(options.cwd);
    assert.equal(path.dirname(directory), path.join(record, "identities"));
    assert.equal(command, node);
    // The name lies in the values, so a failure shows both of them.
    assert.deepEqual(
      [name, ...args],
      [
        name,
        launcher,
        "--binary",
        "pinned-tsgo",
        "--project",
        path.join(directory, "tsconfig.json"),
        "--cwd",
        directory,
        "--cache-dir",
        path.join(directory, "cache"),
        "--no-plugins",
        "--no-cache",
        path.join(directory, "loader.mts"),
      ],
    );
    assert.deepEqual(options, {
      cwd: directory,
      env: {
        NODE_PATH: [
          path.join(project, "node_modules"),
          "inherited-modules",
        ].join(path.delimiter),
        TTSC_PLUGIN_DESCRIPTOR_INPUTS_ACTIVE: "0",
        TTSC_PLUGIN_RECORD_ROOT: record,
        TTSC_TSGO_BINARY: "pinned-tsgo",
      },
      // Both outputs of the child are for a reader. The factory's stdout
      // carries compiler JSON or LSP frames.
      stdio: ["ignore", 2, 2],
      windowsHide: true,
    });
    for (const input of [
      pathToFileURL(config).href,
      path.join(directory, "result.json"),
      project,
      ["outer.json", config],
    ])
      assert.ok(
        files["loader.mts"]!.includes(JSON.stringify(input)),
        `${name}: the loader lacks ${JSON.stringify(input)}`,
      );
    assert.doesNotMatch(files["loader.mts"]!, /%CONFIG_/);
    const tsconfig = JSON.parse(files["tsconfig.json"]!);
    const slashed = (file: string) => file.replaceAll("\\", "/");
    // TestLoaderModuleOptionFollowsTheConfigPackageType holds the native host to
    // the same project.
    assert.deepEqual(
      tsconfig,
      {
        compilerOptions: {
          allowImportingTsExtensions: true,
          allowJs: true,
          checkJs: false,
          module,
          moduleResolution: "bundler",
          jsx: "preserve",
          noImplicitAny: false,
          outDir: slashed(path.join(directory, "out")),
          rewriteRelativeImportExtensions: true,
          rootDir: slashed(path.parse(directory).root),
          skipLibCheck: true,
          strict: false,
          target: "ES2022",
          types: ["*"],
        },
        files: [
          path.join(directory, "loader.mts"),
          ...(name.endsWith(".json") ? [] : [config]),
        ].map(slashed),
      },
      name,
    );
  }
  assert.deepEqual(snapshot(project), before, "the project changed");

  // The compiler and the launcher, from the nearest anchor that has them. Both
  // come from the project when a config outside it has none (samchon/ttsc#3683).
  const platform = `@typescript/typescript-${process.platform}-${process.arch}`;
  const executable = process.platform === "win32" ? "tsc.exe" : "tsc";
  for (const [name, installed, compiler, ttsx] of [
    ["everywhere", ["config", "project", "descriptor"], "config", "config"],
    ["project-only", ["project"], "project", "project"],
    [
      "project-before-descriptor",
      ["project", "descriptor"],
      "project",
      "project",
    ],
    ["descriptor-only", ["descriptor"], "descriptor", "descriptor"],
    ["nowhere", [], undefined, undefined],
  ] as const) {
    const sites = {
      config: path.join(root, name, "config"),
      descriptor: path.join(root, name, "descriptor"),
      project: path.join(root, name, "project"),
    };
    for (const [file, text] of Object.entries({
      "config/lint.config.ts": "export default {};\n",
      "project/package.json": "{}\n",
      ...Object.fromEntries(
        ["config_loader.mts", "config_evaluation.cjs"].map((loader) => [
          `descriptor/linthost/${loader}`,
          fs.readFileSync(path.join(LintConfigCase.LOADERS, loader), "utf8"),
        ]),
      ),
      ...Object.assign(
        {},
        ...installed.map((site) => ({
          [`${site}/node_modules/ttsc/package.json`]: '{"name":"ttsc"}\n',
          [`${site}/node_modules/ttsc/lib/launcher/ttsx.js`]: "",
          [`${site}/node_modules/typescript/package.json`]:
            '{"name":"typescript","version":"7.0.0"}\n',
          [`${site}/node_modules/${platform}/package.json`]: "{}\n",
          [`${site}/node_modules/${platform}/lib/${executable}`]: "",
        })),
      ),
    } as Record<string, string>)) {
      const location = path.join(root, name, file);
      fs.mkdirSync(path.dirname(location), { recursive: true });
      fs.writeFileSync(location, text);
    }
    const { failure, probes, requests } = evaluate("lint.config.ts", {
      env: { TTSC_TSGO_BINARY: " " },
      sites,
    });
    assert.equal(failure, undefined, name);
    const { args, command, modules } = requests[0]!;
    assert.equal(
      modules,
      name === "everywhere"
        ? path.join(sites.config, "node_modules")
        : undefined,
      `${name}: another anchor's installation is linked`,
    );
    assert.deepEqual(
      args.slice(0, args.indexOf("--project")),
      [
        ...(ttsx === undefined
          ? []
          : [path.join(sites[ttsx], "node_modules/ttsc/lib/launcher/ttsx.js")]),
        ...(compiler === undefined
          ? []
          : [
              "--binary",
              path.join(
                sites[compiler],
                "node_modules",
                platform,
                "lib",
                executable,
              ),
            ]),
      ],
      name,
    );
    assert.equal(command, ttsx === undefined ? "ttsx" : node, name);
    assert.equal(probes.length, ttsx === undefined ? 0 : 1, name);
  }

  // The interpreter. A native launcher needs none.
  const native = evaluate("lint.config.ts", {
    env: { TTSC_TTSX_BINARY: "native-ttsx" },
  });
  assert.equal(native.probes.length, 0);
  assert.equal(native.requests[0]!.command, "native-ttsx");
  assert.equal(native.requests[0]!.args[0], "--binary");
  const incapable: Record<string, Answer> = {
    absent: { ...ended, error: new Error("ENOENT"), pid: 0, status: null },
    bun: {
      ...ended,
      stdout: JSON.stringify({
        bun: true,
        registerHooks: true,
        executable: node,
      }),
    },
    failed: { ...ended, status: 1, stdout: capable },
    garbled: { ...ended, stdout: "v22.0.0" },
    killed: { ...ended, signal: "SIGKILL", status: null, stdout: capable },
    old: {
      ...ended,
      stdout: JSON.stringify({
        bun: false,
        registerHooks: false,
        executable: node,
      }),
    },
    relative: {
      ...ended,
      stdout: JSON.stringify({
        bun: false,
        registerHooks: true,
        executable: "node",
      }),
    },
  };
  for (const [name, answer] of Object.entries(incapable)) {
    const next = evaluate("lint.config.ts", {
      env: { TTSC_NODE_BINARY: "pinned-node" },
      probe: (candidate) =>
        candidate === "node" ? { ...ended, stdout: capable } : answer,
    });
    assert.deepEqual(
      next.probes.map((probe) => probe.command),
      ["pinned-node", "/host/runtime", "node"],
      name,
    );
    assert.equal(next.requests[0]?.command, node, name);
    const none = evaluate("lint.config.ts", { probe: () => answer });
    assert.match(
      none.failure?.message ?? "",
      /requires Node\.js with module\.registerHooks/,
      name,
    );
    assert.equal(none.requests.length, 0, name);
  }
  for (const [platform, first] of [
    ["win32", "pinned-node"],
    ["linux", "/host/runtime"],
    ["darwin", "/host/runtime"],
  ] as const)
    assert.equal(
      evaluate("lint.config.ts", {
        env: { Ttsc_Node_Binary: "pinned-node" },
        platform,
      }).probes[0]!.command,
      first,
      platform,
    );

  // The answers.
  const config = path.join(project, "lint.config.ts");
  const payload = { dependencies: [], entries: [], value: { rules: {} } };
  for (const [name, text, answer, failure] of [
    ["a complete result", JSON.stringify(payload), ended, undefined],
    [
      "a status with its reason",
      '{"__ttscLoaderError":"extends cycle detected"}',
      { ...ended, status: 1 },
      `@ttsc/lint: lint config ${config} evaluation failed with exit code 1\nextends cycle detected`,
    ],
    [
      "a status without a file",
      undefined,
      { ...ended, status: 7 },
      `@ttsc/lint: lint config ${config} evaluation failed with exit code 7`,
    ],
    [
      "a status beside a complete result",
      JSON.stringify(payload),
      { ...ended, status: 7 },
      `@ttsc/lint: lint config ${config} evaluation failed with exit code 7`,
    ],
    [
      "a signal",
      JSON.stringify(payload),
      { ...ended, signal: "SIGTERM", status: null },
      `@ttsc/lint: ttsx evaluation of ${config} was killed by signal SIGTERM.`,
    ],
    [
      "a failed start",
      undefined,
      { ...ended, error: new Error("spawn ENOENT"), pid: 0, status: null },
      `@ttsc/lint: failed to spawn ttsx for ${config}: spawn ENOENT`,
    ],
    [
      "no file",
      undefined,
      ended,
      `@ttsc/lint: lint config ${config} evaluator returned invalid JSON: ENOENT`,
    ],
    [
      "an empty file",
      "",
      ended,
      `@ttsc/lint: lint config ${config} evaluator returned invalid JSON: `,
    ],
    [
      "a truncated file",
      JSON.stringify(payload).slice(0, -1),
      ended,
      `@ttsc/lint: lint config ${config} evaluator returned invalid JSON: `,
    ],
  ] as [string, string | undefined, Answer, string | undefined][]) {
    const answered = evaluate("lint.config.ts", {
      answer: (output) => {
        if (text !== undefined) fs.writeFileSync(output, text);
        return answer;
      },
    });
    if (failure === undefined) {
      assert.equal(answered.failure, undefined, name);
      assert.deepEqual(answered.payload, payload, name);
    } else if (failure.includes("invalid JSON"))
      assert.ok(answered.failure?.message.startsWith(failure), name);
    else assert.equal(answered.failure?.message, failure, name);
  }
}

/** The target of a link, or nothing when no entry has the name. */
function linkedTo(location: string): string | undefined {
  if (fs.lstatSync(location, { throwIfNoEntry: false }) === undefined)
    return undefined;
  assert.ok(fs.lstatSync(location).isSymbolicLink(), location);
  return fs.realpathSync.native(location);
}

/** Every entry of a tree with its kind and the time it last changed. */
function snapshot(root: string): string[] {
  return [
    root,
    ...fs
      .readdirSync(root, { encoding: "utf8", recursive: true })
      .sort()
      .map((name) => path.join(root, name)),
  ].map((file) => {
    const stat = fs.lstatSync(file, { bigint: true });
    return [file, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(" ");
  });
}
