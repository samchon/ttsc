import assert from "node:assert/strict";
import { SourceMap, createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";

import { CommonJsRuntimeSource } from "../../../../packages/ttsc/src/launcher/internal/runtime/CommonJsRuntimeSource";

/**
 * Verifies owned CommonJS adaptation preserves binding, directive and map
 * semantics.
 *
 * A prefix can silently remove strict mode or move stack columns. The function
 * must also preserve native cache identity without advertising extensions
 * globally.
 *
 * 1. Evaluate strict, sloppy, escaped-directive, hashbang and hoisted-binding
 *    bodies.
 * 2. Compare shared registry/cache identity with the unchanged original require.
 * 3. Ask which texts can notice the owned require at all.
 * 4. Decode a shifted compiler map and verify its original source coordinates.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls CommonJsRuntimeSource.prepare and executes adapted bodies, verifying strictness, user bindings, owned require metadata and decoded source-map positions.
 * @evidence contracts/testing.md#independent-expectations Literal strict/sloppy return values and SourceMap original coordinates establish expected behavior; the unchanged native require extension table is snapshotted before adaptation.
 * @evidence contracts/testing.md#distinguishing-cases Texts whose shape decides stand beside those only a parse decides: directives without a semicolon, a comment inside a declaration, a map comment inside a literal. A custom directive before and after "use strict", an escaped `use\x20strict` (not a directive, so sloppy), a hashbang before a strict body, a hashbang-only file, four hashbang line terminators (CR, CRLF, U+2028, U+2029), a top-level return, a hoisted `function require`, a parameter named `require`, and map entries at the first column, the adjacent column and the next line distinguish semantic preservation from a bootstrap that changes strictness, line layout or a user's own binding.
 * @evidence contracts/testing.md#execution-ownership Executes authored source adaptation, Node VM and source-map decoding in one unit process without native compilation; the adapted function shares Node's registry and its contents must remain unchanged.
 */
export function test_commonjs_runtime_source_preserves_bindings_and_locations(): void {
  const native = createRequire(import.meta.url);
  const extensions = { ...native.extensions };
  const filename = path.resolve("owned-commonjs-test.cjs");
  const evaluate = (source: string): unknown => {
    let prepared = CommonJsRuntimeSource.prepare(source, filename);
    if (prepared.startsWith("#!")) {
      const newline = /\r\n|[\r\n\u2028\u2029]/.exec(prepared);
      prepared =
        newline === null
          ? ""
          : prepared.slice(newline.index + newline[0].length);
    }
    const body = vm.runInThisContext(
      `(function(exports,require,module,__filename,__dirname){${prepared}\n})`,
      { filename },
    );
    const module = { exports: {} };
    body.call(
      module.exports,
      module.exports,
      native,
      module,
      filename,
      path.dirname(filename),
    );
    return module.exports;
  };
  assert.equal(
    evaluate(
      '"custom";"use strict";module.exports=(function(){return this;})();',
    ),
    undefined,
  );
  assert.equal(
    evaluate(
      '"use strict";"custom";module.exports=(function(){return this;})();',
    ),
    undefined,
  );
  assert.equal(
    evaluate(
      '"custom";module.exports=(function(){return this===globalThis;})();',
    ),
    true,
  );
  assert.equal(
    evaluate(
      '"use\\x20strict";module.exports=(function(){return this===globalThis;})();',
    ),
    true,
  );
  assert.equal(
    evaluate(
      '#!/usr/bin/env node\n"use strict";module.exports=(function(){return this;})();',
    ),
    undefined,
  );
  assert.deepEqual(evaluate("#!/usr/bin/env node"), {});
  for (const separator of ["\r", "\r\n", "\u2028", "\u2029"])
    assert.equal(
      evaluate(
        "#!/usr/bin/env node" +
          separator +
          '"use strict";module.exports=(function(){return this;})();',
      ),
      undefined,
    );
  // A directive without a semicolon ends where another statement begins.
  const receiver = "module.exports=(function(){return this===globalThis;})()";
  for (const [prologue, sloppy] of [
    ['"use strict"\n', false],
    ['"use strict"\n"custom"\n', false],
    ['"use strict"\nvar other;', false],
    ['"use strict"\n+"";', true],
    ['"use strict"\nin {};', true],
    ['"use strict"\ninstanceof Object;', true],
    ['"custom"\ntypeof "use strict";', true],
  ] as const)
    assert.equal(evaluate(prologue + receiver), sloppy, prologue);
  assert.equal(evaluate("module.exports=7;return;"), 7);
  for (const declaration of [
    "function require(){return 73;}",
    "function/* own */require(){return 73;}",
    "function// own\nrequire(){return 73;}",
  ])
    assert.equal(evaluate(`${declaration}module.exports=require();`), 73);
  assert.equal(
    evaluate(
      "function* require(){yield 73;}module.exports=require().next().value;",
    ),
    73,
  );
  // The operator behind the string asks for a parse. Text the parser refuses is
  // Node's to run or to report.
  const unknown = '"text" + require.resolve(;';
  assert.equal(CommonJsRuntimeSource.prepare(unknown, filename), unknown);
  assert.equal(
    evaluate("module.exports=(function(require){return require;})(19);"),
    19,
  );
  assert.deepEqual(
    evaluate(
      'module.exports=[require.extensions===require("node:module").createRequire(__filename).extensions,require.cache===require("node:module").createRequire(__filename).cache,require.resolve("node:fs")];',
    ),
    [true, true, "node:fs"],
  );
  assert.deepEqual({ ...native.extensions }, extensions);

  // Only a module that can ask for `resolve` or the module API is adapted.
  for (const [observes, text] of [
    [false, 'const a = require("./a"); require ( "b" ).resolve();'],
    [false, "require('modules'); require('node:fs')"],
    [false, "if (require.main === module) delete require.cache[id];"],
    [false, 'require . extensions[".ts"]; typeof require'],
    [false, "// these modules require another one"],
    [false, "retrieval(1); arguments[0]; required.resolve();"],
    [true, 'require.resolve("./a")'],
    [true, 'require["resolve"]("./a")'],
    [true, 'require("a"); load(require);'],
    [true, "const load = require\nload.resolve(id)"],
    [true, "require(name)"],
    [true, 'require("a" + "b")'],
    [true, 'require("module")'],
    [true, "require('module')"],
    [true, 'require("node:module")'],
    [true, "require('node:module')"],
    [true, 'require("mod\\u0075le")'],
    [true, '"resolve" in require'],
    [true, "require in table"],
    [true, "with (require) resolve(id)"],
    [true, "eval (text)"],
    [true, "arguments [ 1 ].resolve(id)"],
    [true, "(function (e, r) {}).apply(this, arguments)"],
    [true, "arguments[index]"],
    [true, '"use strict"\n+arguments[1]'],
    [true, '"use strict"\nin f(arguments)'],
    [true, '"use strict"\ninstanceof f(arguments)'],
    [false, '"use strict"\ninform(arguments)'],
    [false, "arguments.length; arguments[2]; arguments[ 10 ]"],
    [false, '/* own */\n"use strict";\nf(arguments)'],
    [false, "#!/usr/bin/env node\n'use strict'\nf(arguments)"],
    [false, "typeof require === 'function'; f(typeof require)"],
    [true, 'typeof require.resolve("./x")'],
    [true, 'typeof require\n["resolve"]("./x")'],
    [true, 'typeof require/**/.resolve("./x")'],
    [true, 'typeof require?.resolve("./x")'],
    [true, "typeof require(name)"],
    [false, 'typeof require("./x")'],
  ] as const)
    assert.equal(CommonJsRuntimeSource.observable(text), observes, text);

  const original = {
    version: 3,
    names: [],
    sources: ["original.ts"],
    mappings: "AAAA,CAAC;AACA",
  };
  const source =
    "module.exports=1;\n//# sourceMappingURL=data:application/json;base64," +
    Buffer.from(JSON.stringify(original)).toString("base64");
  const prepared = CommonJsRuntimeSource.prepare(source, filename);
  const marker = "//# sourceMappingURL=data:application/json;base64,";
  assert.equal(prepared.split(marker).length, 2, "the map is replaced");
  // Another directive in a block comment behind it hides none.
  assert.equal(
    CommonJsRuntimeSource.prepare(
      `${source}\n/*\n//# sourceMappingURL=old.map\n*/`,
      filename,
    ).split(marker).length,
    2,
  );
  // A map comment before more code is no map of the module, also to the parse
  // that the comment inside the declaration asks for.
  for (const lead of ["", "function/* own */named(){}\n"])
    assert.equal(
      CommonJsRuntimeSource.prepare(
        `${lead}${source}\nmodule.exports=2;`,
        filename,
      ).split(marker).length,
      3,
      lead,
    );
  // The same text inside a literal or a block comment is no map, however well
  // it decodes.
  const data = source.slice(source.indexOf(marker));
  for (const [text, value] of [
    [`module.exports="${data}"`, data],
    [`module.exports=\`\n${data}\``, `\n${data}`],
    [`module.exports="\\\n${data}"`, data],
    [`module.exports=1;/*\n${data}*/`, 1],
    [`module.exports=2;${data}`, 2],
  ] as const)
    assert.equal(evaluate(text), value);
  const payload = JSON.parse(
    Buffer.from(
      prepared.slice(prepared.lastIndexOf(marker) + marker.length),
      "base64",
    ).toString("utf8"),
  );
  const map = new SourceMap(payload);
  const column = prepared.indexOf("module.exports=1;");
  const first = map.findEntry(0, column);
  const second = map.findEntry(0, column + 1);
  const nextLine = map.findEntry(1, 0);
  assert.ok(
    "originalColumn" in first,
    "first emitted column must have a source mapping",
  );
  assert.ok(
    "originalColumn" in second,
    "adjacent emitted column must have a source mapping",
  );
  assert.ok(
    "originalLine" in nextLine,
    "next emitted line must have a source mapping",
  );
  assert.equal(first.originalColumn, 0);
  assert.equal(second.originalColumn, 1);
  assert.equal(nextLine.originalLine, 1);
}
