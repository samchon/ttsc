import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";

const isForbiddenSpecifier = (specifier: string): boolean =>
  specifier === "ttsc" ||
  specifier.startsWith("ttsc/") ||
  specifier.startsWith("node:");

const stripComments = (source: string): string => {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (quote !== null) {
      out += ch;
      if (ch === "\\" && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/"))
        i += 1;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    }
    out += ch;
    i += 1;
  }
  return out;
};

const collectForbiddenImportedNames = (code: string): Set<string> => {
  const names = new Set<string>();
  const importPattern =
    /\bimport\s+(?:type\s+)?([\s\S]*?)\s+from\s+["']([^"']+)["']/g;
  for (const match of code.matchAll(importPattern)) {
    const clause = match[1];
    const specifier = match[2];
    if (
      clause === undefined ||
      specifier === undefined ||
      !isForbiddenSpecifier(specifier)
    ) {
      continue;
    }
    const stripped = clause.replace(/\{([\s\S]*?)\}/g, (_, inner: string) => {
      for (const part of inner.split(",")) {
        const cleaned = part.trim().replace(/^type\s+/, "");
        if (cleaned.length === 0) continue;
        const parts = cleaned.split(/\s+as\s+/);
        const local = (parts[1] ?? parts[0])?.trim();
        if (local !== undefined && /^[A-Za-z_$]\w*$/.test(local)) {
          names.add(local);
        }
      }
      return "";
    });
    for (const part of stripped.split(",")) {
      const cleaned = part.trim();
      const nsMatch = /^\*\s+as\s+([A-Za-z_$]\w*)$/.exec(cleaned);
      if (nsMatch?.[1] !== undefined) {
        names.add(nsMatch[1]);
      } else if (/^[A-Za-z_$]\w*$/.test(cleaned)) {
        names.add(cleaned);
      }
    }
  }
  return names;
};

const readBalancedBlock = (
  code: string,
  start: number,
  open: string,
  close: string,
): number => {
  let depth = 0;
  for (let i = start; i < code.length; i += 1) {
    if (code[i] === open) depth += 1;
    else if (code[i] === close) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return code.length;
};

const collectSourceSurfaceLeaks = (
  fileName: string,
  text: string,
): string[] => {
  const code = stripComments(text);
  const leaks: string[] = [];

  for (const match of code.matchAll(
    /\bexport\s+[\s\S]*?\s+from\s+["']([^"']+)["']/g,
  )) {
    const specifier = match[1];
    if (specifier !== undefined && isForbiddenSpecifier(specifier)) {
      leaks.push(`${fileName}: re-export "${specifier}"`);
    }
  }
  for (const match of code.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    const specifier = match[1];
    if (specifier !== undefined && isForbiddenSpecifier(specifier)) {
      leaks.push(`${fileName}: import type "${specifier}"`);
    }
  }

  const forbiddenNames = collectForbiddenImportedNames(code);
  const checkFragment = (label: string, fragment: string): void => {
    if (/\bNodeJS\b/.test(fragment)) {
      leaks.push(`${fileName}: exported ${label} references NodeJS`);
    }
    for (const name of forbiddenNames) {
      const typeUse = new RegExp(
        `(?:\\btypeof\\s+${name}\\b|\\b${name}\\s*\\.\\s*[A-Z]\\w*|:[^=;{\\n]*\\b${name}\\b|<[^>\\n]*\\b${name}\\b)`,
      );
      if (typeUse.test(fragment)) {
        leaks.push(
          `${fileName}: exported ${label} references forbidden import "${name}"`,
        );
      }
    }
  };

  for (const match of code.matchAll(
    /\bexport\s+(?:interface|type)\s+([A-Za-z_$]\w*)/g,
  )) {
    const idx = match.index ?? 0;
    const brace = code.indexOf("{", idx);
    const semi = code.indexOf(";", idx);
    const end =
      brace !== -1 && (semi === -1 || brace < semi)
        ? readBalancedBlock(code, brace, "{", "}")
        : semi !== -1
          ? semi + 1
          : code.length;
    checkFragment(`type ${match[1]}`, code.slice(idx, end));
  }

  for (const match of code.matchAll(
    /\bexport\s+(?:async\s+)?function\s+([A-Za-z_$]\w*)/g,
  )) {
    const idx = match.index ?? 0;
    const paren = code.indexOf("(", idx);
    if (paren === -1) continue;
    const paramsEnd = readBalancedBlock(code, paren, "(", ")");
    const bodyStart = code.indexOf("{", paramsEnd);
    const signature = code.slice(idx, bodyStart === -1 ? paramsEnd : bodyStart);
    checkFragment(`function ${match[1]}`, signature);
  }

  for (const match of code.matchAll(
    /\bexport\s+const\s+([A-Za-z_$]\w*)\s*=\s*(?:async\s*)?\(/g,
  )) {
    const idx = match.index ?? 0;
    const paren = code.indexOf("(", idx);
    if (paren === -1) continue;
    const paramsEnd = readBalancedBlock(code, paren, "(", ")");
    const arrow = code.indexOf("=>", paramsEnd);
    if (arrow === -1) continue;
    checkFragment(`const ${match[1]}`, code.slice(idx, arrow));
  }

  return leaks;
};

const walkFiles = (dir: string, suffix: string): string[] => {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, suffix));
    } else if (entry.name.endsWith(suffix)) {
      results.push(full);
    }
  }
  return results;
};

/**
 * Verifies `@ttsc/lint`'s exported TypeScript surface stays free of `ttsc/*`,
 * `node:*` and `NodeJS.*` type leaks.
 *
 * Consumers without `@types/node` or internal `ttsc/*` sources (such as Metro
 * workspaces and `evidence.consumer`) type-check against `@ttsc/lint` with
 * `skipLibCheck: false` and `types: []`. Referencing `observeConfigCandidate`
 * from `ttsc/internal/config-input`, `typeof path` from `node:path` or
 * `NodeJS.ProcessEnv` inside exported types causes emitted `.d.ts` files to
 * pull internal workspace `.ts` files or Node globals into consumer builds.
 *
 * 1. Verify the source-surface detector rejects every forbidden form
 *    (`ttsc/internal/config-input`, `node:path`, `import("node:fs")`,
 *    `NodeJS`).
 * 2. Scan every `.ts` file under `packages/lint/src` and assert zero forbidden
 *    references leak into exported declarations.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises the source-surface leak detector over every authored `packages/lint/src` module plus crafted leaky inputs covering all forbidden channels.
 * @evidence contracts/testing.md#independent-expectations The forbidden boundary list (`ttsc`, `ttsc/*`, `node:*`, `NodeJS`) comes from the published `@ttsc/lint` consumer declaration contract, independent of any module implementation.
 * @evidence contracts/testing.md#distinguishing-cases Covers negative leaky inputs for each forbidden channel (`ttsc/internal/config-input` type alias, `node:path` typeof parameter, `import("node:fs")` type, `NodeJS.ProcessEnv`) alongside the positive clean `@ttsc/lint` package surface.
 * @evidence contracts/testing.md#execution-ownership Reads authored `packages/lint/src` files in-process without relying on prebuilt `lib/` output, spawning `tsc`, or writing files to disk.
 */
export function test_lint_declarations_compile_without_node_types(): void {
  const srcNegatives = collectSourceSurfaceLeaks(
    "leak.ts",
    [
      'import { observeConfigCandidate } from "ttsc/internal/config-input";',
      'import path from "node:path";',
      "export type SelectedConfig = Extract<observeConfigCandidate.Result, { kind: 'file' }>;",
      "export interface IVolume { path: typeof path; }",
      "export const find = (edges: { path: Pick<typeof path, 'join'> }): void => {};",
      'export type A = import("node:fs").Stats;',
      "export type Env = NodeJS.ProcessEnv;",
    ].join("\n"),
  );
  assert.equal(srcNegatives.length, 5, srcNegatives.join("\n"));

  const lintDir = path.resolve(TestProject.WORKSPACE_ROOT, "packages", "lint");
  const srcFiles = walkFiles(path.join(lintDir, "src"), ".ts");
  assert.ok(srcFiles.length > 0, "expected packages/lint/src/*.ts files");

  const srcLeaks: string[] = [];
  for (const file of srcFiles) {
    srcLeaks.push(
      ...collectSourceSurfaceLeaks(
        path.relative(lintDir, file),
        fs.readFileSync(file, "utf8"),
      ),
    );
  }
  assert.deepEqual(srcLeaks, []);
}
