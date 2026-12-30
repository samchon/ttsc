import ts from "typescript";

/**
 * Pattern shared by `config/test-units.mjs` (`git grep -lE`) and unit tests to
 * pre-filter sources that mention a clock API, including destructured `now`
 * aliases (`const { now: tick } = performance`).
 */
export const CLOCK_LOOP_PREFILTER = String.raw`(^|[^A-Za-z0-9_])now([^A-Za-z0-9_]|$)|hrtime|uptime|Date *\(|new Date`;

/**
 * Find the loops of a source that ask the clock how often to run.
 *
 * Such a loop waits for real time without a timer, so the unit guard cannot see
 * it. Every `while`, `do` and `for (;;)` loop counts that reads the clock in
 * its head or its body, also in a function written there. A loop over a
 * collection ends with the collection, so it counts only if something in it can
 * leave it early and a condition in it depends on the clock. A call reads the
 * clock too if it names a function of the same source that returns what the
 * clock said.
 *
 * @param file Name that the places begin with.
 * @param text Its TypeScript or JavaScript.
 * @returns `file:line` of each loop with its first line.
 */
export function findClockLoops(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true);
  const clocks = new Set<string>();
  /** Whether the clock is read here, also through a known function. */
  const reads = (node: ts.Node): boolean =>
    readsClock(node, clocks) || some(node, reads);

  // A function can return what one declared below it said, and a variable can
  // alias a clock function directly, so look again until a pass learns no new
  // name.
  for (let known = -1; known < clocks.size; ) {
    known = clocks.size;
    visit(source, (node) => {
      const name = nameOfFunction(node);
      if (name !== undefined && returns(node, reads)) clocks.add(name);
      if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
        if (
          ts.isIdentifier(node.name) &&
          isClockFunctionReference(node.initializer, clocks)
        )
          clocks.add(node.name.text);
        else if (ts.isObjectBindingPattern(node.name))
          for (const element of node.name.elements) {
            if (!ts.isIdentifier(element.name)) continue;
            const property = element.propertyName ?? element.name;
            if (
              ts.isIdentifier(property) &&
              /^(now|hrtime|uptime)$/.test(property.text)
            )
              clocks.add(element.name.text);
          }
      }
    });
  }
  const found: string[] = [];
  visit(source, (node) => {
    if (!ts.isIterationStatement(node, false) || !some(node, reads)) return;
    if (
      (ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
      !(leaves(node.statement, true) && decides(node.statement, reads))
    )
      return;
    const start = node.getStart(source);
    const { line } = source.getLineAndCharacterOfPosition(start);
    found.push(
      `${file}:${line + 1}: ${text.slice(start).split(/\r?\n/, 1)[0]}`,
    );
  });
  return found;
}

/** Whether an expression refers to a clock function without calling it. */
function isClockFunctionReference(
  node: ts.Expression,
  clocks: ReadonlySet<string>,
): boolean {
  if (ts.isParenthesizedExpression(node))
    return isClockFunctionReference(node.expression, clocks);
  if (ts.isIdentifier(node))
    return node.text === "Date" || clocks.has(node.text);
  return (
    ts.isPropertyAccessExpression(node) &&
    (/^(now|hrtime|uptime)$/.test(node.name.text) ||
      (ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "hrtime"))
  );
}

/** Whether this very node reads the clock. */
function readsClock(node: ts.Node, clocks: ReadonlySet<string>): boolean {
  if (ts.isNewExpression(node))
    return isNamed(node.expression, "Date") && !node.arguments?.length;
  if (!ts.isCallExpression(node)) return false;
  return isClockFunctionReference(node.expression, clocks);
}

/** The name by which its own source calls a function. */
function nameOfFunction(node: ts.Node): string | undefined {
  if (ts.isFunctionDeclaration(node)) return node.name?.text;
  if (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    ts.isVariableDeclaration(node.parent) &&
    ts.isIdentifier(node.parent.name)
  )
    return node.parent.name.text;
  return undefined;
}

/** Whether the function returns an expression for which `reads` holds. */
function returns(node: ts.Node, reads: (node: ts.Node) => boolean): boolean {
  if (ts.isArrowFunction(node) && !ts.isBlock(node.body))
    return reads(node.body);
  const search = (child: ts.Node): boolean =>
    ts.isReturnStatement(child)
      ? child.expression !== undefined && reads(child.expression)
      : !ts.isFunctionLike(child) && some(child, search);
  return some(node, search);
}

/** Whether a statement can end the loop it belongs to before its last turn. */
function leaves(node: ts.Node, breaks: boolean): boolean {
  if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) return true;
  if (ts.isBreakStatement(node)) return breaks || node.label !== undefined;
  if (ts.isFunctionLike(node)) return false;
  // A plain break in here leaves this statement alone.
  const own =
    ts.isSwitchStatement(node) || ts.isIterationStatement(node, false);
  return some(node, (child) => leaves(child, breaks && !own));
}

/** Whether a condition asks the clock, or a variable set from it in here. */
function decides(
  statement: ts.Node,
  reads: (node: ts.Node) => boolean,
): boolean {
  const times = new Set<string>();
  const tells = (node: ts.Node): boolean =>
    reads(node) ||
    (ts.isIdentifier(node) && times.has(node.text)) ||
    some(node, tells);
  let found = false;
  visit(statement, (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      tells(node.initializer)
    )
      times.add(node.name.text);
    else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left) &&
      tells(node.right)
    )
      times.add(node.left.text);
    const condition =
      ts.isIfStatement(node) ||
      ts.isSwitchStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node)
        ? node.expression
        : ts.isConditionalExpression(node) || ts.isForStatement(node)
          ? node.condition
          : undefined;
    found ||= condition !== undefined && tells(condition);
  });
  return found;
}

function isNamed(node: ts.Node, name: string): boolean {
  return ts.isIdentifier(node) && node.text === name;
}

function some(node: ts.Node, holds: (child: ts.Node) => boolean): boolean {
  return ts.forEachChild(node, (child) => holds(child) || undefined) ?? false;
}

function visit(node: ts.Node, see: (node: ts.Node) => void): void {
  see(node);
  ts.forEachChild(node, (child) => visit(child, see));
}
