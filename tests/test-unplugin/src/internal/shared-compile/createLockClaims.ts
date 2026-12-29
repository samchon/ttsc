import assert from "node:assert/strict";
import fs from "node:fs";

import type { TtscSharedCompileClaim } from "../../../../../packages/unplugin/src/core/transform/session/TtscSharedCompileClaim";
import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { createSharedCompileStore } from "./createSharedCompileStore";
import { createWatchingClock } from "./createWatchingClock";

type Holder = Extract<TtscSharedCompileClaim, { kind: "compile" }>;

/**
 * Claims of one state, whose locks end with the unit even if a check fails.
 *
 * The first claim of a process also prunes the store. It is made here, so the
 * claims of a unit meet the locks as the unit left them.
 */
export async function createLockClaims() {
  const store = createSharedCompileStore();
  const identity = "a".repeat(32);
  const state = "b".repeat(64);
  const lock = store.lock(identity, state);
  const holders = new Set<Holder>();
  const pending: Promise<TtscSharedCompileClaim | undefined>[] = [];
  let closing = false;

  const acquire = (
    props: {
      adopt?: boolean;
      clock?: { now: () => number; pause: () => Promise<void> };
      /** Operations of the lock that differ from those of the system. */
      files?: Partial<typeof fs>;
    } = {},
  ): Promise<TtscSharedCompileClaim | undefined> => {
    const options = {
      ...(props.clock ?? createWatchingClock(() => 0)),
      files: { ...fs, ...props.files },
    };
    const promise = claimSharedCompile(
      store.directory,
      identity,
      state,
      props.adopt === true
        ? { ...options, adopt: true, environment: {} }
        : { ...options, adopt: false },
    ).then((claim) => {
      if (claim?.kind === "compile") {
        holders.add(claim);
        if (closing) claim.release();
      }
      return claim;
    });
    pending.push(promise);
    return promise;
  };
  /** Claim the state to compile it. */
  const hold = async (props?: Parameters<typeof acquire>[0]) => {
    const claim = await acquire(props);
    assert.ok(claim?.kind === "compile", "the lock was taken");
    return claim;
  };
  (await hold()).release();
  return {
    acquire,
    /** Release each lock. No claim may wait for the unit any more. */
    dispose: async (): Promise<void> => {
      closing = true;
      for (const holder of holders) holder.release();
      await Promise.allSettled(pending);
      for (const holder of holders) holder.release();
    },
    hold,
    lock,
    manifest: store.manifest(identity, state),
    store,
  };
}
