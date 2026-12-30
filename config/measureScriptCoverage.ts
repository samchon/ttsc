import { SourceMap } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import type { IUnitCoverage } from "./IUnitCoverage.ts";

/**
 * Count the statements of authored sources that no run executed.
 *
 * V8 reports, for each script a process ran, how often it entered each function
 * and each block in it. The population comes from the sources instead, so a
 * module that nothing imported counts with all its statements. A declaration,
 * an import or a re-export runs nothing of its own and does not count, also in
 * the CommonJS form. Neither does what the compiler adds without a place in the
 * source, so a module of types has no statement. An arrow function without a
 * block counts by its expression.
 *
 * V8 places its counts in the compiled text. A run of the same file compiled in
 * another form has another length and cannot be placed, so it is only counted.
 *
 * @param sources Each source with the package it belongs to and the JavaScript
 *   that the runs executed, with its inline source map.
 * @param runs What each process or thread reported, read one at a time.
 * @returns The statements of each package, in the order of its first source,
 *   and the number of runs in another form.
 */
export function measureScriptCoverage(
  sources: Iterable<ISource>,
  runs: Iterable<readonly IScriptRun[]>,
): { packages: Record<string, IUnitCoverage>; foreign: number } {
  const scripts = new Map<string, IScript>();
  for (const { owner, file, location, text } of sources) {
    const locate = createLocator(text);
    const starts: number[] = [];
    const lines: number[] = [];
    for (const start of findStatements(text)) {
      const line = locate(start);
      if (line === undefined) continue;
      starts.push(start);
      lines.push(line);
    }
    const executed = new Uint8Array(starts.length);
    scripts.set(location, { owner, file, text, starts, lines, executed });
  }
  let foreign = 0;
  for (const run of runs)
    for (const { url, functions } of run) {
      if (url === "" || url.startsWith("node:")) continue;
      const script = scripts.get(
        url.startsWith("file:") ? fileURLToPath(url) : url,
      );
      if (script === undefined) continue;
      // The first function is the module itself.
      if (functions[0]?.ranges[0]?.endOffset === script.text.length)
        markExecuted(script, functions);
      else ++foreign;
    }

  const packages: Record<string, IUnitCoverage> = {};
  for (const { owner, file, lines, executed } of scripts.values()) {
    const coverage = (packages[owner] ??= { statements: 0, missed: [] });
    coverage.statements += lines.length;
    lines.forEach((line, index) => {
      if (!executed[index]) coverage.missed.push({ file, line, statements: 1 });
    });
  }
  return { packages, foreign };
}

/** One authored source and what it was compiled to. */
interface ISource {
  /** Package the source belongs to. */
  owner: string;
  /** Path of the source in the checkout. */
  file: string;
  /** Its absolute native path, which V8 names it by. */
  location: string;
  /** Exactly the text that V8 got. */
  text: string;
}

/** One script of a V8 report; its URL can also be a native path. */
interface IScriptRun {
  url: string;
  functions: readonly {
    /** The function first, then the blocks in it that ran another time. */
    ranges: readonly IRange[];
    /** Whether V8 counted the blocks and not only the entries. */
    isBlockCoverage: boolean;
  }[];
}

/** Characters of the compiled text, and how often they ran. */
interface IRange {
  startOffset: number;
  endOffset: number;
  count: number;
}

interface IScript {
  owner: string;
  file: string;
  text: string;
  /** Offset of each statement in the text, ascending. */
  starts: readonly number[];
  /** Line of each statement in the authored source. */
  lines: readonly number[];
  /** Whether any run executed the statement of the same index. */
  executed: Uint8Array;
}

/** The offset of everything in the text that a run can execute by itself. */
function findStatements(text: string): number[] {
  const source = ts.createSourceFile(
    "module.jsx",
    text,
    ts.ScriptTarget.ESNext,
    false,
    ts.ScriptKind.JSX,
  );
  const starts: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStatement(node) && !isInert(node))
      starts.push(node.getStart(source));
    if (ts.isArrowFunction(node) && !ts.isBlock(node.body))
      starts.push(node.body.getStart(source));
    ts.forEachChild(node, visit);
  };
  for (const statement of source.statements)
    if (!isModuleLink(statement)) visit(statement);
  return starts.sort((left, right) => left - right);
}

/** Whether a statement only declares something or groups others. */
function isInert(node: ts.Statement): boolean {
  return (
    ts.isBlock(node) ||
    ts.isEmptyStatement(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isImportDeclaration(node) ||
    ts.isExportDeclaration(node)
  );
}

/** Whether a statement of a CommonJS module was an import or a re-export. */
function isModuleLink(node: ts.Statement): boolean {
  if (ts.isVariableStatement(node))
    return node.declarationList.declarations.every(
      ({ initializer }) => initializer !== undefined && isRequired(initializer),
    );
  if (!ts.isExpressionStatement(node)) return false;
  if (isRequired(node.expression)) return true;
  if (!ts.isCallExpression(node.expression)) return false;
  const { expression, arguments: values } = node.expression;
  return (
    ts.isPropertyAccessExpression(expression) &&
    expression.name.text === "defineProperty" &&
    values[0] !== undefined &&
    ts.isIdentifier(values[0]) &&
    values[0].text === "exports"
  );
}

/** Whether a value is a required module, also inside a helper of the compiler. */
function isRequired(node: ts.Expression): boolean {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression))
    return false;
  const { text } = node.expression;
  if (text === "require") return true;
  const [value] = node.arguments;
  return text.startsWith("__") && value !== undefined && isRequired(value);
}

/**
 * Mark the statements whose innermost range ran.
 *
 * Both lists ascend, so one pass keeps the ranges that hold the current place.
 * Ranges nest, and the last one opened is the innermost.
 */
function markExecuted(
  { starts, executed }: IScript,
  functions: IScriptRun["functions"],
): void {
  const ranges = functions
    .flatMap((entry) =>
      // Without block counts nobody knows which statements an entry reached.
      entry.isBlockCoverage
        ? entry.ranges
        : entry.ranges.map((range) => ({ ...range, count: 0 })),
    )
    .sort(
      (left, right) =>
        left.startOffset - right.startOffset ||
        right.endOffset - left.endOffset,
    );
  const open: IRange[] = [];
  const close = (offset: number): void => {
    while (open.length > 0 && open.at(-1)!.endOffset <= offset) open.pop();
  };
  let next = 0;
  starts.forEach((start, index) => {
    for (; next < ranges.length; ++next) {
      const range = ranges[next]!;
      if (range.startOffset > start) break;
      close(range.startOffset);
      open.push(range);
    }
    close(start);
    if (open.length > 0 && open.at(-1)!.count > 0) executed[index] = 1;
  });
}

/**
 * The line of the authored source for an offset of its compiled text, or
 * nothing for text that the compiler added.
 */
function createLocator(text: string): (offset: number) => number | undefined {
  const encoded =
    /\/\/# sourceMappingURL=data:[^,]*;base64,([\w+/=]+)\s*$/.exec(text)?.[1];
  if (encoded === undefined)
    throw new Error(`No inline source map ends ${text.slice(0, 200)}`);
  const map = new SourceMap(
    JSON.parse(Buffer.from(encoded, "base64").toString("utf8")),
  );
  const lines = [0];
  for (
    let end = text.indexOf("\n");
    end !== -1;
    end = text.indexOf("\n", end + 1)
  )
    lines.push(end + 1);
  let line = 0;
  return (offset) => {
    // The offsets of one file ascend.
    while (line + 1 < lines.length && lines[line + 1]! <= offset) ++line;
    const entry = map.findEntry(line, offset - lines[line]!);
    // A line without a place answers the last place before it.
    return "originalLine" in entry && entry.generatedLine === line
      ? entry.originalLine + 1
      : undefined;
  };
}
