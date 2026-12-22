import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import type { WatchMembershipAnswer } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchMembershipAnswer";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../../../utils/src/internal/waitFor";

/**
 * Verifies what a directory event asks the resident host when it stands for
 * more, or for other things, than the one file it names, and what follows when
 * the answer comes late or not at all.
 *
 * 1. A directory that arrives with files at two depths: one question names them,
 *    and one build is asked for without a path. A file created below it later is
 *    heard. One with too many entries is listed instead of asked about.
 * 2. A file written into an arrived directory before its watch opened is asked
 *    about too, where the backend watches single directories.
 * 3. A deleted directory with members asks nothing: each of them is a move.
 * 4. A member that is gone while a question runs and is back before its turn is
 *    compared by its bytes.
 * 5. A build's report overtakes a listing: one that read everything ends it, an
 *    older one has it taken again. A listing that fails is reported and leaves
 *    the members as they were.
 * 6. A manifest above a member starts one build, not a second one for its
 *    question.
 * 7. A question that fails is reported once, and the next event asks again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology decides recorded notifications over real files; its questions, listings, reports and errors are observed.
 * @evidence contracts/testing.md#independent-expectations The test makes each change and authors each answer, so what has to be asked and reported follows from them.
 * @evidence contracts/testing.md#distinguishing-cases A complete and an oversized arrival, a file before and after the watch, changed and equal bytes, a newer and an older report, a failed listing and a failed question, each on a recursive and a per-directory backend.
 * @evidence contracts/testing.md#execution-ownership In-process topologies over test-owned projects with recorded watchers and authored listings; no compiler, host or native watch starts.
 */
export async function test_watch_topology_settles_each_directory_event_with_its_host(): Promise<void> {
  await Promise.all((["linux", "win32"] as const).map(settle));
}

async function settle(platform: "linux" | "win32"): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir(`ttsc-watch-settlement-${platform}-`),
  );
  const at = (...parts: string[]): string => path.join(root, "src", ...parts);
  const write = (location: string, text = "export {};\n"): string => {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, text);
    return location;
  };
  const main = write(at("main.ts"));
  write(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
  );

  let members = [main];
  let respond = async (): Promise<WatchMembershipAnswer> => "same";
  let list = async (): Promise<string[]> => members;
  let listings = 0;
  const changes: WatchInputChange[] = [];
  const errors: string[] = [];
  const questions: string[][] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    {
      cwd: root,
      files: [],
      projectRoot: root,
      tsconfig: path.join(root, "tsconfig.json"),
    },
    {
      onError: (_location, error) => errors.push((error as Error).message),
      onInputChange: (change) => changes.push(change),
      onMembershipCandidates: (paths) => {
        questions.push(paths.map((file) => path.basename(file)).sort());
        return respond();
      },
      onTopologyChange: () => assert.fail("the selection stands"),
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => members,
    undefined,
    undefined,
    () => {
      ++listings;
      return list();
    },
    undefined,
    { platform, streams: () => true },
  );
  const deliver = (location: string): void =>
    deliverWatchEvent(recorder.watchers, location, "rename");
  /** What followed since the last call, once the topology is idle. */
  const settled = async () => {
    await topology.whenIdle();
    return {
      changes: changes.splice(0),
      errors: errors.splice(0),
      listings: ((count) => {
        listings = 0;
        return count;
      })(listings),
      questions: questions.splice(0),
    };
  };
  const expect = async (
    expected: Partial<Awaited<ReturnType<typeof settled>>>,
    message: string,
  ): Promise<void> =>
    assert.deepEqual(
      await settled(),
      { changes: [], errors: [], listings: 0, questions: [], ...expected },
      `${platform}: ${message}`,
    );
  const report = (readSince: number): void =>
    topology.refresh(true, members, undefined, readSince);
  const build = async (): Promise<void> => {
    report(Date.now() + 5_000);
    await expect({}, "a report asks for nothing");
  };
  const held = <T>(answer: () => T) => {
    let release: () => void = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    return { answer: () => waiting.then(answer), release };
  };
  const moves = (location: string): WatchInputChange => ({
    invalidate: true,
    kind: "compiler",
    path: location,
  });
  const edits = (location: string): WatchInputChange => ({
    kind: "compiler",
    path: location,
  });
  try {
    topology.refresh(false);
    await build();

    // 1.
    const made = at("made");
    const arrived = [
      write(path.join(made, "a.ts")),
      write(path.join(made, "deep", "b.ts")),
    ];
    write(path.join(made, "note.txt"));
    respond = async () => "moved";
    deliver(made);
    await expect(
      {
        changes: [{ invalidate: true, kind: "compiler" }],
        questions: [["a.ts", "b.ts"]],
      },
      "a directory that arrives with sources",
    );
    members = [main, ...arrived];
    await build();
    respond = async () => "same";
    deliver(write(path.join(made, "deep", "c.ts")));
    await expect({ questions: [["c.ts"]] }, "a source below it later");
    const large = at("large");
    for (let index = 0; index <= 1_024; ++index)
      write(path.join(large, `${index}.txt`), "");
    respond = async () => "moved";
    deliver(large);
    await expect({ listings: 1 }, "too many entries to name");

    // 2.
    const early = at("early");
    write(path.join(early, "first.ts"));
    respond = async () => {
      write(path.join(early, "second.ts"));
      return "same";
    };
    deliver(early);
    await expect(
      {
        questions:
          platform === "linux"
            ? [["first.ts"], ["first.ts", "second.ts"]]
            : [["first.ts"]],
      },
      "a source written before the watch opened",
    );

    // 3.
    respond = async () => "same";
    fs.rmSync(made, { recursive: true });
    deliver(made);
    const gone = await settled();
    assert.deepEqual(gone.questions, [], "an absent member needs no question");
    for (const file of arrived) {
      const told = gone.changes.filter((change) => change.path === file);
      assert.deepEqual(told, [moves(file)]);
    }
    members = [main];
    await build();

    // 4.
    for (const [text, message] of [
      ["export const changed = 1;\n", "other bytes"],
      ["export const changed = 1;\n", "equal bytes"],
    ] as const) {
      const question = held((): WatchMembershipAnswer => "same");
      respond = question.answer;
      deliver(write(at("asked.ts"), message));
      await waitFor(() => questions.length !== 0, "the question", bounded());
      fs.rmSync(main);
      deliver(main);
      // The check phase decides the event; its question waits for the first.
      await new Promise<void>((resolve) => setImmediate(resolve));
      write(main, text);
      question.release();
      await expect(
        {
          changes: message === "other bytes" ? [edits(main)] : [],
          questions: [["asked.ts"]],
        },
        `a member that returned with ${message}`,
      );
    }

    // 5.
    respond = async () => "unknown";
    for (const [name, readSince, count] of [
      ["newer.ts", 5_000, 1],
      ["older.ts", -60_000, 2],
    ] as const) {
      const listing = held(() => members);
      list = listing.answer;
      deliver(write(at(name)));
      await waitFor(() => listings !== 0, "the listing", bounded());
      members = [...members, at(name)];
      report(Date.now() + readSince);
      listing.release();
      await expect(
        { listings: count, questions: [[name]] },
        `a listing overtaken by a ${name.slice(0, 5)} report`,
      );
    }
    await build();
    list = async () => {
      throw new Error("no compiler");
    };
    deliver(write(at("unlisted.ts")));
    await expect(
      {
        errors: ["no compiler"],
        listings: 1,
        questions: [["unlisted.ts"]],
      },
      "a listing that fails",
    );
    write(main, "export const kept = 1;\n");
    deliver(main);
    await expect({ changes: [edits(main)] }, "an edit after it");

    // 6.
    respond = async () => "moved";
    const manifest = write(at("package.json"), "{}\n");
    deliver(manifest);
    await expect({ changes: [moves(manifest)] }, "a manifest above a member");
    await build();

    // 7.
    respond = async () => {
      throw new Error("no host");
    };
    deliver(write(at("failed.ts")));
    await expect(
      { errors: ["no host"], questions: [["failed.ts"]] },
      "a question that fails",
    );
    respond = async () => "same";
    deliver(write(at("next.ts")));
    await expect({ questions: [["next.ts"]] }, "the question after it");
  } finally {
    topology.close();
  }
}

/** Fail an observation the topology never answers instead of waiting forever. */
function bounded(): { check: () => void } {
  const limit = Date.now() + 30_000;
  return { check: () => assert.ok(Date.now() < limit, "never observed") };
}
