import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { pluginModuleReplaceDirectories } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginModuleReplaceDirectories";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies local Go replacement selection refuses a raw target before copy.
 *
 * 1. Ask Go nothing without a manifest or a replacement, and report a manifest
 *    that cannot be read.
 * 2. Read a replacement naming a valid UTF-8 path, as Go reports it.
 * 3. Reject raw path bytes encoded in a Go quote before using the JSON spelling.
 * 4. On Linux, reject raw physical ancestry and differing absolute traversals.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the replacement reader the build uses before it hashes and materializes an external module, and asserts its selection and refusals.
 * @evidence contracts/testing.md#independent-expectations Native fixtures give the real replacement and the valid U+FFFD directory separate filesystem entries. Returned valid selection and exact refusal diagnostics derive from the authored paths.
 * @evidence contracts/testing.md#distinguishing-cases Literal, Unicode-escaped and UTF-8 byte-escaped replacement characters differ from invalid single bytes. Linux also checks raw linked ancestry, a missing literal absolute traversal and the cleaned relative spelling Go uses.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: `AuthoredGoTool` gives the JSON Go prints for each spelling, whose loss of raw bytes is what the reader has to notice in the manifest. The fixture owns its files.
 */
export function test_go_replacement_rejects_a_lossy_physical_target(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-raw-replacement-")),
  );
  const main = path.join(root, "main");
  const alias = path.join(root, "dependency-alias");
  const outside = path.join(root, "outside");
  const linked = path.join(root, "linked");
  const twin = path.join(root, "dependency-\ufffd");
  const raw = Buffer.concat([
    Buffer.from(`${root}/dependency-`),
    Buffer.from([0xff]),
  ]);
  const nativeMod = Buffer.concat([raw, Buffer.from("/go.mod")]);
  const dependency = "module example.com/dependency\n\ngo 1.25\n";
  try {
    fs.mkdirSync(main);
    fs.mkdirSync(twin);
    fs.writeFileSync(path.join(twin, "go.mod"), dependency);
    const env = { ...process.env, GOENV: "off", GOTOOLCHAIN: "local" };
    const tool = new AuthoredGoTool(path.join(root, "sdk"));
    const manifest = path.join(main, "go.mod");
    const select = () =>
      tool.run(() =>
        pluginModuleReplaceDirectories(
          main,
          env,
          tool.binary,
          undefined,
          undefined,
          undefined,
          root,
        ),
      );
    // Go is asked only about a manifest that can hold a replacement.
    assert.deepEqual(select(), [], "no manifest");
    fs.writeFileSync(manifest, "module example.com/main\n\ngo 1.25\n");
    assert.deepEqual(select(), [], "no replacement");
    assert.equal(tool.commands.length, 0);
    fs.rmSync(manifest);
    fs.mkdirSync(manifest);
    assert.throws(select, /EISDIR|EPERM|EACCES/);
    fs.rmdirSync(manifest);

    const read = (target: string) => {
      fs.writeFileSync(
        manifest,
        `module example.com/main\n\ngo 1.25\n\nreplace example.com/dependency => ${target}\n`,
      );
      // Go decodes every quoted spelling below to the replacement character.
      tool.reply = ({ args }) =>
        args[0] === "mod"
          ? {
              stdout: JSON.stringify({
                Module: { Path: "example.com/main" },
                Replace: [
                  {
                    Old: { Path: "example.com/dependency" },
                    New: {
                      Path: target.startsWith('"')
                        ? "../dependency-\ufffd"
                        : target,
                    },
                  },
                ],
              }),
            }
          : undefined;
      return select();
    };
    const selectedTwin = [
      {
        directory: twin,
        modulePath: "example.com/dependency",
        spelled: "../dependency-\ufffd",
      },
    ];
    assert.deepEqual(read("../dependency-\ufffd"), selectedTwin);
    for (const target of [
      String.raw`"../dependency-\uFFFD"`,
      String.raw`"../dependency-\xef\xbf\xbd"`,
      String.raw`"../dependency-\ufffd" // => "../unrelated-\xff"`,
    ])
      assert.deepEqual(read(target), selectedTwin);
    for (const target of [
      String.raw`"../dependency-\xff"`,
      String.raw`"../dependency-\377"`,
    ])
      assert.throws(() => read(target), {
        message: `ttsc: local Go replacement has no UTF-8 path in ${path.join(main, "go.mod")}`,
      });
    if (process.platform !== "linux") return;

    fs.mkdirSync(raw);
    fs.writeFileSync(nativeMod, dependency);
    fs.symlinkSync(raw, alias);
    assert.equal(
      fs.readFileSync(path.join(alias, "go.mod"), "utf8"),
      dependency,
    );
    for (const target of ["../dependency-alias", "../dependency-alias/missing"])
      assert.throws(() => read(target), {
        message: `ttsc: local Go replacement has no UTF-8 physical path: ${path.resolve(main, target)}`,
      });

    fs.mkdirSync(path.join(outside, "child"), { recursive: true });
    fs.symlinkSync(path.join(outside, "child"), linked);
    const traversal = `${linked}/../dependency-\ufffd`;
    assert.equal(fs.existsSync(traversal), false);
    assert.equal(fs.existsSync(path.resolve(traversal)), true);
    assert.throws(() => read(traversal), {
      message: `ttsc: local Go replacement has no consistent physical path: ${traversal}`,
    });
    const relative = "../linked/../dependency-\ufffd";
    assert.deepEqual(read(relative), [
      { ...selectedTwin[0], spelled: relative },
    ]);
  } finally {
    if (process.platform === "linux") {
      if (fs.existsSync(alias)) fs.unlinkSync(alias);
      if (fs.existsSync(nativeMod)) fs.unlinkSync(nativeMod);
      if (fs.existsSync(raw)) fs.rmdirSync(raw);
    }
    fs.rmSync(root, { recursive: true });
  }
}
