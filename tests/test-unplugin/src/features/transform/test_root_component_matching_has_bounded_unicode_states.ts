import assert from "node:assert/strict";

import type { ITtscProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/ITtscProjectMembershipPolicy";
import { compile } from "../../../../../packages/unplugin/src/core/tsconfig/compile";
import { matchesProjectRootFile } from "../../../../../packages/unplugin/src/core/tsconfig/matchesProjectRootFile";
import { matchesRootComponent } from "../../../../../packages/unplugin/src/core/tsconfig/matchesRootComponent";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies root wildcards merge equivalent searches and preserve Unicode
 * policy.
 *
 * Repeated star/literal pairs used to enumerate many partitions on a late miss.
 * Counted literal predicates measure actual component comparisons; the bound
 * follows token and candidate dimensions rather than an elapsed deadline.
 *
 * 1. Match both native grammars and case policies against literal semantic rows
 *    and the previous short-pattern regular-expression language.
 * 2. Count component literal comparisons on increasingly repeated stars, with both
 *    a matching suffix and a late missing suffix.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual compile, matchesRootComponent and matchesProjectRootFile preserve wildcard, Unicode, literal, directory, hidden/package/min.js/JSON and alias answers.
 * @evidence contracts/testing.md#independent-expectations Literal rows specify compiler-language answers, including one-code-point question marks and Unicode simple folding without normalization. A short-input legacy regexp oracle independently recognizes the former component language; it is never used on adversarial long patterns. Counted RegExp subclasses delegate literal comparison while observing calls, and the token-times-code-point upper bound follows finite distinct positions rather than observed timing.
 * @evidence contracts/testing.md#distinguishing-cases Positive and late-negative repeated-star cases span four pattern sizes; empty matches, consecutive stars, escaped metacharacters, astral/lone-surrogate/combining text, case folding, full-string anchors, hidden/package/minified/JSON rules, recursive and implicit directories, root aliases, unknown policies and invalid trailing recursion have adjacent controls.
 * @evidence contracts/testing.md#execution-ownership One source unit calls the matcher on literal patterns and names, without files. Counted literal RegExp instances are authored subclasses, not mutations of foreign methods or globals. The readers of a pattern are owned by test_a_repeated_star_pattern_decides_alike_for_every_reader.
 */
export function test_root_component_matching_has_bounded_unicode_states(): void {
  const ledger = new TestFailureLedger();
  for (const platform of ["linux", "win32"] as const) {
    const base = platform === "win32" ? "C:/project" : "/project";
    const policy = (
      include: string[],
      caseSensitive: boolean,
      files: string[] = [],
    ): ITtscProjectMembershipPolicy => ({
      rootFileSpecs: {
        files: files.map((file) => `${base}/${file}`),
        include: include.map((spec) => `${base}/${spec}`),
      },
      excludedDirectories: [],
      inputExtensions: [".ts", ".js", ".json"],
      sources: [],
      useCaseSensitiveFileNames: caseSensitive,
    });
    const rows: [string, string, boolean, boolean][] = [
      ["?.ts", "\u{1f600}.ts", true, true],
      ["??.ts", "\u{1f600}.ts", true, false],
      ["?.ts", "\ud800.ts", true, true],
      ["?.ts", "e\u0301.ts", true, false],
      ["??.ts", "e\u0301.ts", true, true],
      ["?.ts", "\u00e9.ts", true, true],
      ["*a.ts", ".a.ts", true, false],
      [".*.ts", ".a.ts", true, true],
      ["foo*.ts", "foo.hidden.ts", true, true],
      ["a*.ts", "a.ts\n", true, false],
      ["a*.ts", "a\n.ts", true, true],
      ["a[1]*.ts", "a[1].ts", true, true],
      ["a[1]*.ts", "a1.ts", true, false],
      ["{a,b}*.ts", "a.ts", true, false],
      ["\u03a3*.ts", "\u03c2.ts", false, true],
      ["K*.ts", "\u212a.ts", false, true],
      ["S*.ts", "\u017f.ts", false, true],
      ["\u{10400}?.ts", "\u{10428}a.ts", false, true],
      ["\u00df?.ts", "ssa.ts", false, false],
      ["\u00e9*.ts", "e\u0301.ts", false, false],
      ["S*.ts", "\u017f.ts", true, false],
      ["**/main.ts", "main.ts", true, true],
      ["**/main.ts", "a/b/main.ts", true, true],
      ["lib", "lib/sub/main.ts", true, true],
      ["**/*", "node_modules/main.ts", true, false],
      ["node_modules/*.ts", "node_modules/main.ts", true, true],
      ["**/*", ".hidden/main.ts", true, false],
      [".hidden/*.ts", ".hidden/main.ts", true, true],
      ["**/*", "bundle.min.js", true, false],
      ["*.min.js", "bundle.min.js", true, true],
      ["*", "data.json", true, false],
      ["*.json", "data.json", true, true],
    ];
    for (const [spec, name, sensitive, expected] of rows)
      ledger.row(
        `${platform} ${spec} ${JSON.stringify(name)} sensitive=${sensitive}`,
        () =>
          assert.equal(
            matchesProjectRootFile(
              `${base}/${name}`,
              policy([spec], sensitive),
              false,
              platform,
            ),
            expected,
          ),
      );
    const listed = policy([], false, ["literal*?.json"]);
    const linked = policy(["src/*a*b.ts"], true);
    const physical = `${base}-physical`;
    const aliased = {
      ...linked,
      rootFileSpecs: {
        ...linked.rootFileSpecs!,
        root: { path: base, realpath: physical },
      },
    };
    const unknown = { ...policy([], true), rootFileSpecs: undefined };
    for (const [name, file, admission, directory, expected] of [
      ["a listed name", `${base}/literal*?.json`, listed, false, true],
      ["no wildcard in files", `${base}/literalXX.json`, listed, false, false],
      [
        "a folder named as a file pattern",
        `${base}/artifact.ts`,
        policy(["*.ts"], true),
        true,
        false,
      ],
      ["an included folder", `${base}/lib`, policy(["lib"], true), true, true],
      ["an unknown policy", `${base}/anything.ts`, unknown, false, true],
      ["a physical name", `${physical}/src/aaab.ts`, aliased, false, true],
      [
        "a missed physical name",
        `${physical}/src/aaa.ts`,
        aliased,
        false,
        false,
      ],
    ] as const)
      ledger.row(`${platform} ${name}`, () =>
        assert.equal(
          matchesProjectRootFile(file, admission, directory, platform),
          expected,
        ),
      );
    ledger.row(`${platform} a trailing recursion`, () =>
      assert.equal(compile(`${base}/**`, false, true, platform), undefined),
    );

    for (const sensitive of [true, false])
      for (const spec of [
        "*",
        "?",
        "***",
        "*a*",
        "a??b",
        "*a*a*b",
        "[a]*",
        "a.b?",
        "\u03a3*",
        "\u{10400}?",
        "?*?",
        ".*",
      ])
        for (const name of [
          "",
          "a",
          "b",
          "aaab",
          "a.bx",
          "[a]",
          ".a",
          "a\n",
          "a\r\n",
          "\u03c2",
          "\u{10428}a",
          "\u{1f600}",
          "\ud800",
          "e\u0301",
        ]) {
          const escaped = [...spec]
            .map((char) =>
              char === "*"
                ? "[^/]*"
                : char === "?"
                  ? "[^/]"
                  : char.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"),
            )
            .join("");
          const reference = new RegExp(
            `^${spec.startsWith("*") || spec.startsWith("?") ? "(?!\\.)" : ""}${escaped}$`,
            sensitive ? "u" : "iu",
          );
          ledger.row(
            `${platform} component ${spec} ${JSON.stringify(name)} sensitive=${sensitive}`,
            () => {
              const component = compile(
                `${base}/${spec}`,
                false,
                sensitive,
                platform,
              )!.components.at(-1)!;
              if (typeof component === "string")
                throw new Error("Expected a wildcard component");
              assert.equal(
                matchesRootComponent(name, component.expression),
                reference.test(name),
              );
            },
          );
        }
  }

  for (const stars of [6, 12, 24, 48]) {
    let comparisons = 0;
    class CountedLiteral extends RegExp {
      override test(value: string): boolean {
        comparisons++;
        return super.test(value);
      }
    }
    const tokens: ("*" | "?" | RegExp)[] = [];
    for (let i = 0; i < stars; i++)
      tokens.push("*", new CountedLiteral("^a$", "u"));
    tokens.push(new CountedLiteral("^b$", "u"));
    for (const [candidate, expected] of [
      [`${"a".repeat(128)}b`, true],
      ["a".repeat(128), false],
    ] as const)
      ledger.row(`${stars} stars against a name: ${expected}`, () => {
        comparisons = 0;
        assert.equal(matchesRootComponent(candidate, tokens), expected);
        assert.ok(comparisons > 0);
        assert.ok(
          comparisons <= tokens.length * [...candidate].length,
          `literal comparisons ${comparisons} exceed the token/character bound`,
        );
      });
    const policy: ITtscProjectMembershipPolicy = {
      rootFileSpecs: {
        files: [],
        include: [`/project/${"*a".repeat(stars)}b.ts`],
      },
      excludedDirectories: [],
      inputExtensions: [".ts"],
      sources: [],
      useCaseSensitiveFileNames: true,
    };
    for (const [name, expected] of [
      [`${"a".repeat(128)}b.ts`, true],
      [`${"a".repeat(128)}.ts`, false],
    ] as const)
      ledger.row(`${stars} stars in an include: ${expected}`, () =>
        assert.equal(
          matchesProjectRootFile(`/project/${name}`, policy, false, "linux"),
          expected,
        ),
      );
  }
  ledger.throwIfFailed("the language of an include pattern");
}
