import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../utils/src/TestProject";
import { createViteBuildControl } from "../../../utils/src/unplugin/createViteBuildControl";

/**
 * Verifies Vite operational storage ends only with its original ownership.
 *
 * The same allocation and release operation used by the Vite parent runs on
 * real ignored directories. Retirement and restoration remain explicit caller
 * facts; these cases do not fabricate a native join or run another Vite host.
 *
 * 1. Release joined and not-started controls after complete restoration.
 * 2. Retain one control through unknown lifetimes and failed restorations, and
 *    refuse replaced and linked roots.
 * 3. Preserve parent, sibling and linked-target bytes during exact-leaf removal.
 * 4. Refuse unignored or relative parents before allocating storage.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls actual createViteBuildControl and its release operation on native directories, checking receipt bytes survive refusal and the exact leaf disappears after safe release. A real exclusive-write setup failure still permits not-started release.
 * @evidence contracts/testing.md#independent-expectations An original actor's receipts remain readable until retirement and every restoration finish. Literal sentinel bytes, native directory identities and independent exists/read observations distinguish deletion, retention and foreign-occupant preservation.
 * @evidence contracts/testing.md#distinguishing-cases Joined and not-started release contrast with unknown lifetime for both restoration values and incomplete restoration for both known lifetimes. Replaced and linked roots refuse release; a nested directory link preserves its sibling target. Multiple allocations preserve their common parent and sibling bytes, and invalid parents create nothing. Independent cases retain their own failures.
 * @evidence contracts/testing.md#execution-ownership One normally discoverable test-unplugin unit executes the shared filesystem owner in process. Git ignore checks start only the ordinary Git metadata command, and the scenarios share one parent and sibling to start few; no compiler, installation, product host, native supervisor or extra Vite preparation runs. All synchronous fixture operations finish before exact owned-parent cleanup; native retirement authority and the ordinary Vite connection remain E2E-owned.
 */
export function test_vite_build_control_releases_only_restored_retired_allocations(): void {
  const failures: unknown[] = [];
  const parent = path.join(
    TestProject.WORKSPACE_ROOT,
    ".work",
    "vite-control-unit-" + randomUUID(),
  );
  try {
    assertInvalidParentsCreateNothing(parent);
    const sibling = createViteBuildControl(parent);
    const siblingReceipt = path.join(sibling.root, "record-transition.json");
    fs.writeFileSync(siblingReceipt, "sibling transition bytes");
    for (const scenario of [
      "joined",
      "not-started",
      "unresolved",
      "replaced",
      "linked",
      "nested-link",
    ] as const)
      try {
        assertScenario(scenario, parent, sibling.root);
        assert.equal(fs.statSync(parent).isDirectory(), true);
        assert.equal(
          fs.readFileSync(siblingReceipt, "utf8"),
          "sibling transition bytes",
        );
      } catch (cause) {
        failures.push(new Error("Vite build control: " + scenario, { cause }));
      }
  } catch (cause) {
    failures.push(cause);
  } finally {
    try {
      if (fs.existsSync(parent)) fs.rmSync(parent, { recursive: true });
    } catch (cause) {
      failures.push(new Error("Vite control fixture cleanup", { cause }));
    }
  }
  if (failures.length)
    throw new AggregateError(failures, "Vite build control ownership");
}

function assertInvalidParentsCreateNothing(parent: string): void {
  const unignored = path.join(
    TestProject.WORKSPACE_ROOT,
    "tests",
    "vite-control-unignored-" + randomUUID(),
  );
  assert.throws(() => createViteBuildControl(unignored));
  assert.equal(fs.existsSync(unignored), false);
  assert.throws(
    () => createViteBuildControl(path.relative(process.cwd(), parent)),
    /must be absolute/,
  );
  assert.equal(fs.existsSync(parent), false);
}

/** Allocate one control beside the sibling and settle it as named. */
function assertScenario(
  scenario:
    | "joined"
    | "not-started"
    | "unresolved"
    | "replaced"
    | "linked"
    | "nested-link",
  parent: string,
  sibling: string,
): void {
  const control = createViteBuildControl(parent);
  assert.notEqual(control.root, sibling);
  const receipt = path.join(control.root, "record-transition.json");
  fs.writeFileSync(receipt, "original transition bytes");
  if (scenario === "joined" || scenario === "not-started") {
    if (scenario === "not-started") {
      const request = path.join(control.root, "request.json");
      fs.mkdirSync(request);
      assert.throws(() =>
        fs.writeFileSync(request, "cannot write over a directory", {
          flag: "wx",
        }),
      );
    }
    control.release(scenario, true);
    assert.equal(fs.existsSync(control.root), false);
  } else if (scenario === "unresolved") {
    const original = fs.lstatSync(control.root);
    for (const [lifetime, restored] of [
      ["unknown", true],
      ["unknown", false],
      ["joined", false],
      ["not-started", false],
    ] as const) {
      const label = `${lifetime}, restored ${restored}`;
      assert.throws(
        () => control.release(lifetime, restored),
        /retained pending original retirement and restoration/,
        label,
      );
      const retained = fs.lstatSync(control.root);
      assert.equal(retained.dev, original.dev, label);
      assert.equal(retained.ino, original.ino, label);
      assert.equal(retained.birthtimeMs, original.birthtimeMs, label);
      assert.equal(
        fs.readFileSync(receipt, "utf8"),
        "original transition bytes",
        label,
      );
    }
  } else if (scenario === "nested-link") {
    linkDirectory(sibling, path.join(control.root, "sibling-link"));
    control.release("joined", true);
    assert.equal(fs.existsSync(control.root), false);
  } else {
    const moved = control.root + "-original";
    fs.renameSync(control.root, moved);
    if (scenario === "linked") linkDirectory(sibling, control.root);
    else {
      fs.mkdirSync(control.root);
      fs.writeFileSync(receipt, "foreign occupant bytes");
    }
    assert.throws(
      () => control.release("joined", true),
      /no longer the owned directory|identity changed/,
    );
    assert.equal(
      fs.readFileSync(path.join(moved, "record-transition.json"), "utf8"),
      "original transition bytes",
    );
    assert.equal(
      fs.readFileSync(receipt, "utf8"),
      scenario === "linked"
        ? "sibling transition bytes"
        : "foreign occupant bytes",
    );
  }
}

function linkDirectory(target: string, link: string): void {
  fs.symlinkSync(
    target,
    link,
    process.platform === "win32" ? "junction" : "dir",
  );
}
