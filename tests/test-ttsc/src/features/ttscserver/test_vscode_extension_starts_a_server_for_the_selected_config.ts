import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredEditor } from "../../internal/AuthoredEditor";

/**
 * Verifies a project whose selected config changed gets a server for that
 * config.
 *
 * The config is an argument of the server. An unused server was reused by its
 * launcher alone, so a project that got its first `tsconfig.json` was served by
 * its `jsconfig.json` again. A start that failed with one config also blocked
 * the start with the other (#3611).
 *
 * 1. Leave a project with only a `jsconfig.json`, add a `tsconfig.json` and
 *    return.
 * 2. Remove the `tsconfig.json` while its server is in use.
 * 3. Let a JavaScript project's server fail and revisit it with the same config.
 *    Visit another project and return before adding a `tsconfig.json`.
 *
 * @evidence contracts/testing.md#behavioral-verification The real extension factory runs on an in-memory editor and authored files. The config arguments show which servers started. The running clients show whether the replacement succeeded and the other project kept its server.
 * @evidence contracts/testing.md#independent-expectations The expected config is the one that the authored directory holds under the documented priority of tsconfig.json.
 * @evidence contracts/testing.md#distinguishing-cases An unused, a used and a failed server meet a changed config, direct command dispatch hits an idle server whose config changed on disk, and the failed one also meets an unchanged config, which must not start again.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no editor and no server and waits for no time. Reuse with one config is owned by test_vscode_extension_keeps_what_a_short_visit_needs_again.
 */
export const test_vscode_extension_starts_a_server_for_the_selected_config =
  async (): Promise<void> => {
    const root = AuthoredEditor.Uri.file(
      TestProject.physicalPath(TestProject.tmpdir("ttsc-vscode-config-")),
    ).fsPath;
    TestProject.writeFiles(root, {
      "a/jsconfig.json": "{}",
      "a/src/main.ts": "",
      "b/tsconfig.json": "{}",
      "b/src/main.ts": "",
      "c/jsconfig.json": "{}",
      "c/src/main.js": "",
      "node_modules/ttsc/package.json": '{"bin":{"ttscserver":"server.js"}}',
      "node_modules/ttsc/server.js": "",
    });
    const show = async (
      editor: AuthoredEditor,
      name: "a" | "b" | "c",
    ): Promise<string[]> => {
      const javascript = name === "c";
      const shown: AuthoredEditor.Document = {
        uri: AuthoredEditor.Uri.file(
          path.join(root, name, "src", javascript ? "main.js" : "main.ts"),
        ),
        languageId: javascript ? "javascript" : "typescript",
        isDirty: false,
      };
      editor.documents = [shown];
      editor.active = shown;
      await editor.fire("active", { document: shown });
      return editor.take();
    };
    const configs = (editor: AuthoredEditor): string[] =>
      editor.clients.map((client) => {
        const { args } = client.server as { args: string[] };
        const config = args.find((value) => value.startsWith("--tsconfig="));
        return `${client.name} ${path.basename(config ?? "")}`;
      });

    // 1. The first server stays for the return, but serves another config.
    const editor = new AuthoredEditor();
    await editor.activate();
    editor.take();
    await show(editor, "a");
    await show(editor, "b");
    assert.deepEqual(editor.running(), ["ttsc (a)", "ttsc (b)"]);
    TestProject.writeFiles(root, { "a/tsconfig.json": "{}" });
    assert.deepEqual(
      await show(editor, "a"),
      ["stop ttsc (a)", "unwatch a/**/{tsconfig,jsconfig}*.json"],
      "an unused server of another config ends",
    );
    assert.deepEqual(configs(editor), [
      "ttsc (a) jsconfig.json",
      "ttsc (b) tsconfig.json",
      "ttsc (a) tsconfig.json",
    ]);
    assert.deepEqual(editor.running(), ["ttsc (a)", "ttsc (b)"]);

    // 2. As after an upgrade of ttsc.
    fs.rmSync(path.join(root, "a", "tsconfig.json"));
    assert.deepEqual(
      await show(editor, "a"),
      [],
      "a project in use keeps its server",
    );
    assert.equal(editor.clients.length, 3);

    // Direct command execution against an idle server also sees config changes:
    // a's idle server still runs tsconfig.json while disk now has only jsconfig.json.
    await show(editor, "b");
    editor.take();
    const aMain = AuthoredEditor.Uri.file(
      path.join(root, "a", "src", "main.ts"),
    );
    await editor.command("ttsc.lint.fixAll", aMain);
    assert.deepEqual(
      editor.take(),
      ["stop ttsc (a)", "unwatch a/**/{tsconfig,jsconfig}*.json"],
      "direct command replaces an idle server whose config changed",
    );
    assert.deepEqual(configs(editor), [
      "ttsc (a) jsconfig.json",
      "ttsc (b) tsconfig.json",
      "ttsc (a) tsconfig.json",
      "ttsc (a) jsconfig.json",
    ]);
    await editor.deactivate();

    // 3. A failure belongs to the config that the server was started with.
    const failing = new AuthoredEditor();
    await failing.activate();
    failing.starts = false;
    await show(failing, "c");
    assert.deepEqual(failing.running(), []);
    failing.starts = true;
    await show(failing, "c");
    assert.equal(failing.clients.length, 1, "the same start is not repeated");
    await show(failing, "b");
    assert.deepEqual(failing.running(), ["ttsc (b)"]);
    await show(failing, "c");
    assert.equal(
      failing.clients.length,
      2,
      "another project's success does not clear the failure",
    );
    TestProject.writeFiles(root, { "c/tsconfig.json": "{}" });
    await show(failing, "c");
    assert.deepEqual(configs(failing), [
      "ttsc (c) jsconfig.json",
      "ttsc (b) tsconfig.json",
      "ttsc (c) tsconfig.json",
    ]);
    assert.deepEqual(failing.running(), ["ttsc (b)", "ttsc (c)"]);
    await failing.deactivate();
  };
