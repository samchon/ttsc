import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { executeCommandIDPrefix } from "../../../../../packages/vscode/src/serverResolution";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredEditor } from "../../internal/AuthoredEditor";

/**
 * Verifies the extension keeps working for targets that no project owns.
 *
 * An editor can open a folder and a link to it, close a virtual folder, run a
 * command without a file, and send a command argument that is no file. None of
 * these may start a second server, raise an error or hide a failed stop.
 *
 * 1. Without a server, close a virtual folder and open a project beside a link to
 *    it. Require one server and one discovery.
 * 2. Run a command while no file is shown, and send arguments that are no file or
 *    cannot be decoded, also for an unsaved document without a file.
 * 3. Leave the project under the editor's own clock, then deactivate while no
 *    server ends. Require a line for each one and nothing left behind.
 *
 * @evidence contracts/testing.md#behavioral-verification The real extension factory runs on an in-memory editor. Its discoveries, clients, requests, messages and disposals are asserted after each event.
 * @evidence contracts/testing.md#independent-expectations One server per physical project, the message about unsaved files and the trace of a failed stop are what the package documents.
 * @evidence contracts/testing.md#distinguishing-cases A folder against a link to it, a virtual against a real folder, an unsaved document without a file against an undecodable address, and a refused against an ordinary stop.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no editor and no server. The only timer is the one that deactivation cancels. Commands with an ordinary target are owned by test_vscode_extension_serves_documents_and_protects_unsaved_ones.
 */
export const test_vscode_extension_accepts_repeated_foreign_and_absent_targets =
  async (): Promise<void> => {
    const root = AuthoredEditor.Uri.file(
      TestProject.physicalPath(TestProject.tmpdir("ttsc-vscode-targets-")),
    ).fsPath;
    const at = (...names: string[]): string => path.join(root, ...names);
    TestProject.writeFiles(root, {
      "a/tsconfig.json": "{}",
      "b/tsconfig.json": "{}",
      "b/main.ts": "",
      "node_modules/ttsc/package.json": '{"bin":{"ttscserver":"server.js"}}',
      "node_modules/ttsc/server.js": "",
    });
    fs.symlinkSync(at("a"), at("alias"), "junction");
    const editor = new AuthoredEditor("editor");

    // 1. The folders.
    await editor.activate();
    editor.take();
    editor.discoveries.length = 0;
    editor.folders = [at("a"), at("alias")];
    await editor.fire("folders", {
      removed: [{ uri: AuthoredEditor.Uri.parse("untitled:folder") }],
      added: editor.folders.map((folder) => ({
        uri: AuthoredEditor.Uri.file(folder),
      })),
    });
    assert.deepEqual(editor.running(), ["ttsc (a)"]);
    assert.deepEqual(editor.discoveries, ["a"], "a link is the same project");

    // 2. The commands.
    await editor.command("ttsc.lint.fixAll");
    const client = editor.clients[0]!;
    assert.deepEqual(client.requests, []);
    const send = async (argument: string): Promise<[unknown, number]> => {
      let sent = 0;
      const answer = await client.options.middleware!.executeCommand!(
        `${executeCommandIDPrefix(at("a"))}ttsc.lint.fix`,
        [argument],
        async () => {
          sent++;
          return "answer";
        },
      );
      return [answer, sent];
    };
    assert.deepEqual(await send("untitled:one"), ["answer", 1]);
    assert.deepEqual(await send("file:///%zz"), ["answer", 1]);
    assert.deepEqual(editor.take(), []);
    editor.documents = [
      {
        uri: AuthoredEditor.Uri.parse("untitled:one"),
        languageId: "typescript",
        isDirty: true,
      },
    ];
    assert.deepEqual(await send("untitled:one"), [null, 0]);
    assert.deepEqual(editor.take(), [
      "warning: ttsc plugin fixes and formatting use the saved project state. Save the file before running this command.",
    ]);

    // 3. The end.
    const shown = {
      uri: AuthoredEditor.Uri.file(at("b", "main.ts")),
      languageId: "typescript",
      isDirty: false,
    };
    editor.documents = [shown];
    editor.active = shown;
    await editor.fire("active", { document: shown });
    assert.deepEqual(editor.running(), ["ttsc (a)", "ttsc (b)"]);
    assert.deepEqual(editor.take(), []);
    editor.stops = false;
    await editor.deactivate();
    assert.deepEqual(
      editor.take().sort(),
      ["a", "b"]
        .flatMap((name) => [
          `trace: ttsc: failed to stop the language server for ${at(name)}: Error: no end`,
          `unwatch ${name}/**/{tsconfig,jsconfig}*.json`,
        ])
        .sort(),
    );
    assert.deepEqual([...editor.undisposed], []);
  };
