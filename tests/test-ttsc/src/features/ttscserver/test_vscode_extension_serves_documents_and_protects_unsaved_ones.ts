import assert from "node:assert/strict";
import path from "node:path";

import { executeCommandIDPrefix } from "../../../../../packages/vscode/src/serverResolution";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredEditor } from "../../internal/AuthoredEditor";

const UNSAVED =
  "warning: ttsc plugin fixes and formatting use the saved project state. Save the file before running this command.";

/**
 * Verifies what the extension does for each event and command of the editor.
 *
 * A fix computed from the saved file and applied to an unsaved one destroys
 * what the user typed, so both command paths refuse unsaved documents before
 * the request and before the edit.
 *
 * 1. Activate without a project, then with two; compare the clients' options.
 * 2. Close, open and select documents, and change the workspace folders.
 * 3. Run the commands against each answer of the server and each target, also
 *    where the server is not running yet. Pass server commands through the
 *    middleware.
 * 4. Configure server paths, fail starts, restart and deactivate.
 *
 * @evidence contracts/testing.md#behavioral-verification The real extension factory runs on an in-memory editor; its messages, edits, requests, client options and client lifetimes are asserted in order.
 * @evidence contracts/testing.md#independent-expectations The messages and command names are the ones the package documents, the edits are authored protocol answers, and the expected servers follow from which authored projects install ttsc and have open documents.
 * @evidence contracts/testing.md#distinguishing-cases A saved, unsaved, foreign, untitled and unsupported document; removing a folder while its file is still the active editor; an answer that is empty, an edit, an edit of an unsaved file, a refused edit and a rejection; a target given as nothing, a path, a URI and an object; own and foreign server commands; an absolute, relative and missing server path; ready and failed starts, and a client that cannot be created.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no editor and no server. How long an unused server stays is owned by test_vscode_extension_keeps_what_a_short_visit_needs_again, the client library's own crash policy by test_vscode_expected_plugin_restarts_do_not_spend_crash_budget, and slow or stuck servers by test_vscode_client_registry_survives_stuck_and_failed_starts.
 */
export const test_vscode_extension_serves_documents_and_protects_unsaved_ones =
  async (): Promise<void> => {
    const root = AuthoredEditor.Uri.file(
      TestProject.physicalPath(TestProject.tmpdir("ttsc-vscode-extension-")),
    ).fsPath;
    const at = (...names: string[]): string => path.join(root, ...names);
    const installed = (name: string) => ({
      [`${name}/tsconfig.json`]: "{}",
      [`${name}/src/main.ts`]: "",
      [`${name}/src/other.ts`]: "",
      [`${name}/node_modules/ttsc/package.json`]:
        '{"bin":{"ttscserver":"server.js"}}',
      [`${name}/node_modules/ttsc/server.js`]: "",
    });
    TestProject.writeFiles(root, {
      ...installed("a"),
      ...installed("b"),
      "bare/tsconfig.json": "{}",
      "bare/main.ts": "",
    });
    const document = (
      location: string,
      languageId = "typescript",
    ): AuthoredEditor.Document => ({
      uri: AuthoredEditor.Uri.file(location),
      languageId,
      isDirty: false,
    });
    const editor = new AuthoredEditor();

    // 1. Activation.
    await editor.activate();
    assert.deepEqual(editor.take(), [
      "error: ttsc: could not resolve ttscserver from the active file or any workspace folder. Set ttsc.serverPath to an absolute path.",
    ]);
    assert.equal(editor.clients.length, 0);
    assert.ok(editor.undisposed.has("ttsc (trace)"));
    await editor.deactivate();
    assert.deepEqual([...editor.undisposed], []);

    const main = document(at("a", "src", "main.ts"));
    const other = document(at("a", "src", "other.ts"));
    const inB = document(at("b", "src", "main.ts"), "javascriptreact");
    editor.folders = [at("a"), at("b")];
    editor.documents = [main];
    editor.active = main;
    await editor.activate();
    assert.deepEqual(editor.take(), []);
    assert.deepEqual(editor.running(), ["ttsc (a)", "ttsc (b)"]);
    const { server, options } = editor.clients[0]!;
    const pattern = { base: at("a"), pattern: "**/*" };
    assert.deepEqual(
      (options.documentSelector as { pattern: object }[]).map((filter) => ({
        ...filter,
        pattern: { ...filter.pattern },
      })),
      ["typescript", "typescriptreact", "javascript", "javascriptreact"].map(
        (language) => ({ scheme: "file", language, pattern }),
      ),
    );
    assert.ok(options.synchronize?.fileEvents, "config files are watched");
    assert.equal(options.workspaceFolder?.uri.fsPath, at("a"));
    assert.equal(options.synchronize?.configurationSection, "ttsc");
    assert.equal(options.initializationFailedHandler?.(new Error()), false);
    const launch = server as { args: string[]; options: { cwd: string } };
    assert.equal(launch.options.cwd, at("a"));
    assert.ok(
      launch.args.some((argument) =>
        argument.includes(path.join("node_modules", "ttsc", "server.js")),
      ),
    );

    // 2. Open documents decide which servers run.
    const watched = "**/{tsconfig,jsconfig}*.json";
    editor.documents = [inB];
    editor.active = undefined;
    await editor.fire("close", main);
    assert.deepEqual(editor.take(), []);
    await editor.expire();
    assert.deepEqual(editor.take(), ["stop ttsc (a)", `unwatch a/${watched}`]);
    editor.active = inB;
    editor.discoveries.length = 0;
    for (const ignored of [
      document(at("a", "README.md"), "markdown"),
      { ...main, uri: AuthoredEditor.Uri.parse("untitled:one") },
    ]) {
      await editor.fire("open", ignored);
      await editor.fire("close", ignored);
    }
    assert.deepEqual(editor.discoveries, [], "an ignored file reads no disk");
    assert.deepEqual(editor.running(), ["ttsc (b)"]);
    editor.documents = [inB, main];
    await editor.fire("open", main);
    assert.deepEqual(editor.running(), ["ttsc (a)", "ttsc (b)"]);
    editor.documents = [];
    editor.active = main;
    await editor.fire("active", { document: main });
    await editor.expire();
    assert.deepEqual(editor.running(), ["ttsc (a)"]);
    editor.documents = [main];
    editor.active = main;
    editor.folders = [at("b")];
    editor.discoveries.splice(0);
    editor.take();
    await editor.fire("folders", {
      removed: [{ uri: AuthoredEditor.Uri.file(at("a")) }],
      added: [{ uri: AuthoredEditor.Uri.file(at("b")) }],
    });
    assert.deepEqual(editor.take(), ["stop ttsc (a)", `unwatch a/${watched}`]);
    assert.deepEqual(editor.running(), ["ttsc (b)"], "an added folder alone");
    assert.deepEqual(
      editor.discoveries.splice(0),
      ["b"],
      "removing a folder must not rediscover or resurrect its active document",
    );
    editor.folders = [at("a"), at("b")];
    editor.documents = [main, other];
    editor.active = main;
    await editor.fire("open", main);
    await editor.expire();
    assert.deepEqual(editor.running(), ["ttsc (a)"]);
    editor.take();

    // 3. Commands of the palette.
    const client = editor.clients.find((value) => value.state === "running")!;
    client.notifications.get("ttsc/pluginSelectionChanged")!();
    assert.equal(client.expectedRestarts, 1);
    const changes = (target: AuthoredEditor.Document) => ({
      changes: {
        [target.uri.toString()]: [
          {
            range: {
              start: { line: 1, character: 2 },
              end: { line: 3, character: 4 },
            },
            newText: "fixed",
          },
        ],
      },
    });
    const run = async (
      expected: string[],
      prepare: () => void = () => {},
      target: unknown = undefined,
      command = "ttsc.lint.fixAll",
    ): Promise<unknown[]> => {
      prepare();
      await editor.command(command, target);
      assert.deepEqual(editor.take(), expected);
      main.isDirty = other.isDirty = false;
      editor.applies = true;
      return client.requests.splice(0);
    };
    const requested = (command: string) => [
      [
        "workspace/executeCommand",
        { command, arguments: [main.uri.toString()] },
      ],
    ];
    const applied = 'edit main.ts 0:0:0:0 "fixed"';
    for (const target of [
      undefined,
      main.uri,
      main.uri.fsPath,
      main.uri.toString(),
    ])
      assert.deepEqual(
        await run(
          [applied],
          () => (editor.answer = async () => changes(main)),
          target,
          "ttsc.format.document",
        ),
        requested("ttsc.format.document"),
      );
    assert.deepEqual(
      await run([UNSAVED], () => (main.isDirty = true)),
      [],
      "an unsaved file asks no server",
    );
    for (const [expected, prepare] of [
      [
        [
          applied,
          "warning: ttsc command ttsc.lint.fixAll could not apply the returned edits.",
        ],
        () => (editor.applies = false),
      ],
      [
        [UNSAVED],
        () =>
          (editor.answer = async () => {
            main.isDirty = true;
            return changes(main);
          }),
      ],
      [
        [UNSAVED],
        () => {
          other.isDirty = true;
          editor.answer = async () => changes(other);
        },
      ],
      [[], () => (editor.answer = async () => null)],
      [
        ["error: ttsc command ttsc.lint.fixAll failed: Error: no answer"],
        () =>
          (editor.answer = async () => {
            throw new Error("no answer");
          }),
      ],
    ] as [string[], () => void][])
      assert.deepEqual(
        await run(expected, prepare),
        requested("ttsc.lint.fixAll"),
      );
    for (const target of [at("bare", "main.ts"), "untitled:one"])
      assert.deepEqual(
        await run(
          ["warning: ttsc language server is not running for this file."],
          undefined,
          target,
        ),
        [],
      );

    // A command starts the server of its file, and one failure is told once.
    editor.answer = async () => null;
    for (const [expected, creates, starts] of [
      [
        [
          `unwatch b/${watched}`,
          "error: ttsc: language server planning failed: Error: no client",
          "warning: ttsc language server is not running for this file.",
        ],
        false,
        true,
      ],
      [
        [
          `unwatch b/${watched}`,
          `error: ttsc: the language server for ${at("b")} did not start: Error: no compiler. See the ttsc output, then run "ttsc: Restart language server".`,
        ],
        true,
        false,
      ],
      [[], true, true],
    ] as [string[], boolean, boolean][]) {
      Object.assign(editor, { creates, starts });
      await run(expected, undefined, inB.uri);
    }
    assert.deepEqual(editor.clients.at(-1)!.requests, [
      [
        "workspace/executeCommand",
        { command: "ttsc.lint.fixAll", arguments: [inB.uri.toString()] },
      ],
    ]);

    // A command that raced with a queued open event reuses the now-active
    // client inside ensureClientForUri without spawning a duplicate.
    await editor.fire("close", inB);
    await editor.expire();
    editor.take();
    const beforeRace = editor.clients.length;
    editor.documents = [main, other, inB];
    const openQueued = editor.fire("open", inB);
    const cmdQueued = editor.command("ttsc.lint.fixAll", inB.uri);
    await Promise.all([openQueued, cmdQueued]);
    assert.equal(
      editor.clients.length,
      beforeRace + 1,
      "racing open + direct command must reuse the active client once",
    );

    // Commands that the editor sends for code actions.
    const middleware = client.options.middleware!.executeCommand!;
    const own = `${executeCommandIDPrefix(at("a"))}ttsc.lint.fix`;
    // A server encodes other characters than the editor: no colon, which only
    // Windows paths have, and here a letter that needs no encoding.
    const spelled = main.uri
      .toString()
      .replace("%3A", ":")
      .replace(/main\.ts$/, "%6Dain.ts");
    const send = async (
      command: string,
      result: unknown,
      during: () => void = () => {},
    ): Promise<[unknown, number]> => {
      let sent = 0;
      const answer = await middleware(command, [spelled], async () => {
        sent++;
        during();
        return result;
      });
      return [answer, sent];
    };
    const edit = changes(main);
    assert.deepEqual(await send(own, edit), [edit, 1]);
    assert.deepEqual(editor.take(), ['edit main.ts 1:2:3:4 "fixed"']);
    editor.applies = false;
    await send(own, edit);
    assert.deepEqual(editor.take(), [
      'edit main.ts 1:2:3:4 "fixed"',
      `warning: ttsc command ${own} could not apply the returned edits.`,
    ]);
    editor.applies = true;
    assert.deepEqual(await send("other.command", edit), [edit, 1]);
    assert.deepEqual(await send(own, null), [null, 1]);
    assert.deepEqual(editor.take(), [], "only own edits are applied");
    assert.deepEqual(await send(own, edit, () => (main.isDirty = true)), [
      edit,
      1,
    ]);
    assert.deepEqual(editor.take(), [UNSAVED]);
    assert.deepEqual(await send(own, edit), [null, 0]);
    assert.deepEqual(editor.take(), [UNSAVED]);
    assert.deepEqual(await send("other.command", edit), [edit, 1]);
    main.isDirty = false;
    // The edit of a saved file is refused too when the target was changed.
    await send(own, changes(other), () => (main.isDirty = true));
    assert.deepEqual(editor.take(), [UNSAVED]);
    main.isDirty = false;
    other.isDirty = true;
    await send(own, changes(other));
    assert.deepEqual(editor.take(), [UNSAVED]);
    other.isDirty = false;

    // 4. Configuration, failure and the end.
    const configure = (name: string) =>
      editor.fire("configuration", {
        affectsConfiguration: (section: string) => section === name,
      });
    const created = editor.clients.length;
    await configure("ttsc.trace");
    assert.equal(editor.clients.length, created);
    editor.serverPaths.set(at("a"), at("custom.js"));
    editor.serverPaths.set(at("b"), "relative.js");
    for (const change of ["the first change", "a later change"]) {
      await configure("ttsc.serverPath");
      assert.deepEqual(
        editor.take().filter((line) => line.startsWith("warning")),
        [
          "warning: ttsc.serverPath must be an absolute path; ignoring relative.js.",
        ],
        `${change} tells once what is ignored`,
      );
    }
    assert.deepEqual(editor.running(), ["ttsc (a)", "ttsc (b)"]);
    const argumentsOf = (name: string): string =>
      (
        editor.clients.findLast((value) => value.name === name)!.server as {
          args: string[];
        }
      ).args.join(" ");
    assert.ok(argumentsOf("ttsc (a)").includes(at("custom.js")));
    assert.ok(argumentsOf("ttsc (b)").includes("server.js"));

    const spoken = (): string[] =>
      editor.take().filter((line) => /^(info|warning|error)/.test(line));
    await editor.command("ttsc.server.restart");
    assert.deepEqual(spoken(), ["info: ttsc: language server restarted."]);
    editor.starts = false;
    await editor.command("ttsc.server.restart");
    assert.deepEqual(
      spoken(),
      ["a", "b"].map(
        (name) =>
          `error: ttsc: the language server for ${at(name)} did not start: Error: no compiler. See the ttsc output, then run "ttsc: Restart language server".`,
      ),
    );
    const failed = editor.clients.length;
    await editor.fire("open", main);
    assert.equal(editor.clients.length, failed, "a failure waits for the user");
    editor.starts = true;
    editor.folders = [];
    editor.documents = [];
    editor.active = undefined;
    await editor.command("ttsc.server.restart");
    assert.deepEqual(spoken(), [
      "warning: ttsc: language server is not running for any open file.",
    ]);

    editor.documents = [main];
    editor.active = main;
    await editor.command("ttsc.server.restart");
    assert.deepEqual(editor.running(), ["ttsc (a)"]);
    editor.take();
    await editor.deactivate();
    assert.deepEqual(editor.take(), ["stop ttsc (a)", `unwatch a/${watched}`]);
    assert.deepEqual([...editor.undisposed], []);
    await editor.fire("open", main);
    assert.deepEqual(editor.running(), []);
  };
