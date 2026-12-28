import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { captureExternalInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/captureExternalInputSnapshot";
import { TestProject } from "../../../../utils/src/TestProject";
import { createModuleDeliveryFixture } from "../../internal/transform-project-cache/createModuleDeliveryFixture";

/**
 * Verifies an outside input behind a link counts as changed when the link leads
 * to another folder, although both files have the same bytes.
 *
 * A module resolves its own imports from the place where its file lies, so the
 * same text can mean another program there.
 *
 * 1. Record a declaration that every module imports through a linked folder.
 * 2. Lead the link to a second folder with an equal file, and capture again.
 *
 * @evidence contracts/testing.md#behavioral-verification captureExternalInputSnapshot compares a real linked file with the address and the content that the answer records.
 * @evidence contracts/testing.md#independent-expectations Node shows another address and an equal hash after the change, so the address is the only fact that can refuse it.
 * @evidence contracts/testing.md#distinguishing-cases The link as it was recorded against the link to an equal copy.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project with a directory link, which every system lets a user make.
 */
export function test_a_link_led_elsewhere_is_another_input_with_equal_content(): void {
  const fixture = createModuleDeliveryFixture();
  const name = "node_modules/linked/index.d.ts";
  const file = fixture.at(name);
  const text = "export declare const linked: number;\n";
  TestProject.writeFiles(fixture.root, {
    "node_modules/first/index.d.ts": text,
    "node_modules/second/index.d.ts": text,
  });
  const lead = (target: string): void =>
    fs.symlinkSync(
      fixture.at(`node_modules/${target}`),
      path.dirname(file),
      process.platform === "win32" ? "junction" : "dir",
    );
  try {
    lead("first");
    const recorded = {
      address: fs.realpathSync.native(file),
      hash: fixture.digest(file),
    };
    const cached = fixture.observe({
      graph: {
        configs: [],
        edges: Object.fromEntries(
          fixture.names.map((module) => [module, [name]]),
        ),
        globals: [],
        inputHashes: { [name]: recorded.hash },
        inputRealpaths: { [name]: recorded.address },
      },
    });
    assert.equal(
      captureExternalInputSnapshot(cached, [file], undefined).complete,
      true,
    );

    fs.unlinkSync(path.dirname(file));
    lead("second");
    assert.notEqual(fs.realpathSync.native(file), recorded.address);
    assert.equal(fixture.digest(file), recorded.hash);
    const { complete, failures } = captureExternalInputSnapshot(
      cached,
      [file],
      undefined,
    );
    assert.equal(complete, false, "equal content is not the same file");
    assert.deepEqual(
      failures.entries.map((entry) => ({
        domain: entry.domain,
        kind: entry.kind,
        path: entry.path,
      })),
      [{ domain: "external", kind: "graph-realpath-changed", path: file }],
    );
  } finally {
    fixture.dispose();
  }
}
