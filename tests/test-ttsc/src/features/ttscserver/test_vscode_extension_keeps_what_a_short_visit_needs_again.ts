import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredEditor } from "../../internal/AuthoredEditor";

/**
 * Verifies a look into another project and back costs neither a second server
 * start nor a second discovery of every open project.
 *
 * A preview tab closes its document as soon as it shows the next file. The
 * server of the project then stopped, and the way back loaded its whole Program
 * again. Every switch also read the project of each open directory from disk.
 *
 * 1. Leave a project, return in time, and let the time of the other one pass.
 *    Leave two projects, then open one inside a project that is in use.
 * 2. Switch between open documents and count the discoveries.
 * 3. Add a project on disk and switch to it, restart, then change the launcher,
 *    its version and the config of a project alone.
 * 4. Upgrade ttsc while a project is unused and while it is in use.
 *
 * @evidence contracts/testing.md#behavioral-verification The real extension factory runs on an in-memory editor and clock. The clients it created and stopped and the discoveries that read the disk are asserted after each event.
 * @evidence contracts/testing.md#independent-expectations One unused server for five minutes is the documented limit, and the discoveries follow from which authored directory is active or changed.
 * @evidence contracts/testing.md#distinguishing-cases A return in time against an expired absence, one against two unused projects, and a separate against an overlapping root; a known, a new and a changed directory, no active document and a restart; an unused against a used server of a replaced version.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no editor and no server and waits for no time. What each event does with one plan is owned by test_vscode_extension_serves_documents_and_protects_unsaved_ones.
 */
export const test_vscode_extension_keeps_what_a_short_visit_needs_again =
  async (): Promise<void> => {
    const root = AuthoredEditor.Uri.file(
      TestProject.physicalPath(TestProject.tmpdir("ttsc-vscode-visit-")),
    ).fsPath;
    TestProject.writeFiles(root, {
      ...Object.fromEntries(
        ["a", "a/inner", "b", "c"].flatMap((name) => [
          [`${name}/tsconfig.json`, "{}"],
          [`${name}/src/main.ts`, ""],
        ]),
      ),
      "a/lib/other.ts": "",
      "node_modules/ttsc/package.json": '{"bin":{"ttscserver":"server.js"}}',
      "node_modules/ttsc/server.js": "",
    });
    const document = (...names: string[]): AuthoredEditor.Document => ({
      uri: AuthoredEditor.Uri.file(path.join(root, ...names)),
      languageId: "typescript",
      isDirty: false,
    });
    const a = document("a", "src", "main.ts");
    const b = document("b", "src", "main.ts");
    const c = document("c", "src", "main.ts");
    const stopped = (name: string): string[] => [
      `stop ttsc (${name})`,
      `unwatch ${name}/**/{tsconfig,jsconfig}*.json`,
    ];

    // 1. One preview tab shows one document after another.
    const editor = new AuthoredEditor();
    const preview = async (shown: AuthoredEditor.Document): Promise<void> => {
      editor.documents = [shown];
      editor.active = shown;
      await editor.fire("active", { document: shown });
    };
    editor.documents = [a];
    editor.active = a;
    await editor.activate();
    await preview(b);
    assert.deepEqual([...editor.timers.values()], [300_000]);
    await preview(a);
    assert.deepEqual(editor.running(), ["ttsc (a)", "ttsc (b)"]);
    assert.equal(editor.clients.length, 2, "the first server serves again");
    await editor.expire();
    assert.deepEqual(editor.take(), stopped("b"));

    // Only the project left last stays, and never beside an overlapping one.
    await preview(b);
    await preview(c);
    assert.deepEqual(editor.take(), stopped("a"));
    assert.deepEqual(editor.running(), ["ttsc (b)", "ttsc (c)"]);
    await preview(a);
    assert.deepEqual(editor.take(), stopped("b"));
    await preview(document("a", "inner", "src", "main.ts"));
    assert.deepEqual(editor.take(), stopped("a"));
    assert.deepEqual(editor.running(), ["ttsc (c)", "ttsc (inner)"]);
    // With both open, the shown document decides which of the two runs.
    editor.documents = [...editor.documents, a];
    editor.active = a;
    await editor.fire("active", { document: a });
    assert.deepEqual(editor.take(), stopped("inner"));
    assert.deepEqual(editor.running(), ["ttsc (a)", "ttsc (c)"]);
    await editor.deactivate();
    assert.deepEqual(editor.running(), []);
    assert.equal(editor.timers.size, 0);

    // 2. A switch reads the project of the document it shows.
    const tabs = new AuthoredEditor();
    tabs.documents = [a, b, c];
    tabs.active = a;
    await tabs.activate();
    const discoveries = async (
      shown: AuthoredEditor.Document | undefined,
    ): Promise<string[]> => {
      tabs.discoveries.length = 0;
      tabs.active = shown;
      await tabs.fire("active", shown && { document: shown });
      return [...tabs.discoveries];
    };
    assert.deepEqual(await discoveries(b), ["b"]);
    assert.deepEqual(await discoveries(undefined), []);
    assert.deepEqual(await discoveries(a), ["a"]);
    const added = document("a", "lib", "other.ts");
    tabs.documents = [a, b, c, added];
    assert.deepEqual(await discoveries(added), ["a"], "a new directory");
    assert.deepEqual(tabs.running(), ["ttsc (a)", "ttsc (b)", "ttsc (c)"]);
    assert.equal(tabs.clients.length, 3);

    // 3. A different answer shows that the disk changed.
    tabs.documents = [a, b, c];
    TestProject.writeFiles(root, { "c/src/tsconfig.json": "{}" });
    assert.deepEqual(await discoveries(c), ["src", "a", "b"]);
    assert.deepEqual(tabs.running(), ["ttsc (a)", "ttsc (b)", "ttsc (src)"]);
    tabs.discoveries.length = 0;
    await tabs.command("ttsc.server.restart");
    assert.deepEqual(tabs.discoveries, ["src", "src", "a", "b"]);
    const nested = (manifest: object): void =>
      TestProject.writeFiles(root, {
        "b/node_modules/ttsc/package.json": JSON.stringify({
          ...manifest,
          bin: { ttscserver: "server.js" },
        }),
        "b/node_modules/ttsc/server.js": "",
      });
    for (const [part, change] of [
      ["launcher", () => nested({})],
      ["version", () => nested({ version: "2.0.0" })],
      [
        "config",
        () =>
          fs.renameSync(
            path.join(root, "b", "tsconfig.json"),
            path.join(root, "b", "tsconfig.app.json"),
          ),
      ],
    ] as const) {
      change();
      assert.deepEqual(await discoveries(b), ["b", "a", "src"], part);
      assert.deepEqual(await discoveries(b), ["b"], `${part} is known now`);
    }
    await tabs.deactivate();

    // 4. The path of the launcher stays, so only its version tells the upgrade.
    const upgraded = new AuthoredEditor();
    const show = async (shown: AuthoredEditor.Document): Promise<string[]> => {
      upgraded.documents = [shown];
      upgraded.active = shown;
      await upgraded.fire("active", { document: shown });
      return upgraded.take();
    };
    const install = (version: string): void =>
      TestProject.writeFiles(root, {
        "node_modules/ttsc/package.json": JSON.stringify({
          version,
          bin: { ttscserver: "server.js" },
        }),
      });
    upgraded.documents = [a];
    upgraded.active = a;
    await upgraded.activate();
    assert.deepEqual(await show(b), []);
    install("2.0.0");
    assert.deepEqual(await show(a), stopped("a"));
    assert.deepEqual(upgraded.running(), ["ttsc (a)", "ttsc (b)"]);
    assert.equal(upgraded.clients.length, 3);
    install("3.0.0");
    assert.deepEqual(await show(a), [], "a project in use keeps its server");
    assert.equal(upgraded.clients.length, 3);
    await upgraded.deactivate();

    // 5. A newly selected config replaces an unused server and unblocks a failed start.
    const configRoot = AuthoredEditor.Uri.file(
      TestProject.physicalPath(TestProject.tmpdir("ttsc-vscode-config-")),
    ).fsPath;
    TestProject.writeFiles(configRoot, {
      "js-unused/jsconfig.json": "{}",
      "js-unused/src/main.js": "",
      "js-failed/jsconfig.json": "{}",
      "js-failed/src/main.js": "",
      "other/tsconfig.json": "{}",
      "other/src/main.ts": "",
      "node_modules/ttsc/package.json": '{"bin":{"ttscserver":"server.js"}}',
      "node_modules/ttsc/server.js": "",
    });
    const configDoc = (
      languageId: string,
      ...names: string[]
    ): AuthoredEditor.Document => ({
      uri: AuthoredEditor.Uri.file(path.join(configRoot, ...names)),
      languageId,
      isDirty: false,
    });
    const jsUnused = configDoc("javascript", "js-unused", "src", "main.js");
    const jsFailed = configDoc("javascript", "js-failed", "src", "main.js");
    const other = configDoc("typescript", "other", "src", "main.ts");

    const reconfigured = new AuthoredEditor();
    const visit = async (
      shown: AuthoredEditor.Document,
    ): Promise<string[]> => {
      reconfigured.documents = [shown];
      reconfigured.active = shown;
      await reconfigured.fire("active", { document: shown });
      return reconfigured.take();
    };
    reconfigured.documents = [jsUnused];
    reconfigured.active = jsUnused;
    await reconfigured.activate();
    assert.equal(reconfigured.clients.length, 1);
    assert.deepEqual(await visit(other), []);
    TestProject.writeFiles(configRoot, { "js-unused/tsconfig.json": "{}" });
    assert.deepEqual(await visit(jsUnused), stopped("js-unused"));
    assert.equal(reconfigured.clients.length, 3);
    assert.deepEqual(reconfigured.running(), [
      "ttsc (js-unused)",
      "ttsc (other)",
    ]);
    await reconfigured.deactivate();

    const failed = new AuthoredEditor();
    failed.starts = false;
    failed.documents = [jsFailed];
    failed.active = jsFailed;
    await failed.activate();
    assert.equal(failed.clients.length, 1);
    assert.deepEqual(failed.running(), []);
    failed.documents = [other];
    failed.active = other;
    failed.starts = true;
    await failed.fire("active", { document: other });
    TestProject.writeFiles(configRoot, { "js-failed/tsconfig.json": "{}" });
    failed.documents = [jsFailed];
    failed.active = jsFailed;
    await failed.fire("active", { document: jsFailed });
    assert.equal(failed.clients.length, 3);
    assert.deepEqual(failed.running(), ["ttsc (js-failed)", "ttsc (other)"]);
    await failed.deactivate();
  };
