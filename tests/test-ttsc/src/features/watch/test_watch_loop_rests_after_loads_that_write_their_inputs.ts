import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { passClock } from "../../../../utils/src/internal/passClock";
import { AuthoredWatchLoop } from "../../internal/AuthoredWatchLoop";

/**
 * Verifies a watch rests although every load writes other bytes to a file that
 * the watch follows (samchon/ttsc#3903).
 *
 * The watch follows what a plugin descriptor read and what the packages of a
 * workspace read. Each load that writes such a file changes an input of the
 * watch. Each change asked for a build at once, and that build loaded again.
 *
 * 1. Open the watch and edit a source. The first load and the edit lead to three
 *    builds, and the next one waits for a second.
 * 2. Let the waiting build start: it writes again, and the next one waits for
 *    twice as long. Repeat it.
 * 3. Edit the same file between two builds: one build starts at once.
 *
 * Each kind of file is followed by loads that fail and by loads that succeed. A
 * wrong count fails with the time of each change and the start and end of the
 * build it was compared with, because two clocks decide that comparison.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop runs with the real topology over a real project. The case observes how many builds end and which builds wait.
 * @evidence contracts/testing.md#independent-expectations The authored load writes a new number each time. Every count follows from the builds the steps ask for.
 * @evidence contracts/testing.md#distinguishing-cases A watch that answers each change at once never settles. One that drops the changes starts no build for the edit of the third step.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary projects. Events, builds, delays and signals are supplied, so no process, thread or native watcher starts.
 */
export async function test_watch_loop_rests_after_loads_that_write_their_inputs(): Promise<void> {
  const failures = new TestFailureLedger();
  const rows = (["descriptor", "workspace"] as const).flatMap((origin) =>
    [true, false].map((fails) => ({ fails, origin })),
  );
  const projects = await AuthoredWatchLoop.projects(rows.length);
  for (const [index, { fails, origin }] of rows.entries())
    await failures.rowAsync(
      `${origin}, a load that ${fails ? "fails" : "succeeds"}`,
      () => watch(projects[index]!, origin, fails),
    );
  failures.throwIfFailed("a load that writes keeps the watch building");
}

/** More builds than any step asks for, so that an endless row ends. */
const ENDLESS = 20;

/** Take one project through every step. */
async function watch(
  root: string,
  origin: "descriptor" | "workspace",
  fails: boolean,
): Promise<void> {
  const made = path.join(root, "made.yml");
  const waits: { milliseconds: number; start: () => void }[] = [];
  let loads = 0;
  const surroundings: AuthoredWatchLoop.Surroundings = {
    later: (start, milliseconds) => {
      const wait = { milliseconds, start };
      waits.push(wait);
      return () => {
        const index = waits.indexOf(wait);
        if (index !== -1) waits.splice(index, 1);
      };
    },
    session: {
      run: async (request) => {
        const since = Date.now();
        if (++loads < ENDLESS) fs.writeFileSync(made, `${loads}\n`);
        if (origin === "descriptor")
          await request.onDescriptorInputs!([made], since);
        else
          await request.onProjectInputs!({
            files: [made],
            globs: [],
            reloadDirectories: [],
            reloadFiles: [],
            root,
          });
        loop.deliver(made, "change");
        if (fails) throw new Error("the load fails");
        return {
          diagnostics: [],
          programFiles: loop.members(),
          status: 0,
          stderr: "",
          stdout: "",
        };
      },
    },
  };
  const loop: AuthoredWatchLoop.Watch = AuthoredWatchLoop.open(
    root,
    [],
    false,
    undefined,
    surroundings,
  );
  const delays = () => waits.map(({ milliseconds }) => milliseconds);
  try {
    // 1. A file is followed with the bytes it has then, so only a descriptor,
    // which tells when its load began, finds the first writing.
    assert.equal(await loop.settle(), origin === "descriptor" ? 2 : 1);
    loop.edit("main.ts");
    assert.equal(await loop.settle(), 3);
    assert.deepEqual(delays(), [1_000]);

    // 2.
    for (const [builds, next] of [
      [4, 2_000],
      [5, 4_000],
    ] as const) {
      waits.shift()!.start();
      assert.equal(await loop.settle(), builds);
      assert.deepEqual(delays(), [next]);
    }

    // 3. Later than any time a drive rounds down to the end of the build.
    passClock(Date.now() + 100);
    fs.writeFileSync(made, "an edit\n");
    loop.deliver(made, "change");
    assert.equal(await loop.settle(), 6);
    assert.equal(waits.length, 1, "the next build waits again");
  } catch (cause) {
    throw new Error(
      `${String(cause)}\nThe changes and the builds they were compared with:\n${loop.told.join("\n")}`,
      { cause },
    );
  } finally {
    await loop.stop();
  }
  assert.deepEqual(waits, [], "a closed watch asks for nothing");
  assert.deepEqual(loop.errors, []);
}
