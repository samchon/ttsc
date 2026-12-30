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
 * Verifies check watch lints imported pnpm workspace packages on the consumer's
 * single Program using each sibling's own `@ttsc/lint` config (never the
 * sibling's compilerOptions), and follows edits to sibling configs and the
 * workspace manifest.
 *
 * 1. Watch a consumer (`strict: false`, `no-var: error`) importing two pnpm
 *    workspace packages (`strict: true`, `no-debugger: error`), each with a
 *    debugger statement, a `var` declaration, and an unimported `own.ts` with
 *    an implicit-any parameter (`TS7006` only under `strict: true`). Verify one
 *    resident reply on one Program reports each sibling's `[no-debugger]` and
 *    the imported `TS2322` once without `[no-var]` or `TS7006`.
 * 2. Fix the imported `TS2322`, then disable each sibling's `no-debugger` via its
 *    own `lint.config.ts`, reusing the single resident Program throughout.
 * 3. Give the consumer a type error, break a sibling's config, then change the
 *    type error. Require both reports from the resident host after each of the
 *    last two, one reply for each step and no recovery check. Remove the
 *    source, then repair the config.
 * 4. Remove the packages from the workspace manifest (falling back to the
 *    consumer's `no-var`), then restore them.
 *
 * @evidence contracts/testing.md#behavioral-verification The real watch evaluates both siblings' lint rules on the consumer's single resident Program, applies external invalidation on sibling config edits, and switches ownership when the workspace manifest changes.
 * @evidence contracts/testing.md#independent-expectations An imported bad assignment, an unimported strict-only file, debugger statements and var declarations each determine their expected findings independently of the launcher.
 * @evidence contracts/testing.md#distinguishing-cases The consumer's tsconfig governs compiler options (excluding unimported sibling files and sibling strictness), while each sibling's lint config governs its own imported sources and manifest removal returns them to the consumer's lint scope. A config that does not parse contrasts with the earlier severity edits: both fail, and neither starts a recovery compiler.
 * @evidence contracts/testing.md#execution-ownership The candidate boundary runner invokes this named export against the checkout CLI and the workspace-linked native lint package.
 * @evidence contracts/e2e.md#necessary-boundary Single-Program workspace linting crosses the resident check host's in-process sibling evaluation, `workspaceInputs` observation publication, and watch-topology external invalidation over real filesystem events; units supply each of those separately.
 * @evidence contracts/e2e.md#shared-execution One watcher and one resident lint Program serve every phase, including imported-source repair, sibling config edits, and manifest detach/restore. The source-plugin cache is shared with the other lint corpus cases.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The tracked lint fixture owns the packages, junctions and edits; each phase waits for a new build and the launcher's idle receipt before reading that cycle's output.
 * @evidence contracts/e2e.md#preserved-coverage The one-shot owning-workspace case keeps injected, declaration-only and emit coverage; this case verifies the watch lane of single-Program workspace linting.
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
  ): {
    pid: number;
    plugin: string;
    programLoads: number;
    reused: boolean;
    tsconfig: string;
  }[] =>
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
    assert.doesNotMatch(first, /TS7006/, first);
    assert.doesNotMatch(first, /\[no-var\]/, first);
    // Single Program: one resident reply for the consumer, zero delegated
    // sibling checks (#2109).
    const answers = replies(raw);
    assert.equal(answers.length, 1, raw);
    assert.equal(answers.filter(delegated).length, 0, raw);
    const residentPid = answers[0]!.pid;
    await session.waitForQuiet();

    const corrected = await cycle(() =>
      write(
        "packages/fixture-source/src/index.ts",
        "debugger;\nexport var value = 1;\n",
      ),
    );
    assert.match(corrected, /\[ttsc\] watch build failed/, corrected);
    assert.equal(corrected.match(/\[no-debugger\]/g)?.length, 2, corrected);
    assert.doesNotMatch(corrected, /TS2322|TS7006|\[no-var\]/, corrected);
    const correctedReplies = replies(raw);
    assert.equal(correctedReplies.length, 1, raw);
    assert.equal(correctedReplies[0]!.pid, residentPid, raw);
    assert.equal(correctedReplies[0]!.reused, true, raw);

    const source = await cycle(() => {
      write("packages/fixture-source/lint.config.ts", lintConfig("off"));
    });
    assert.match(source, /\[ttsc\] watch build failed/, source);
    assert.equal(source.match(/\[no-debugger\]/g)?.length, 1, source);
    assert.match(source, /fixture-link[/\\]src[/\\]index\.ts/, source);
    assert.doesNotMatch(source, /TS7006|\[no-var\]/, source);
    const sourceReplies = replies(raw);
    assert.equal(sourceReplies.length, 1, raw);
    assert.equal(sourceReplies[0]!.pid, residentPid, raw);
    assert.equal(sourceReplies[0]!.reused, true, raw);

    const linked = await cycle(() =>
      write("packages/fixture-link/lint.config.ts", lintConfig("off")),
    );
    assert.match(linked, /\[ttsc\] watch build complete/, linked);
    assert.doesNotMatch(linked, /\[no-debugger\]|\[no-var\]/, linked);
    const linkedReplies = replies(raw);
    assert.equal(linkedReplies.length, 1, raw);
    assert.equal(linkedReplies[0]!.pid, residentPid, raw);
    assert.equal(linkedReplies[0]!.reused, true, raw);

    // The host reports its finished type check beside the config error, so no
    // second compiler checks the Program again (#2136). Each step changes one
    // file: a test that pauses between two changes would get a build for each.
    const failsOnce = (output: string): void => {
      assert.match(output, /\[ttsc\] watch build failed/, output);
      assert.equal(output.match(/TS2322/g)?.length, 1, output);
      assert.doesNotMatch(raw, /\[ttsc:debug\] recovery check/, raw);
      const answered = replies(raw);
      assert.equal(answered.length, 1, raw);
      assert.equal(answered[0]!.pid, residentPid, raw);
    };
    failsOnce(
      await cycle(() =>
        write("src/broken.ts", 'export const broken: number = "wrong";\n'),
      ),
    );
    const broken = await cycle(() =>
      write("packages/fixture-link/lint.config.ts", "export default {\n"),
    );
    failsOnce(broken);
    assert.match(broken, /fixture-link[/\\]lint\.config\.ts/, broken);
    // The changed source is checked while the config is still broken.
    const edited = await cycle(() =>
      write("src/broken.ts", "export const broken: string = 1;\n"),
    );
    failsOnce(edited);
    assert.match(edited, /'number' is not assignable to type 'string'/, edited);
    assert.match(edited, /fixture-link[/\\]lint\.config\.ts/, edited);

    const removed = await cycle(() =>
      fs.rmSync(path.join(root, "src", "broken.ts")),
    );
    assert.match(removed, /\[ttsc\] watch build failed/, removed);
    assert.doesNotMatch(removed, /TS2322/, removed);
    assert.match(removed, /fixture-link[/\\]lint\.config\.ts/, removed);
    const repaired = await cycle(() =>
      write("packages/fixture-link/lint.config.ts", lintConfig("off")),
    );
    assert.match(repaired, /\[ttsc\] watch build complete/, repaired);
    assert.doesNotMatch(repaired, /TS2322|\[no-debugger\]/, repaired);

    const detached = await cycle(() =>
      write("pnpm-workspace.yaml", "packages: []\n"),
    );
    assert.match(detached, /\[ttsc\] watch build failed/, detached);
    assert.equal(detached.match(/\[no-var\]/g)?.length, 2, detached);
    assert.doesNotMatch(detached, /\[no-debugger\]/, detached);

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
