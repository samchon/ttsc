import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredCaselessDisk } from "../../internal/AuthoredCaselessDisk";
import { AuthoredWatchLoop } from "../../internal/AuthoredWatchLoop";
import { authorWatchHosts } from "../../internal/authorWatchHosts";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies a source renamed in letter case alone reaches the lint host of a
 * watch as a question and then as one request for a new Program.
 *
 * The host compares the stored names, but it answers only what it is asked. The
 * watch took the rename for a save without an edit, so `ttsc --watch` went on
 * with the old name (samchon/ttsc#3689).
 *
 * 1. Rename a source where names compare without letter case. The host is asked
 *    about the new name, answers that the membership moved, and gets one
 *    request that names it and asks for a new Program.
 * 2. Save the source under its new name. The host is asked nothing, and its one
 *    request names an ordinary change.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop, topology and session run; every request that the supplied lint host gets is observed.
 * @evidence contracts/testing.md#independent-expectations The test renames the source and authors the host's answers, so each request is known.
 * @evidence contracts/testing.md#distinguishing-cases A rename in letter case alone against a save under the new name, under the watches of Linux, macOS and Windows.
 * @evidence contracts/testing.md#execution-ownership The unit owns its projects and supplies the events and the host. No process, thread or native watcher starts.
 */
export async function test_watch_loop_has_the_lint_host_load_a_renamed_source_again(): Promise<void> {
  const ledger = new TestFailureLedger();
  const cases = (["linux", "darwin", "win32"] as const).map((platform) => ({
    hosts: authorWatchHosts(),
    platform,
  }));
  await waitPastFileTimeSlack(cases[0]!.hosts.root);
  for (const { hosts, platform } of cases)
    await ledger.rowAsync(platform, () => follow(platform, hosts));
  ledger.throwIfFailed("the lint host was not told of a new letter case");
}

async function follow(
  platform: "darwin" | "linux" | "win32",
  hosts: ReturnType<typeof authorWatchHosts>,
): Promise<void> {
  const disk = new AuthoredCaselessDisk(hosts.root);
  const lint = hosts.open([hosts.lint]);
  const requests: unknown[] = [];
  /** Move what the host was sent from the log, which each cycle clears. */
  const take = (): void => {
    for (const line of hosts.log.splice(0))
      if (line.startsWith("lint {"))
        requests.push(JSON.parse(line.slice("lint ".length)));
  };
  const [from, ...others] = hosts.sources;
  const to = hosts.at("src", "A.ts");
  const before = { ...hosts.reported, programFiles: [from, ...others] };
  const after = { ...hosts.reported, programFiles: [to, ...others] };
  lint.answer("lint", before, { membership: "moved" }, after, after);
  const watch = AuthoredWatchLoop.open(
    hosts.root,
    [],
    true,
    { platform, streams: () => true },
    {
      disk,
      // One that falls into a build is told as a rewrite under the old name too.
      rewrites: "after the build",
      session: {
        close: () => lint.session.close(),
        membership: async (files) => {
          const answer = await lint.session.membership(files);
          take();
          return answer;
        },
        run: async (_request, change) => {
          const result = await lint.cycle(change);
          take();
          return result;
        },
      },
    },
  );
  try {
    assert.equal(await watch.settle(), 1);
    assert.deepEqual(requests.splice(0), [{}]);

    // 1.
    disk.rename(from, to);
    watch.deliver(from, "rename");
    watch.deliver(to, "rename");
    assert.equal(await watch.settle(), 2, "the rename starts one build");
    assert.deepEqual(requests.splice(0), [
      { candidates: ["A.ts"] },
      { changed: ["A.ts"], complete: true, invalidate: true },
    ]);

    // 2.
    watch.edit("A.ts");
    assert.equal(await watch.settle(), 3, "the save starts one build");
    assert.deepEqual(requests.splice(0), [
      { changed: ["A.ts"], complete: true },
    ]);
  } finally {
    await watch.stop();
  }
  assert.deepEqual(watch.errors, []);
}
