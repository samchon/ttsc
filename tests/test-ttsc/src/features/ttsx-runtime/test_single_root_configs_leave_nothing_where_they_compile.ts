import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SingleRootTypeSearch } from "../../../../../packages/ttsc/src/launcher/internal/SingleRootTypeSearch";
import { buildSingleRootProject } from "../../../../../packages/ttsc/src/launcher/internal/buildSingleRootProject";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies the command-line build of a file outside its project's file set:
 * where its config lies while the compiler reads it, what the config says and
 * that nothing of it stays.
 *
 * A config in the wrong place checks the file against other `@types`, and one
 * that stays is found by the next search. Only a real run reached the choice
 * between the four places (samchon/ttsc#2350).
 *
 * 1. Build a checked script and an unchecked package file, with and without a
 *    type error, and read each config while the compiler runs. Forward a root and
 *    an output place, and name a plugin relative to the project.
 * 2. Give the cache dependencies of its own, so the config has to go elsewhere:
 *    into memory for the installed compiler, and into a mirror for another one
 *    and for a request to print.
 * 3. Refuse one, every and no more than one parent of the private directory, and
 *    read what the user is told.
 *
 * @evidence contracts/testing.md#behavioral-verification The production build selects the place, writes the config, calls the compiler and cleans; only the compiler's answers are authored.
 * @evidence contracts/testing.md#independent-expectations Each path, the config's members and the messages are written out.
 * @evidence contracts/testing.md#distinguishing-cases Both lanes with a clean, a failed and an empty build, forwarded paths, a relative plugin, the two places outside the cache and an unwritable one are separate.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project. Every command is answered in process, so none starts.
 */
export function test_single_root_configs_leave_nothing_where_they_compile(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-config-"));
  const compiler = new AuthoredCompiler(root);
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const write = (name: string, text: string): string => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), text);
    return at(name);
  };
  const slashed = (file: string): string => file.replaceAll(path.sep, "/");
  write("package.json", '{"name":"app"}');
  const tsconfig = write(
    "tsconfig.json",
    '{"compilerOptions":{"typeRoots":["${configDir}/types"]},"include":["src"]}',
  );
  const source = write("scripts/tool.ts", "export const tool = 1;\n");
  const cache = at("node_modules/.cache/ttsc");
  fs.mkdirSync(cache, { recursive: true });
  const run = at("run");
  const emitDir = at("run/emit");
  const volumeRoot = path.parse(root).root;
  const script = path
    .join(emitDir, path.relative(volumeRoot, source))
    .replace(/ts$/, "js");

  type Props = Parameters<typeof buildSingleRootProject>[0];
  const build = (change: Partial<Props> = {}) =>
    buildSingleRootProject({
      source,
      tsconfig,
      projectRoot: root,
      key: "1",
      emitDir,
      checked: true,
      role: "entry",
      ...change,
    });
  /** The config a compiler command names, read while the command runs. */
  const configOf = (args: readonly string[]) => {
    const file = AuthoredCompiler.parse(args).get("-p")!;
    const config = JSON.parse(fs.readFileSync(file, "utf8")) as {
      compilerOptions: { typeRoots: string[] };
    };
    config.compilerOptions.typeRoots =
      config.compilerOptions.typeRoots.map(path.normalize);
    return { file, config };
  };
  const expected = (checked: boolean) => ({
    extends: slashed(tsconfig),
    compilerOptions: {
      typeRoots: [at("types")],
      composite: false,
      declaration: false,
      declarationMap: false,
      ...(checked ? {} : { noEmitOnError: false }),
      rootDir: slashed(volumeRoot),
    },
    files: [slashed(source)],
    include: [],
    exclude: [],
  });
  /** What the build's places hold besides its outputs. */
  const left = (): string[] => [
    ...fs.readdirSync(cache).filter((name) => name.startsWith(".ttsx-")),
    ...fs.readdirSync(run).filter((name) => name !== "emit"),
  ];

  // 1. A place below the project keeps its search; a package's file needs none.
  const error = 'export const tool: number = "text";\n';
  for (const [checked, text, silent, failure] of [
    [true, "export const tool = 1;\n", false, undefined],
    [true, error, false, `ttsx: entry check failed for ${source}\n`],
    [false, error, false, undefined],
    [false, error, true, `ttsx: root build produced no output for ${source}\n`],
  ] as const) {
    const role = checked ? "entry" : "root";
    const name = JSON.stringify([checked, text, silent]);
    fs.writeFileSync(source, text);
    fs.rmSync(run, { force: true, recursive: true });
    let observed: ReturnType<typeof configOf> | undefined;
    compiler.interfere = (reply, command) => {
      observed = configOf(command.args);
      if (!silent) return reply;
      fs.rmSync(emitDir, { recursive: true });
      fs.mkdirSync(emitDir);
      return { status: 1, stdout: "error TS5000: nothing was written.\n" };
    };
    if (failure === undefined) {
      const built = compiler.run(() => build({ checked, role }));
      assert.equal(built.rootDir, volumeRoot, name);
      assert.deepEqual({ ...built.emittedSources }, { [script]: [source] });
      assert.match(fs.readFileSync(script, "utf8"), /exports\.tool|tool =/);
    } else
      assert.throws(
        () => compiler.run(() => build({ checked, role })),
        (thrown: Error) =>
          thrown.message.startsWith(failure) &&
          thrown.message.includes(silent ? "TS5000" : "TS2322"),
        name,
      );
    assert.deepEqual(
      observed,
      {
        file: path.join(
          checked ? cache : run,
          `.ttsx-${role}.1.tsconfig.json`,
        ),
        config: expected(checked),
      },
      name,
    );
    assert.deepEqual(left(), [], name);
  }

  // A root the user forwards is read from the project and decides the layout. A
  // place for outputs is not the user's to choose.
  fs.writeFileSync(source, "export const tool = 1;\n");
  compiler.taken();
  const passthrough = ["--rootDir", ".", "--declarationDir", "types"];
  assert.equal(
    compiler.run(() => build({ options: { passthrough } })).rootDir,
    root,
  );
  const places = compiler
    .taken()
    .map(({ args }) => AuthoredCompiler.parse(args))
    .filter((flags) => flags.has("--outDir"))
    .map((flags) => flags.get("--declarationDir"));
  assert.deepEqual([...new Set(places)], ["null"]);

  // A plugin is looked up beside the user's config, not beside this one.
  const plugin = write("plugin.cjs", "never evaluated\n");
  const evaluated = new Set<string | undefined>();
  assert.throws(
    () =>
      compiler.run(
        () => build({ options: { plugins: [{ transform: "./plugin.cjs" }] } }),
        ({ env }) => {
          evaluated.add(env.TTSC_PLUGIN_ENTRY);
          return { status: 1 };
        },
      ),
    /ttsx: entry check failed for /,
  );
  assert.deepEqual([...evaluated], [plugin]);
  assert.deepEqual(left(), []);

  // 2. Dependencies in the cache would join the search from there.
  fs.mkdirSync(path.join(cache, "node_modules"));
  compiler.taken();
  const go = write("tools/go", "an authored Go, never started\n");
  fs.chmodSync(go, 0o755);
  const overlays = new Set<string>();
  assert.throws(() =>
    compiler.run(
      () => build({ options: { env: { TTSC_GO_BINARY: go } } }),
      (command) => {
        const overlay = command.env.TTSC_PRIVATE_CONFIG_OVERLAY;
        if (overlay !== undefined) overlays.add(overlay);
        throw new Error("no host is built here");
      },
    ),
  );
  assert.deepEqual(
    compiler.taken().filter(({ args }) => args.includes("--outDir")),
    [],
    "the installed compiler reads the config through its host",
  );
  assert.equal(overlays.size, 1, "the host's build knows the config's place");
  const [placed, original] = JSON.parse([...overlays][0]!) as [string, string];
  assert.equal(original, tsconfig);
  assert.equal(path.basename(placed), ".ttsx-entry.1.tsconfig.json");
  assert.equal(path.dirname(path.dirname(placed)), run);
  assert.deepEqual(left(), []);

  // A request to print runs the compiler itself, which has no such host.
  fs.writeFileSync(source, error);
  assert.throws(
    () => compiler.run(() => build({ options: { passthrough: ["--init"] } })),
    /ttsx: entry check failed for /,
  );
  const read = compiler
    .taken()
    .map(({ args }) => AuthoredCompiler.parse(args).get("-p"))
    .filter((file) => file !== undefined)
    .map((file) => path.basename(path.dirname(file)));
  assert.deepEqual([...new Set(read)], ["p"], "the config lies in a mirror");
  fs.writeFileSync(source, "export const tool = 1;\n");

  const custom = write("custom/tsc", "another compiler\n");
  const mirrored: { config: unknown; dependencies: string }[] = [];
  assert.throws(
    () =>
      compiler.run(
        () => build({ options: { binary: custom } }),
        ({ args }) => {
          if (args[0] === "--version") return { stdout: "Version 7.1.0\n" };
          if (args.includes("--outDir")) {
            const { file, config } = configOf(args);
            mirrored.push({
              config,
              dependencies: fs.realpathSync.native(
                path.join(path.dirname(file), "node_modules"),
              ),
            });
          }
          return { status: 1, stdout: "error TS5000: refused.\n" };
        },
      ),
    /ttsx: entry check failed for .*\n.*TS5000/,
  );
  assert.notEqual(mirrored.length, 0);
  for (const command of mirrored)
    assert.deepEqual(command, {
      config: expected(true),
      dependencies: at("node_modules"),
    });
  assert.deepEqual(left(), []);
  assert.equal(fs.existsSync(at("node_modules/typescript")), true);

  // 3. A parent that refuses for permission passes on to the next one, and the
  // first refusal is told. Any other failure ends the search.
  const failure = (code: string) => Object.assign(new Error(code), { code });
  const place = (answer: (turn: number) => string) => {
    const asked: string[] = [];
    try {
      return {
        asked,
        found: SingleRootTypeSearch.allocate(
          run,
          root,
          root,
          undefined,
          (_, directory) => {
            asked.push(directory);
            return answer(asked.length);
          },
        ),
      };
    } catch (thrown) {
      return { asked, thrown };
    }
  };
  const denied = [failure("EACCES"), failure("EPERM")];
  const passed = place((turn) => {
    if (turn === 1) throw denied[0]!;
    return "elsewhere";
  });
  assert.equal(passed.found, "elsewhere");
  assert.equal(passed.asked.length, 2);
  assert.equal(passed.asked[0], run);
  const full = failure("ENOSPC");
  const ended = place(() => {
    throw full;
  });
  assert.equal(ended.thrown, full);
  assert.equal(ended.asked.length, 1);
  const refused = place((turn) => {
    throw denied[Math.min(turn, 2) - 1]!;
  });
  assert.equal(refused.thrown, denied[0]);
  assert.ok(refused.asked.length > 1);

  // A file mode does not refuse Windows or the superuser.
  if (process.platform === "win32" || process.getuid!() === 0) return;
  fs.mkdirSync(at("closed"), { mode: 0o500 });
  assert.throws(
    () => build({ checked: false, emitDir: at("closed/emit") }),
    (thrown: Error) =>
      thrown.message.startsWith(
        `ttsx: cannot compile ${source} with the options of ${tsconfig}: ${at("closed")} is not writable (EACCES).\n`,
      ),
  );
}
