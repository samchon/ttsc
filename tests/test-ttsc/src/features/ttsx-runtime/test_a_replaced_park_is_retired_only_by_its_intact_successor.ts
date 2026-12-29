import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredRuntimeStore } from "../../internal/AuthoredRuntimeStore";

/**
 * Verifies a system store retires a parked build only for a whole build of the
 * same variant that has taken its place.
 *
 * The run that parks a build also names the ones that it replaces. When the new
 * one arrives damaged, the earlier build is the last that can be used
 * (samchon/ttsc#3413).
 *
 * 1. Park a build, then a second one after its input moved, by the request itself
 *    and by a replay of a request whose move is done already.
 * 2. Name a build of another variant among the replaced ones, and add one that
 *    arrived after the request was saved.
 * 3. Damage the second build or its job, or make it one that may not move.
 *
 * @evidence contracts/testing.md#behavioral-verification The production cache saves each request and moves real folders, and the store is looked at afterwards.
 * @evidence contracts/testing.md#independent-expectations Each script holds the number of its build, so the text tells which one is left. A checksum of a changed job is computed here.
 * @evidence contracts/testing.md#distinguishing-cases An intact successor retires the earlier build in both ways. Another variant, a later arrival and each kind of damage keep it.
 * @evidence contracts/testing.md#execution-ownership Every row owns a private store. No process starts.
 */
export function test_a_replaced_park_is_retired_only_by_its_intact_successor(): void {
  const ledger = new TestFailureLedger();
  type Plan = RuntimeBuildCache.ParkRequest;
  /** Build anew, and leave the request that parks it. */
  const produce = (store: AuthoredRuntimeStore, variant?: string) => {
    const { emitDir } = store.request({
      variant,
      replay: () => "input changed",
    });
    return { emitDir, ...store.saved(emitDir) };
  };
  /** A parked build, and the request of the one that replaces it. */
  const replace = (between: (prior: string) => void = () => {}) => {
    const store = new AuthoredRuntimeStore();
    const prior = produce(store).plan.parked;
    store.park();
    assert.equal(store.parkedText(prior), "build 1");
    between(prior);
    const next = produce(store);
    assert.deepEqual(
      next.plan.replacement?.prior.map(({ directory }) => directory),
      [prior],
    );
    assert.equal(store.parkedText(prior), "build 1", "until the move");
    return { store, prior, next };
  };
  /** Do the move of `next`, as a launcher that stops right after it. */
  const install = (next: { emitDir: string; plan: Plan }): void => {
    fs.mkdirSync(next.plan.parked);
    fs.writeFileSync(
      path.join(next.plan.parked, "job.json"),
      JSON.stringify(next.plan.job),
    );
    fs.renameSync(next.emitDir, path.join(next.plan.parked, "outputs"));
  };

  // 1.
  ledger.row("an intact successor", () => {
    const { store, prior, next } = replace();
    store.park();
    assert.equal(fs.existsSync(prior), false);
    assert.equal(store.parkedText(next.plan.parked), "build 2");
  });
  ledger.row("a replay after the move", () => {
    const { store, prior, next } = replace();
    install(next);
    store.park();
    assert.equal(fs.existsSync(prior), false);
    assert.equal(store.parkedText(next.plan.parked), "build 2");
    store.park();
    assert.ok(fs.existsSync(next.plan.parked), "a second replay");
  });

  // 2.
  ledger.row("a later arrival", () => {
    let later = "";
    const { store, prior, next } = replace((parked) => {
      later = path.join(path.dirname(parked), `1-1-${crypto.randomUUID()}`);
      fs.mkdirSync(later);
      fs.copyFileSync(
        path.join(parked, "job.json"),
        path.join(later, "job.json"),
      );
    });
    fs.mkdirSync(path.join(later, "outputs"));
    fs.writeFileSync(path.join(later, "outputs", "main.js"), "concurrent");
    store.park();
    assert.equal(fs.existsSync(prior), false);
    assert.equal(store.parkedText(next.plan.parked), "build 2");
    assert.equal(store.parkedText(later), "concurrent");
  });
  ledger.row("another variant", () => {
    const store = new AuthoredRuntimeStore();
    const oldA = produce(store, "a").plan.parked;
    store.park();
    const oldB = produce(store, "b").plan.parked;
    store.park();
    assert.notEqual(path.dirname(oldB), path.dirname(oldA));
    const next = produce(store, "a");
    assert.deepEqual(
      next.plan.replacement?.prior.map(({ directory }) => directory),
      [oldA],
    );
    install(next);
    const native = (directory: string): string => {
      const { dev, ino } = fs.lstatSync(directory, { bigint: true });
      return `${dev}:${ino}`;
    };
    fs.writeFileSync(
      next.file,
      JSON.stringify({
        ...next.plan,
        replacement: {
          ...next.plan.replacement!,
          prior: [
            ...next.plan.replacement!.prior,
            {
              directory: oldB,
              identity: `${native(oldB)}/${native(path.join(oldB, "outputs"))}`,
            },
          ],
        },
      }),
    );
    store.park();
    assert.equal(fs.existsSync(oldA), false);
    assert.equal(store.parkedText(oldB), "build 2");
  });

  // 3.
  const job =
    (change: (value: any) => object) =>
    ({ file, plan }: { file: string; plan: Plan }): void =>
      fs.writeFileSync(
        file,
        JSON.stringify({ ...plan, job: change(structuredClone(plan.job)) }),
      );
  const rewrite = ({ emitDir }: { emitDir: string }): void =>
    fs.writeFileSync(path.join(emitDir, "main.js"), "changed");
  for (const [name, damage] of [
    ["a changed output", rewrite],
    [
      "a changed output, replayed",
      (next) => {
        rewrite(next);
        install(next);
      },
    ],
    [
      "a changed job",
      job((value) => ({
        ...value,
        result: { ...value.result, stdout: "changed" },
      })),
    ],
    ["a job without a checksum", job(({ checksum: _, ...value }) => value)],
    [
      "a job of another request",
      job(({ checksum: _, ...value }) => {
        const other = { ...value, identity: "another request" };
        const checksum = crypto
          .createHash("sha256")
          .update(JSON.stringify(other))
          .digest("hex");
        return { ...other, checksum };
      }),
    ],
  ] as [string, (next: ReturnType<typeof produce>) => void][])
    ledger.row(name, () => {
      const { store, prior, next } = replace();
      const names = fs.readdirSync(prior).sort();
      damage(next);
      store.park();
      assert.ok(
        fs.existsSync(path.join(next.plan.parked, "outputs", "main.js")),
        "the successor arrives",
      );
      assert.equal(store.parkedText(prior), "build 1");
      assert.deepEqual(fs.readdirSync(prior).sort(), names);
    });
  ledger.row("a successor that holds a project", () => {
    const { store, prior, next } = replace();
    const marker = path.join(next.emitDir, "package.json");
    fs.writeFileSync(marker, '{"name":"inserted-project"}\n');
    store.park();
    assert.equal(fs.existsSync(next.plan.parked), false);
    assert.equal(
      fs.readFileSync(marker, "utf8"),
      '{"name":"inserted-project"}\n',
    );
    assert.equal(store.parkedText(prior), "build 1");
  });
  ledger.throwIfFailed("replaced parked builds");
}
