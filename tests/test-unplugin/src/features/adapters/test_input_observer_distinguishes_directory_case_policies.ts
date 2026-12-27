import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { TestProject } from "../../../../utils/src/TestProject";
import { observerWaves } from "../../internal/observerWaves";

/**
 * Verifies an insensitive child cannot merge sensitive parents (#3401).
 *
 * 1. Register an external input under each of two distinct directories.
 * 2. Share one physical alias and check admission under mixed case policies.
 * 3. Introduce a parallel path through a directory link to an external target.
 * 4. Create both missing inputs and report events only at their own scopes.
 *
 * @evidence contracts/testing.md#behavioral-verification A supplied backend records the observer's registrations and tracked spellings. The test checks admission, handle release and owners reached by target-only notifications.
 * @evidence contracts/testing.md#independent-expectations Distinct temporary directories require independent handles. The advertised child policy licenses ASCII aliases in that child alone. A file appearing behind a link can notify its target alone.
 * @evidence contracts/testing.md#distinguishing-cases Case twins use distinct real directories where supported. Every host exercises mixed policy through the admission callback, including a Unicode lowercase collision. Reversing registration order changes which scope an incorrect merger loses.
 * @evidence contracts/testing.md#execution-ownership This test-unplugin unit drives the observer directly with an injected case provider, native temporary files, a directory link and in-process notifications. Each scenario disposes its handles.
 */
export async function test_input_observer_distinguishes_directory_case_policies(): Promise<void> {
  for (const reverse of [false, true]) {
    const base = fs.realpathSync.native(TestProject.tmpdir("ttsc-case-"));
    const project = path.join(base, "project");
    const upper = path.join(base, "A");
    fs.mkdirSync(upper);
    const lower = path.join(
      base,
      fs.existsSync(path.join(base, "a")) ? "b" : "a",
    );
    const first = path.join(upper, "nested");
    const second = path.join(lower, "nested");
    const left = path.join(project, "A");
    const right = path.join(project, path.basename(lower));
    const target = path.join(base, "target");
    for (const directory of [
      first,
      second,
      left,
      right,
      path.join(project, "a"),
      path.join(left, "child"),
      target,
    ])
      fs.mkdirSync(directory, { recursive: true });
    const link = path.join(right, "child");
    const kind = process.platform === "win32" ? "junction" : "dir";
    fs.symlinkSync(target, link, kind);
    const alias = path.join(upper, "NESTED");
    const needsLink = !fs.existsSync(alias);
    if (needsLink) fs.symlinkSync(first, alias, kind);
    const insensitive = new Set([
      upper,
      lower,
      left,
      right,
      path.join(project, "a"),
    ]);
    const watches = new Map<string, (file: string) => void>();
    const tracked: string[] = [];
    const reports: string[] = [];
    let admit!: (directory: string) => boolean;
    const observer = createInputObserver(
      ({ reload }) => reports.push(...reload),
      {
        caseSensitive: (directory) => !insensitive.has(directory),
        poll: () => ({ close() {} }),
        watch(directory, notify, _failed, accepts) {
          if (directory === project) admit = accepts!;
          watches.set(directory, (file) => notify("rename", file));
          return {
            track(file) {
              tracked.push(file);
            },
            close() {
              watches.delete(directory);
            },
          };
        },
      },
    );
    const register = (directory: string, name = "input.ts") => {
      const file = path.join(directory, name);
      observer.replace(directory, [
        {
          file,
          evidence: {
            identity: file,
            missing: true,
            state: { codec: "predicates", observation: { fileExists: false } },
          },
        },
      ]);
    };
    try {
      observer.open(project, false);
      for (const directory of reverse ? [second, first] : [first, second])
        register(directory);
      assert.ok(
        watches.has(first) && watches.has(second),
        "mixed directory scopes",
      );
      register(alias, "sibling.ts");
      assert.equal(watches.size, 3);
      assert.equal(tracked.at(-1), path.join(first, "sibling.ts"));
      register(left, "Future/part.ts");
      assert.equal(admit(path.join(left, "future")), true);
      assert.equal(
        admit(path.join(project, "a", "future")),
        false,
        "mixed directory scopes",
      );
      register(left, "\u03a3/part.ts");
      assert.equal(admit(path.join(left, "\u03c3")), false);
      register(path.join(left, "child"));
      register(link);
      assert.ok(watches.has(target), "a linked sibling needs target coverage");
      for (const [directory, owner] of [
        [second, second],
        [target, link],
      ] as const) {
        fs.writeFileSync(path.join(directory, "input.ts"), "export {};");
        watches.get(directory)!("input.ts");
        await observerWaves();
        assert.deepEqual(reports.splice(0), [owner]);
      }
      assert.ok(watches.has(first));
    } finally {
      await observer.dispose();
      fs.unlinkSync(link);
      if (needsLink) fs.unlinkSync(alias);
    }
    assert.equal(watches.size, 0);
  }
}
