import assert from "node:assert/strict";

import { authorMemberLinks } from "../../internal/authorMemberLinks";

/**
 * Verifies a watch of a directory of links that the system ended is opened
 * again with the next build, though that build has the same members.
 *
 * Equal members ask nothing, so an install would stay unheard for the rest of
 * the session (samchon/ttsc#2495).
 *
 * 1. End the watch twice at once: it is opened again after the first end, and the
 *    second is reported.
 * 2. Follow the same members: it is opened once more, and closing ends every
 *    watch.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner follows real links over authored watches, whose openings and reported errors are observed.
 * @evidence contracts/testing.md#independent-expectations One opening for each end that may recover and one for the next build follow from the authored ends.
 * @evidence contracts/testing.md#distinguishing-cases An end that recovers, one that repeats at once, and a build with the same members.
 * @evidence contracts/testing.md#execution-ownership One in-process owner over a test-owned workspace; no process or native watch starts.
 */
export async function test_member_link_watch_opens_an_ended_watch_again(): Promise<void> {
  const { at, members, open, turn } = await authorMemberLinks();
  const links = open(false);
  try {
    // 1.
    const same = members();
    links.watch.follow(same);
    const opened = () =>
      links.watches.filter(({ location }) => location === at("node_modules"));
    assert.equal(opened().length, 1);
    for (let i = 0; i < 2; ++i) {
      opened().at(-1)!.fail(new Error("ended"));
      await turn();
      await turn();
    }
    assert.equal(opened().length, 2);
    assert.equal(links.errors.length, 1);

    // 2.
    links.watch.follow(same);
    assert.equal(opened().length, 3);
    assert.equal(opened().at(-1)!.active, true);
  } finally {
    links.watch.close();
  }
  assert.ok(links.watches.every(({ active }) => !active));
}
