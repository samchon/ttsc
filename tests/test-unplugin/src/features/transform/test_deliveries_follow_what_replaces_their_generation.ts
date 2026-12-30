import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { beginTtscTransformBuild } from "../../../../../packages/unplugin/src/core/transform/cache/beginTtscTransformBuild";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { withdrawTtscTransformGenerations } from "../../../../../packages/unplugin/src/core/transform/cache/withdrawTtscTransformGenerations";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies a delivery whose generation is replaced, withdrawn or lost while it
 * waits still answers with the current text, and starts no work of its own.
 *
 * A bundler asks for many modules at once, and each request waits several times
 * before it answers. One that trusted what it saw before a wait would deliver a
 * stale module, and one that started over would compile the project twice.
 *
 * 1. Edit a source, and let a second request, with and without a compile ahead,
 *    arrive after each number of turns of the first one.
 * 2. Do the same after a generation that never held still, under another
 *    environment, and join that generation while it is pending.
 * 3. Withdraw the generations, or reset the cache, inside each read that a request
 *    makes of the project.
 * 4. Withdraw the first compile while a module and a compile ahead wait for it.
 * 5. Remove the shared payloads of an adopted compile before its first and before
 *    its second delivery, and deliver a text too large for the memory.
 * 6. Count the batches of watch inputs that each of these requests hands over.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc runs whole over a real project, cache and store. Only the compiler and the moment of a read are supplied.
 * @evidence contracts/testing.md#independent-expectations The delivered text is the literal marker and the text on disk. Each state of the project may cost one compile, whichever request comes first. A delivery hands its inputs over once, however many generations it left.
 * @evidence contracts/testing.md#distinguishing-cases Every step at which a second request can arrive is a case of its own. A withdrawal is followed by a new compile, and a reset ends the delivery and leaves the cache empty.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. Turns are counted microtasks, no time passes, and no process, watch or compiler starts.
 */
export async function test_deliveries_follow_what_replaces_their_generation(): Promise<void> {
  const ledger = new TestFailureLedger();
  await ledger.rowAsync("arrivals without a pass", () => assertArrivals(false));
  await ledger.rowAsync("arrivals in a pass", () => assertArrivals(true));
  await ledger.rowAsync("an unstable generation", assertUnstable);
  await ledger.rowAsync("a withdrawal in each read", assertWithdrawals);
  await ledger.rowAsync("a reset in each read", assertResets);
  await ledger.rowAsync("a pending compile", assertPending);
  await ledger.rowAsync("lost payloads", assertPayloads);
  await ledger.rowAsync("a large output", assertLargeOutput);
  ledger.throwIfFailed("a delivery followed a generation that was replaced");
}

type Project = ReturnType<typeof createSuppliedCompilerProject>;

/** A project whose every request must hand its host one batch of inputs. */
function createProject(
  ...observed: Parameters<typeof createSuppliedCompilerProject>
): Project {
  const project = createSuppliedCompilerProject(...observed);
  const { request, worker } = project;
  project.request = inOneBatch(request);
  project.worker = (...store) => {
    const opened = worker(...store);
    return { ...opened, request: inOneBatch(opened.request) };
  };
  return project;
}

/**
 * Metro records the evidence of a result from the batch it is handed, so a
 * second one, of the generation a request left behind, would replace it.
 */
const inOneBatch =
  (request: Project["request"]): Project["request"] =>
  async (name, options) => {
    let batches = 0;
    const [answer] = await Promise.allSettled([
      request(name, options, { addWatchFiles: () => void (batches += 1) }),
    ]);
    if (answer!.status === "fulfilled") {
      assert.equal(batches, 1, `${name}: the batches of one delivery`);
      return answer!.value;
    }
    assert.ok(batches <= 1, `${name}: ${batches} batches of one refusal`);
    throw answer!.reason;
  };

/** More turns than a request takes from its start to its compile. */
const ARRIVALS = 32;

/** A source text that no other `size` has. */
const source = (name: string, size: number): string =>
  `export const ${name} = "${"x".repeat(size)}";\n`;

/** What the supplied compiler makes of the text on disk. */
const compiled = (project: Project, name: string): string =>
  `/* compiled */ ${project.read(name)}`;

/**
 * Options that compile ahead of the request. A session compiles ahead once for
 * the same options, so each `call` also names an entry of its own that does not
 * exist.
 */
const ahead = (project: Project, call: number) => ({
  precompile: [project.file("b.ts"), project.file(`absent-${call}.ts`)],
});

const turn = async (count: number): Promise<void> => {
  for (let index = 0; index < count; ++index) await Promise.resolve();
};

/** Deliver two modules, the second `turns` after the first. */
async function deliverBoth(
  project: Project,
  turns: number,
  label: string,
): Promise<void> {
  const first = project.request("a.ts");
  await turn(turns);
  const second = project.request("b.ts", ahead(project, turns));
  assert.deepEqual(
    await Promise.all([first, second]),
    [compiled(project, "a.ts"), compiled(project, "b.ts")],
    label,
  );
  assert.equal(project.asked().length, 1, `${label}: one compile`);
}

async function assertArrivals(passes: boolean): Promise<void> {
  const project = createProject();
  try {
    await project.request("a.ts");
    project.asked();
    for (let turns = 0; turns <= ARRIVALS; ++turns) {
      if (passes) beginTtscTransformBuild(project.cache);
      project.write("a.ts", source("a", turns + 2));
      await deliverBoth(project, turns, `${turns} turns`);
      await project.request("a.ts", ahead(project, ARRIVALS + turns + 1));
      assert.equal(project.asked().length, 0, `${turns}: nothing changed`);
    }
  } finally {
    project.release();
  }
}

/**
 * Let the next `restless` compiles be overtaken by a write to `c.ts`, and
 * declare what they read from the environment.
 */
function moveDuringCompiles(
  project: Project,
  environmentInputs?: Record<string, string>,
): (compiles: number) => void {
  let restless = 0;
  project.write("c.ts", source("c", 1));
  project.answer = async () => {
    const result = project.compiled();
    if (restless === 0) return result;
    restless -= 1;
    project.write("c.ts", `${project.read("c.ts")}//\n`);
    return environmentInputs === undefined
      ? result
      : { ...result, environmentInputs };
  };
  return (compiles) => void (restless = compiles);
}

const UNSTABLE = /could not capture a reusable transform generation/;

async function assertUnstable(): Promise<void> {
  const project = createProject();
  try {
    // This process does not hold the value the compile read.
    const move = moveDuringCompiles(project, {
      TTSC_UNPLUGIN_UNIT_VALUE: "another",
    });
    move(2);
    const failed = assert.rejects(project.request("a.ts"), UNSTABLE);
    assert.deepEqual(
      await Promise.all([
        project.request("b.ts"),
        project.request("b.ts", ahead(project, 0)),
      ]),
      [compiled(project, "b.ts"), compiled(project, "b.ts")],
      "a request that joined the failed compile takes the next one",
    );
    await failed;
    assert.equal(project.asked().length, 3, "two attempts and one successor");

    for (let turns = 0; turns <= ARRIVALS; ++turns) {
      project.write("a.ts", source("a", turns + 2));
      move(2);
      await assert.rejects(project.request("a.ts"), UNSTABLE);
      assert.equal(project.asked().length, 2);
      await deliverBoth(project, turns, `${turns} turns after a failure`);
    }
  } finally {
    project.release();
  }
}

/** A project that runs `act` inside the read a case chose. */
function interruptible() {
  let act: (() => void) | undefined;
  const project = createProject({
    readFile: (file) => {
      act?.();
      return DEFAULT_FILESYSTEM_OPERATIONS.readFile(file);
    },
  });
  return {
    project,
    /** Run `body` once per read it makes, interrupted in that read. */
    interrupt: async (
      action: () => void,
      prepare: (read: number) => Promise<void> | void,
      body: (label: string) => Promise<void>,
    ): Promise<void> => {
      for (let read = 0; ; ++read) {
        await prepare(read);
        let left = read;
        let interrupted = false;
        act = () => {
          if (left-- > 0) return;
          act = undefined;
          interrupted = true;
          action();
        };
        await body(`read ${read}`);
        act = undefined;
        if (interrupted) continue;
        assert.ok(read > 0, "the request read the project");
        return;
      }
    },
  };
}

async function assertWithdrawals(): Promise<void> {
  const { interrupt, project } = interruptible();
  const others: Promise<string | undefined>[] = [];
  const withdraw = (): void => {
    withdrawTtscTransformGenerations(project.cache);
    others.push(project.request("b.ts"));
  };
  const deliver = async (label: string): Promise<void> => {
    assert.equal(
      await project.request("a.ts"),
      compiled(project, "a.ts"),
      label,
    );
    for (const other of others.splice(0))
      assert.equal(await other, compiled(project, "b.ts"), label);
  };
  const edit = (size: number): void => project.write("a.ts", source("a", size));
  try {
    await project.request("a.ts");
    await interrupt(withdraw, (read) => edit(read + 2), deliver);
    // The kept generation is a failure that the edit may have repaired.
    const move = moveDuringCompiles(project);
    await interrupt(
      withdraw,
      async (read) => {
        edit(2 * read + 2);
        move(2);
        await assert.rejects(project.request("a.ts"), UNSTABLE);
        edit(2 * read + 3);
      },
      deliver,
    );
  } finally {
    project.release();
  }
}

async function assertResets(): Promise<void> {
  const { interrupt, project } = interruptible();
  let reset = false;
  let ended = 0;
  try {
    await interrupt(
      () => {
        reset = true;
        resetTtscTransformCache(project.cache);
      },
      (read) => {
        reset = false;
        project.write("a.ts", source("a", read + 2));
      },
      async (label) => {
        const [answer] = await Promise.allSettled([project.request("a.ts")]);
        if (answer!.status === "fulfilled")
          assert.equal(answer!.value, compiled(project, "a.ts"), label);
        else {
          assert.equal((answer!.reason as Error).name, "AbortError", label);
          ended += 1;
        }
        if (reset) assert.equal(project.cache.size, 0, label);
      },
    );
    assert.notEqual(ended, 0, "a reset ended a delivery");
  } finally {
    project.release();
  }
}

async function assertPending(): Promise<void> {
  const project = createProject();
  let withdrawals = 1;
  project.answer = async () => {
    if (withdrawals-- > 0) withdrawTtscTransformGenerations(project.cache);
    return project.compiled();
  };
  try {
    assert.deepEqual(
      await Promise.all([
        project.request("a.ts", ahead(project, 0)),
        project.request("b.ts", ahead(project, 1)),
      ]),
      [compiled(project, "a.ts"), compiled(project, "b.ts")],
    );
    assert.equal(project.asked().length, 2, "one compile replaces it");
  } finally {
    project.release();
  }
}

async function assertPayloads(): Promise<void> {
  const project = createProject();
  const store = TestProject.tmpdir("ttsc-unplugin-payloads-");
  const payloads = path.join(store, "payloads");
  const lose = (): void => {
    for (const name of fs.readdirSync(payloads))
      fs.rmSync(path.join(payloads, name));
  };
  try {
    const first = project.worker(store);
    const second = project.worker(store);
    await first.request("a.ts");
    await second.request("a.ts");
    assert.equal(project.asked().length, 1, "the second worker adopts");
    lose();
    assert.equal(
      await second.request("b.ts"),
      compiled(project, "b.ts"),
      "after its first delivery",
    );
    assert.equal(project.asked().length, 1, "the lost compile is repeated");

    project.write("a.ts", source("a", 2));
    await first.request("a.ts");
    project.asked();
    let listings = 0;
    const third = project.worker(store, {
      ...fs.promises,
      // The last step of an adoption lists the payloads.
      readdir: (async (directory: string) => {
        const names = await fs.promises.readdir(directory);
        if (directory === payloads && ++listings === 1) lose();
        return names;
      }) as never,
    });
    assert.equal(
      await third.request("a.ts"),
      compiled(project, "a.ts"),
      "before its first delivery",
    );
    assert.equal(project.asked().length, 1);
    assert.ok(listings > 0);
  } finally {
    project.release();
  }
}

async function assertLargeOutput(): Promise<void> {
  const project = createProject();
  const large = `/* ${"x".repeat(8 * 1024 * 1024)} */`;
  project.answer = async () => {
    const result = project.compiled();
    result.typescript["src/a.ts"] += large;
    return result;
  };
  try {
    const expected = compiled(project, "a.ts") + large;
    for (let time = 0; time < 2; ++time)
      assert.ok((await project.request("a.ts")) === expected, "the whole text");
    assert.equal(project.asked().length, 1);
    const [generation] = project.cache.values();
    const { result } = await generation!;
    assert.equal(result.type, "success");
    assert.equal(
      typeof Object.getOwnPropertyDescriptor(
        (result as { typescript: object }).typescript,
        "src/a.ts",
      )?.get,
      "function",
      "the text is read from the disk when a module asks for it",
    );
  } finally {
    project.release();
  }
}
