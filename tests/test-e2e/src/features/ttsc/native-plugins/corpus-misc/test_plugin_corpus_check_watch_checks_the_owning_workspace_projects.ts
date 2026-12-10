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
 *    lint config, a debugger statement and, in one, a strict-mode error; every
 *    project answers from one resident process.
 * 2. Fix one package through its own config and source, then the other: the
 *    consumer's own result stands without asking its host again.
 * 3. Remove the packages from the workspace manifest, then restore them.
 *
 * @evidence contracts/testing.md#behavioral-verification The real watch prints each package's own findings under its config header, answers the consumer and both packages from one resident process id, rechecks after edits outside the consumer's Program without asking the consumer's own host again, lints the siblings with the consumer's rules once the manifest no longer lists them, and delegates again after the manifest returns.
 * @evidence contracts/testing.md#independent-expectations Authored debugger statements, an untyped parameter visible only under the package's strict config and the consumer's no-var rule fix each cycle's expected findings independently of the launcher.
 * @evidence contracts/testing.md#distinguishing-cases Package-local config and source edits, a second package's config edit, and manifest removal and restoration each change a different input owner; a quiet interval after the first cycle shows the delegated watches do not loop.
 * @evidence contracts/testing.md#execution-ownership The candidate boundary runner invokes this named export against the checkout CLI and the workspace-linked native lint package.
 * @evidence contracts/e2e.md#necessary-boundary Delegation crosses the resident check host's ownership report, the launcher's delegated one-shot checks, the shared resident process and per-project watch topologies over real filesystem events; units supply each of those separately.
 * @evidence contracts/e2e.md#shared-execution One watcher serves every phase, and the source-plugin cache is shared with the other lint corpus cases.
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
      `debugger;\nexport var ${exported} = 1;\n`,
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
