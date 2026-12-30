import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { projectMembershipDigest } from "../../../../../packages/unplugin/src/core/transform/project/projectMembershipDigest";
import { walkProjectInputs } from "../../../../../packages/unplugin/src/core/transform/project/walkProjectInputs";
import { RECOVERY_TREE_DIGEST } from "../../../../../packages/unplugin/src/core/transform/watch/RECOVERY_TREE_DIGEST";
import type { TtscWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInput";
import { captureRecoveryTreeDigest } from "../../../../../packages/unplugin/src/core/transform/watch/captureRecoveryTreeDigest";
import { PERMISSIVE_PROJECT_MEMBERSHIP_POLICY } from "../../../../../packages/unplugin/src/core/tsconfig/PERMISSIVE_PROJECT_MEMBERSHIP_POLICY";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { observerWaves } from "../../internal/observerWaves";

/**
 * Verifies each input that no watch covers any more, or never did, is polled,
 * and that every owner hears its change once.
 *
 * A watch goes away without a word: its directory is replaced, the system has
 * no handle left, or a link leads nowhere. An observer that still trusted it
 * would leave a stale module until the next restart.
 *
 * 1. Use up the external watches, replace a watched directory, and refuse the
 *    release of a directory. Change an input, and let only the poll run.
 * 2. Lead inputs through a link to itself, a dangling link and, under declared
 *    polling, through links inside and outside the project.
 * 3. Change more inputs than one turn checks, forget an owner between two turns,
 *    and retarget a link whose inputs lie in different turns.
 * 4. Register one file under several conditions, and a directory whose content
 *    counts, and ask which directories need a watch.
 *
 * @evidence contracts/testing.md#behavioral-verification The real observer runs over real directories and links. The unit supplies the watch and the poll, so it knows which of them told a change.
 * @evidence contracts/testing.md#independent-expectations Each row changes the inputs of named owners, and exactly those owners have to be reported.
 * @evidence contracts/testing.md#distinguishing-cases An input whose watch lives is not found by the poll, a forgotten owner is not told, and a condition that still holds reports nothing.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. Each row owns its directories and its observer, and no system watch or process starts.
 */
export async function test_input_observer_hears_the_inputs_it_cannot_watch(): Promise<void> {
  const ledger = new TestFailureLedger();
  const link = (target: string, at: string): void =>
    fs.symlinkSync(
      target,
      at,
      process.platform === "win32" ? "junction" : "dir",
    );
  const exists = (file: string, present = false): TtscWatchInput => ({
    evidence: {
      identity: file,
      missing: !present,
      state: { codec: "predicates", observation: { fileExists: present } },
    },
    file,
  });
  const fixture = () => {
    const base = fs.realpathSync.native(
      TestProject.tmpdir("ttsc-unplugin-unwatched-"),
    );
    const at = (...names: string[]): string => path.join(base, ...names);
    const create = (...names: string[]): string => {
      fs.mkdirSync(at(...names), { recursive: true });
      return at(...names);
    };
    create("project");
    const watches: {
      admit: (directory: string) => boolean;
      closed: number;
      emit: (type: string, file: string | null) => void;
      prune: () => void;
      root: string;
    }[] = [];
    const reload: string[] = [];
    const invalidate: string[] = [];
    let poll = (): void => undefined;
    const observer = createInputObserver(
      (change) => {
        reload.push(...change.reload);
        invalidate.push(...change.invalidate);
      },
      {
        caseSensitive: () => true,
        poll: (listener) => {
          poll = listener;
          return { close: () => (poll = () => undefined) };
        },
        watch: (root, emit, _fail, admit) => {
          const watch = {
            admit: admit!,
            closed: 0,
            emit,
            prune: () => undefined,
            root,
          };
          watches.push(watch);
          return {
            close: () => void (watch.closed += 1),
            prune: () => watch.prune(),
          };
        },
      },
    );
    const owner = (name: string): string => at("owners", name);
    return {
      at,
      create,
      /** What one tick of the poll reports by itself. */
      polled: (): string[] => {
        poll();
        return reload.splice(0);
      },
      observer,
      owner,
      register: (name: string, ...inputs: TtscWatchInput[]): void =>
        observer.replace(owner(name), inputs),
      /** What the turns after the last event report. */
      settled: async () => {
        await observerWaves();
        return {
          invalidate: invalidate.splice(0),
          reload: reload.splice(0),
        };
      },
      watch: (root: string) =>
        watches.findLast((candidate) => candidate.root === root)!,
      watches,
    };
  };
  const row = (
    name: string,
    body: (at: ReturnType<typeof fixture>) => Promise<void>,
    polling = false,
  ): Promise<void> =>
    ledger.rowAsync(name, async () => {
      const opened = fixture();
      try {
        opened.observer.open(opened.at("project"), polling);
        await body(opened);
      } finally {
        await opened.observer.dispose();
      }
    });
  const quiet = { invalidate: [], reload: [] };

  // 1. The watch is refused, or its directory is not the one it opened.
  await row("more directories than the observer may watch", async (at) => {
    const inputs = Array.from({ length: 17 }, (_, index) => {
      at.create(`external-${index}`);
      return at.at(`external-${index}`, "input.d.ts");
    });
    for (const [index, file] of inputs.entries())
      at.register(String(index), exists(file));
    assert.equal(at.watches.length, 17, "the project and 16 others");
    for (const file of inputs) fs.writeFileSync(file, "");
    assert.deepEqual(at.polled(), [at.owner("16")]);
    at.watch(at.at("external-0")).emit("rename", "input.d.ts");
    assert.deepEqual(await at.settled(), {
      ...quiet,
      reload: [at.owner("0")],
    });
  });
  await row("a project that is replaced before its event", async (at) => {
    const file = at.at("project", "a.ts");
    fs.writeFileSync(file, "before");
    at.register("a", { file });
    await TestProject.rename(at.at("project"), at.at("moved"));
    at.create("project");
    fs.writeFileSync(file, "after");
    const watch = at.watch(at.at("project"));
    watch.emit("change", "a.ts");
    assert.equal(watch.closed, 1);
    assert.deepEqual(await at.settled(), {
      ...quiet,
      reload: [at.owner("a")],
    });
  });
  await row("a replaced directory that a link comes to need", async (at) => {
    at.create("first");
    const external = at.create("external");
    const alias = at.at("project", "alias");
    link(at.at("first"), alias);
    at.register("near", exists(path.join(external, "near.d.ts")));
    at.register("far", exists(path.join(alias, "far.d.ts")));
    await TestProject.rename(external, at.at("moved"));
    const child = at.create("external", "child");
    fs.unlinkSync(alias);
    link(child, alias);
    at.watch(at.at("project")).emit("rename", "alias");
    assert.deepEqual(await at.settled(), quiet);
    assert.equal(at.watch(external).closed, 1);
    fs.writeFileSync(path.join(external, "near.d.ts"), "");
    assert.deepEqual(at.polled(), [at.owner("near")]);
    fs.writeFileSync(path.join(child, "far.d.ts"), "");
    at.watch(child).emit("rename", "far.d.ts");
    assert.deepEqual(await at.settled(), {
      ...quiet,
      reload: [at.owner("far")],
    });
  });
  await row("a watch that cannot release a directory", async (at) => {
    const kept = exists(at.at("project", "kept.ts"));
    at.register("kept", kept, exists(at.at("project", "gone.ts")));
    const watch = at.watch(at.at("project"));
    watch.prune = () => {
      throw new Error("refused");
    };
    at.register("kept", kept);
    assert.equal(watch.closed, 1);
    fs.writeFileSync(kept.file, "");
    assert.deepEqual(at.polled(), [at.owner("kept")]);
  });

  // 2. A link leads nowhere, or polling was declared.
  await row("a link to itself", async (at) => {
    const loop = at.at("project", "loop");
    const file = path.join(loop, "deep", "a.ts");
    link(loop, loop);
    at.register("a", { file });
    at.watch(at.at("project")).emit("change", "loop");
    assert.deepEqual(await at.settled(), quiet);
    fs.unlinkSync(loop);
    at.create("project", "loop", "deep");
    fs.writeFileSync(file, "");
    assert.deepEqual(at.polled(), [at.owner("a")]);
  });
  await row("a dangling link", async (at) => {
    const alias = at.at("project", "alias");
    link(at.at("absent"), alias);
    at.register("a", exists(path.join(alias, "a.ts")));
    at.register("b", exists(at.at("project", "b.ts")));
    at.create("absent");
    fs.writeFileSync(at.at("absent", "a.ts"), "");
    fs.writeFileSync(at.at("project", "b.ts"), "");
    assert.deepEqual(at.polled(), [at.owner("a")], "b has a watch");
  });
  await row(
    "links under declared polling",
    async (at) => {
      for (const [name, target] of [
        ["inside", at.create("project", "real")],
        ["outside", at.create("other")],
      ] as const) {
        const file = path.join(target, "a.ts");
        fs.writeFileSync(file, "before");
        link(target, at.at("project", name));
        at.register(name, { file: at.at("project", name, "a.ts") });
        fs.writeFileSync(file, "after");
        assert.deepEqual(at.polled(), [at.owner(name)]);
      }
      assert.deepEqual(at.watches, []);
    },
    true,
  );

  // 3. One turn checks 64 inputs.
  const names = Array.from({ length: 70 }, (_, index) => `input-${index}.ts`);
  await row("a replaced project with many inputs", async (at) => {
    for (const name of names) at.register(name, exists(at.at("project", name)));
    await TestProject.rename(at.at("project"), at.at("moved"));
    at.create("project");
    for (const name of names) fs.writeFileSync(at.at("project", name), "");
    const first = at.polled();
    assert.equal(first.length, 64);
    const { reload } = await at.settled();
    assert.deepEqual([...first, ...reload].sort(), names.map(at.owner).sort());
  });
  await row("an owner that leaves between two turns", async (at) => {
    for (const name of names) at.register(name, exists(at.at("project", name)));
    for (const name of names) fs.writeFileSync(at.at("project", name), "");
    at.watch(at.at("project")).emit("rename", null);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    at.observer.forget(at.owner(names[69]!));
    const { reload } = await at.settled();
    assert.deepEqual(reload.sort(), names.slice(0, 69).map(at.owner).sort());
  });
  const fillers = (at: ReturnType<typeof fixture>): TtscWatchInput[] =>
    names.map((name) => exists(at.at("project", "absent", name)));
  await row("a link whose inputs lie in two turns", async (at) => {
    const alias = at.at("project", "alias");
    const full = at.create("full");
    for (const name of ["a.ts", "b.ts"])
      fs.writeFileSync(path.join(full, name), "");
    link(at.create("empty"), alias);
    at.register("a", exists(path.join(alias, "a.ts")));
    at.register("fillers", ...fillers(at));
    at.register("b", exists(path.join(alias, "b.ts")));
    fs.unlinkSync(alias);
    link(full, alias);
    at.watch(at.at("project")).emit("rename", "alias");
    const { reload } = await at.settled();
    assert.deepEqual(reload.sort(), [at.owner("a"), at.owner("b")]);
  });
  await row("an owner with a change of each kind", async (at) => {
    const source = at.create("project", "src");
    const policy = PERMISSIVE_PROJECT_MEMBERSHIP_POLICY;
    const { directories } = walkProjectInputs(source, undefined, policy);
    const members: TtscWatchInput = {
      evidence: {
        identity: source,
        missing: false,
        state: {
          codec: "membership",
          digest: projectMembershipDigest(policy, directories),
          directories: directories.map((directory) => directory.path),
          policy,
        },
      },
      file: source,
    };
    const file = at.at("project", "a.ts");
    at.register("both", exists(file), ...fillers(at), members);
    at.register("members", members);
    fs.writeFileSync(file, "");
    fs.writeFileSync(path.join(source, "new.ts"), "export {};\n");
    at.watch(at.at("project")).emit("rename", null);
    assert.deepEqual(await at.settled(), {
      invalidate: [at.owner("members")],
      reload: [at.owner("both")],
    });
  });

  // 4. Conditions of one path.
  await row("one file under several conditions", async (at) => {
    const file = at.at("project", "a.ts");
    fs.writeFileSync(file, "before");
    const content = { file };
    const present = exists(file, true);
    const noDirectory: TtscWatchInput = {
      evidence: {
        identity: file,
        missing: false,
        state: {
          codec: "predicates",
          observation: { directoryExists: false },
        },
      },
      file,
    };
    at.observer.forget(at.owner("unknown"));
    at.register("a", content);
    at.register("a", content, content, present, present, noDirectory);
    const { emit } = at.watch(at.at("project"));
    emit("change", "a.ts");
    assert.deepEqual(await at.settled(), quiet);
    fs.writeFileSync(file, "after");
    emit("change", "a.ts");
    assert.deepEqual(await at.settled(), {
      ...quiet,
      reload: [at.owner("a")],
    });
    fs.unlinkSync(file);
    emit("rename", "a.ts");
    assert.deepEqual(
      await at.settled(),
      { ...quiet, reload: [at.owner("a")] },
      "the conditions that held are still observed",
    );
  });
  await row("a file that a workspace names too", async (at) => {
    const file = at.at("project", "go.work");
    const missing = exists(file);
    at.register("a", {
      evidence: {
        ...missing.evidence!,
        workspace: { entries: [[at.at("project", "go.mod"), "missing"]] },
      },
      file,
    });
    assert.deepEqual(await at.settled(), quiet);
    fs.writeFileSync(file, "");
    at.watch(at.at("project")).emit("rename", "go.work");
    assert.deepEqual(await at.settled(), {
      ...quiet,
      reload: [at.owner("a")],
    });
  });
  await row("a directory whose content counts", async (at) => {
    const plugin = at.create("project", "plugin");
    const file = path.join(plugin, "main.go");
    fs.writeFileSync(file, "package main\n");
    const input: TtscWatchInput = { file: plugin };
    RECOVERY_TREE_DIGEST.set(input, captureRecoveryTreeDigest(plugin));
    at.register("a", input);
    const { admit, emit } = at.watch(at.at("project"));
    assert.equal(admit(path.join(plugin, "internal")), true);
    assert.equal(admit(at.at("project", "other")), false);
    fs.writeFileSync(file, "package main // edited\n");
    emit("change", path.join("plugin", "main.go"));
    assert.deepEqual(await at.settled(), {
      ...quiet,
      reload: [at.owner("a")],
    });
  });
  ledger.throwIfFailed("an input changed without a report");
}
