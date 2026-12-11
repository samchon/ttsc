import { SHARED_PLUGIN_CACHE_DIR } from "../../../../internal/ttsc/internal/plugin-cache";
import {
  assert,
  fs,
  goPath,
  path,
  setupLintProject,
} from "../../../../internal/ttsc/internal/plugin-corpus";
import { WatchSession } from "../../../../internal/ttsc/internal/watch";

/**
 * Verifies check watch delegates linked workspace projects as a one-shot check
 * does, serves them from one resident process, and follows edits only those
 * projects and the workspace manifest see.
 *
 * 1. Watch a consumer importing two pnpm workspace packages, each with its own
 *    lint config, a debugger statement and, in one, two type errors. Report the
 *    error shared with the consumer once from the same resident process.
 * 2. Fix the shared error, then fix one package through its own config and source.
 *    The package-only edit reuses the consumer's check.
 * 3. Remove the packages from the workspace manifest, then restore them.
 *
 * @evidence contracts/testing.md#behavioral-verification The real watch prints the shared error once and each package's own findings under its config header. One resident process answers both packages and the consumer. Package-only edits reuse the consumer's result, and manifest edits change which rules reach the siblings.
 * @evidence contracts/testing.md#independent-expectations An imported bad assignment, an untyped parameter in a package-only file, debugger statements and var declarations each determine their expected findings independently of the launcher.
 * @evidence contracts/testing.md#distinguishing-cases The imported error belongs to two Programs, and the strict-only error belongs to one. Edits to an imported file, package-only files and configs, and the manifest exercise their respective input owners.
 * @evidence contracts/testing.md#execution-ownership The candidate boundary runner invokes this named export against the checkout CLI and the workspace-linked native lint package.
 * @evidence contracts/e2e.md#necessary-boundary Delegation crosses the resident check host's ownership report, the launcher's delegated one-shot checks, the shared resident process and per-project watch topologies over real filesystem events; units supply each of those separately.
 * @evidence contracts/e2e.md#shared-execution One watcher serves every phase, including the repair of the shared error. The source-plugin cache is shared with the other lint corpus cases.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The tracked lint fixture owns the packages, junctions and edits; each phase waits for a new build and the launcher's idle receipt before reading that cycle's output.
 * @evidence contracts/e2e.md#preserved-coverage The one-shot owning-workspace case keeps injected, declaration-only and emit coverage; this case adds the watch lane of the same delegation.
 */
export async function test_plugin_corpus_check_watch_checks_the_owning_workspace_projects(): Promise<void> {
  const root = setupLintProject("lint-violations");
  const write = (file: string, contents: string): void => {
    const destination = path.join(root, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, contents);
  };
  write("pnpm-workspace.yaml", 'packages: ["packages/*"]\n');
  write(
    "package.json",
    JSON.stringify({ name: "fixture-consumer", private: true }),
  );
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        strict: false,
        plugins: [{ transform: "@ttsc/lint" }],
      },
      include: ["src"],
    }),
  );
  write("lint.config.json", JSON.stringify({ rules: { "no-var": "error" } }));
  write(
    "src/main.ts",
    'export { value } from "fixture-source";\nexport { linked } from "fixture-link";\n',
  );
  for (const [name, exported] of [
    ["fixture-source", "value"],
    ["fixture-link", "linked"],
  ] as const) {
    const directory = `packages/${name}`;
    write(
      `${directory}/package.json`,
      JSON.stringify({ name, types: "./src/index.ts" }),
    );
    write(
      `${directory}/tsconfig.json`,
      JSON.stringify({
        compilerOptions: {
          module: "NodeNext",
          strict: true,
          plugins: [{ transform: "@ttsc/lint" }],
        },
        include: ["src"],
      }),
    );
    write(`${directory}/lint.config.ts`, lintConfig("error"));
    write(
      `${directory}/src/index.ts`,
      name === "fixture-source"
        ? 'debugger;\nexport var value: number = "wrong";\n'
        : `debugger;\nexport var ${exported} = 1;\n`,
    );
    fs.symlinkSync(
      path.join(root, directory),
      path.join(root, "node_modules", name),
      "junction",
    );
  }
  write(
    "packages/fixture-source/src/own.ts",
    "export function checked(input) { return input; }\n",
  );

  const session = new WatchSession(root, {
    args: ["--noEmit"],
    env: {
      PATH: goPath(),
      TTSC_CACHE_DIR: SHARED_PLUGIN_CACHE_DIR,
      TTSC_WATCH_DEBUG_INPUTS: "1",
    },
  });
  let builds = 0;
  // The last cycle's whole transcript, debug lines included.
  let raw = "";
  const cycle = async (edit?: () => void): Promise<string> => {
    const mark = session.transcript().length;
    edit?.();
    await session.waitForBuilds(builds + 1);
    await session.waitForIdle();
    const transcript = session.transcript();
    builds = transcript.match(
      /\[ttsc\] watch build (?:complete|failed)/g,
    )!.length;
    raw = transcript.slice(mark);
    return transcript
      .slice(transcript.lastIndexOf("[ttsc] rebuilding at"))
      .split(/\r?\n/)
      .filter((line) => !line.includes("[ttsc:debug] "))
      .join("\n");
  };
  const replies = (
    text: string,
  ): { pid: number; plugin: string; tsconfig: string }[] =>
    [...text.matchAll(/\[ttsc:debug\] resident reply (\{.*\})/g)].map((match) =>
      JSON.parse(match[1]!),
    );
  const delegated = (reply: { tsconfig: string }): boolean =>
    /fixture-(?:source|link)[/\\]tsconfig\.json$/.test(reply.tsconfig);
  try {
    const first = await cycle();
    assert.match(first, /\[ttsc\] watch build failed/, first);
    assert.equal(first.match(/\[no-debugger\]/g)?.length, 2, first);
    assert.equal(first.match(/TS2322/g)?.length, 1, first);
    assert.equal(first.match(/TS7006/g)?.length, 1, first);
    assert.match(first, /fixture-source[/\\]tsconfig\.json/, first);
    assert.match(first, /fixture-link[/\\]tsconfig\.json/, first);
    assert.doesNotMatch(first, /\[no-var\]/, first);
    // One resident process serves the consumer and both delegated projects,
    // each under its own project state (samchon/ttsc#2087).
    const answers = replies(raw);
    assert.equal(answers.filter(delegated).length, 2, raw);
    assert.equal(new Set(answers.map((reply) => reply.pid)).size, 1, raw);
    // Registering and verifying the delegated watches starts no cycle.
    await session.waitForQuiet();

    const corrected = await cycle(() =>
      write(
        "packages/fixture-source/src/index.ts",
        "debugger;\nexport var value = 1;\n",
      ),
    );
    assert.doesNotMatch(corrected, /TS2322/, corrected);
    assert.match(corrected, /TS7006/, corrected);

    const source = await cycle(() => {
      write("packages/fixture-source/lint.config.ts", lintConfig("off"));
      write(
        "packages/fixture-source/src/own.ts",
        "export function checked(input: number) { return input; }\n",
      );
    });
    assert.match(source, /\[ttsc\] watch build failed/, source);
    assert.equal(source.match(/\[no-debugger\]/g)?.length, 1, source);
    // A delegated project with no findings prints no header.
    assert.match(source, /fixture-link[/\\]tsconfig\.json/, source);
    assert.doesNotMatch(source, /fixture-source[/\\]tsconfig\.json/, source);
    assert.doesNotMatch(source, /TS7006|\[no-var\]/, source);
    // Nothing the consumer reads changed, so its own result stands and its
    // host is not asked again.
    assert.match(raw, /\[ttsc:debug\] cycle \{"delegated":true\}/, raw);
    assert.ok(replies(raw).every(delegated), raw);

    const linked = await cycle(() =>
      write("packages/fixture-link/lint.config.ts", lintConfig("off")),
    );
    assert.match(linked, /\[ttsc\] watch build complete/, linked);
    assert.doesNotMatch(linked, /\[no-debugger\]|\[no-var\]/, linked);

    const detached = await cycle(() =>
      write("pnpm-workspace.yaml", "packages: []\n"),
    );
    assert.match(detached, /\[ttsc\] watch build failed/, detached);
    assert.equal(detached.match(/\[no-var\]/g)?.length, 2, detached);
    assert.doesNotMatch(detached, /tsconfig\.json/, detached);

    const restored = await cycle(() =>
      write("pnpm-workspace.yaml", 'packages: ["packages/*"]\n'),
    );
    assert.match(restored, /\[ttsc\] watch build complete/, restored);
    assert.doesNotMatch(restored, /\[no-var\]|\[no-debugger\]/, restored);
  } finally {
    await session.close();
  }
}

function lintConfig(severity: "error" | "off"): string {
  return `export default { rules: { "no-debugger": "${severity}" } };\n`;
}
