import path from "node:path";
import ts from "ts-legacy";

/**
 * Indexes scenario declarations called from selected entry exports.
 *
 * Follow named calls and invoked array bindings. Supply reviewed call sites for
 * other callback registrations and worker arguments. A runner receipt proves
 * settlement.
 *
 * @evidence contracts/common.md#principled-implementation The compiler binds names from the selected exports. A called loop binding selects its array items or tuple position. The caller identifies the argument that a reviewed registrar executes.
 * @evidence contracts/common.md#clear-and-simple-design The input owns source collection and roots. The output distinguishes reachable source registrations from runtime coverage, which belongs to actual receipts.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Passing a callback to an arbitrary function or iterating without invoking it does not establish ownership. Runner receipts retain the execution verdict.
 * @evidence contracts/common.md#meaningful-documentation Names the supported registration forms and the limit on conditional execution proof.
 * @evidence contracts/portability.md#os-neutral-implementation Relative modules resolve with native path operations over caller-supplied file identities. The compiler reads those exact paths from memory.
 * @evidence contracts/performance.md#efficient-algorithms Parse each source once. Within each entry, visit each code node once per traversal mode. Each demanded iteration binding scans its authored collection once.
 * @evidence contracts/performance.md#reuse-equivalent-work All entries share one parse and binding graph for these source bytes. Changing the caller's inputs requires a new inspection.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Parsed sources and traversal state are bounded by the input bytes and reachability graph. The output retains paths and owner names without compiler objects or file handles.
 */
export function inspectScenarioOwnership(props: {
  sources: ReadonlyMap<string, string>;
  entries: readonly { file: string; name: string }[];
  scenarios: ReadonlySet<string>;
  workers?: ReadonlyMap<string, { file: string; name: string }>;
  registrations?: readonly {
    file: string;
    callee: string;
    argument: number;
    worker?: boolean;
  }[];
}): Map<string, string[]> {
  const options: ts.CompilerOptions = {
    noLib: true,
    noResolve: true,
    types: [],
    target: ts.ScriptTarget.ESNext,
  };
  const host = ts.createCompilerHost(options);
  host.fileExists = (file) => props.sources.has(path.normalize(file));
  host.readFile = (file) => props.sources.get(path.normalize(file));
  host.getSourceFile = (file, target) => {
    const text = host.readFile(file);
    return text === undefined
      ? undefined
      : ts.createSourceFile(file, text, target, true);
  };
  const program = ts.createProgram([...props.sources.keys()], options, host);
  const checker = program.getTypeChecker();
  const exports = new Map<string, Map<string, ts.Symbol>>();
  const owners = new Map<string, string[]>();
  const registrations = new Map(
    props.registrations?.map((site) => [
      `${path.normalize(site.file)}\0${site.callee}`,
      site,
    ]),
  );

  function exported(file: string, name: string): ts.Symbol | undefined {
    let symbols = exports.get(file);
    if (!symbols) {
      const sourceFile = program.getSourceFile(file);
      const module = sourceFile && checker.getSymbolAtLocation(sourceFile);
      symbols = new Map(
        (module ? checker.getExportsOfModule(module) : []).map((symbol) => [
          symbol.name,
          symbol,
        ]),
      );
      exports.set(file, symbols);
    }
    return symbols.get(name);
  }

  for (const { file, name } of props.entries) {
    const entry = exported(file, name);
    if (!entry) throw new Error(`Missing entry export ${name} in ${file}`);
    const followed = new Set<ts.Symbol>();
    const code = new WeakSet<ts.Node>();
    const values = new WeakSet<ts.Node>();
    const scenarios = new Set<string>();

    function iteration(
      declaration: ts.VariableDeclaration,
      index?: number,
    ): void {
      const loop = declaration.parent.parent;
      if (!ts.isForOfStatement(loop)) return;
      const seen = new Set<ts.Expression>();
      const collect = (expression: ts.Expression): void => {
        if (seen.has(expression)) return;
        seen.add(expression);
        if (
          ts.isParenthesizedExpression(expression) ||
          ts.isAsExpression(expression)
        )
          collect(expression.expression);
        else if (ts.isIdentifier(expression)) {
          const binding =
            checker.getSymbolAtLocation(expression)?.valueDeclaration;
          if (
            binding &&
            ts.isVariableDeclaration(binding) &&
            binding.initializer
          )
            collect(binding.initializer);
        } else if (ts.isArrayLiteralExpression(expression)) {
          for (const item of expression.elements)
            if (ts.isSpreadElement(item)) collect(item.expression);
            else if (index === undefined) visit(item, true);
            else {
              const tuple = ts.isAsExpression(item) ? item.expression : item;
              if (ts.isArrayLiteralExpression(tuple) && tuple.elements[index])
                visit(tuple.elements[index]!, true);
            }
        }
      };
      collect(loop.expression);
    }

    function importedExport(
      from: ts.Node,
      specifier: ts.Expression,
      name: string,
    ): ts.Symbol | undefined {
      if (!ts.isStringLiteralLike(specifier) || !specifier.text.startsWith("."))
        return undefined;
      const target = path.resolve(
        path.dirname(from.getSourceFile().fileName),
        specifier.text,
      );
      const candidate = props.sources.has(target)
        ? target
        : target.endsWith(".js")
          ? `${target.slice(0, -3)}.ts`
          : `${target}.ts`;
      return exported(candidate, name);
    }

    function follow(symbol: ts.Symbol): void {
      if (followed.has(symbol)) return;
      followed.add(symbol);
      for (const declaration of symbol.declarations ?? []) {
        if (ts.isImportSpecifier(declaration)) {
          const clause = declaration.parent.parent;
          const specifier = clause.parent.moduleSpecifier;
          if (declaration.isTypeOnly || clause.isTypeOnly) continue;
          const imported = importedExport(
            declaration,
            specifier,
            (declaration.propertyName ?? declaration.name).text,
          );
          if (imported) follow(imported);
        } else if (
          ts.isBindingElement(declaration) &&
          ts.isObjectBindingPattern(declaration.parent) &&
          ts.isVariableDeclaration(declaration.parent.parent)
        ) {
          // `const { name } = await import("./module")` binds that export.
          const specifier = dynamicImportSpecifier(
            declaration.parent.parent.initializer,
          );
          const name = declaration.propertyName ?? declaration.name;
          const imported =
            specifier &&
            ts.isIdentifier(name) &&
            importedExport(declaration, specifier, name.text);
          if (imported) follow(imported);
        } else {
          const source = path.normalize(declaration.getSourceFile().fileName);
          if (
            props.scenarios.has(source) &&
            (ts.isFunctionDeclaration(declaration) ||
              (ts.isVariableDeclaration(declaration) &&
                /^(case|test)_/.test(symbol.name)))
          )
            scenarios.add(source);
          if (ts.isVariableDeclaration(declaration)) {
            if (declaration.initializer) visit(declaration.initializer, true);
            else iteration(declaration);
          } else if (
            ts.isBindingElement(declaration) &&
            ts.isArrayBindingPattern(declaration.parent) &&
            ts.isVariableDeclaration(declaration.parent.parent)
          )
            iteration(
              declaration.parent.parent,
              declaration.parent.elements.indexOf(declaration),
            );
          else if (
            (ts.isFunctionDeclaration(declaration) ||
              ts.isMethodDeclaration(declaration) ||
              ts.isGetAccessorDeclaration(declaration) ||
              ts.isSetAccessorDeclaration(declaration)) &&
            declaration.body
          )
            visit(declaration.body, false);
          else if (ts.isPropertyAssignment(declaration))
            visit(declaration.initializer, true);
          else if (
            ts.isClassDeclaration(declaration) ||
            ts.isClassExpression(declaration)
          )
            // A reference to the class reaches its construction.
            for (const member of declaration.members)
              if (ts.isConstructorDeclaration(member) && member.body)
                visit(member.body, false);
        }
      }
    }

    function dynamicImportSpecifier(
      expression: ts.Expression | undefined,
    ): ts.Expression | undefined {
      while (
        expression &&
        (ts.isAwaitExpression(expression) ||
          ts.isParenthesizedExpression(expression))
      )
        expression = expression.expression;
      return expression &&
        ts.isCallExpression(expression) &&
        expression.expression.kind === ts.SyntaxKind.ImportKeyword
        ? expression.arguments[0]
        : undefined;
    }

    function readWorker(node: ts.Node): void {
      const worker =
        ts.isStringLiteralLike(node) && props.workers?.get(node.text);
      if (!worker) {
        if (!ts.isFunctionLike(node)) ts.forEachChild(node, readWorker);
        return;
      }
      const entry = exported(worker.file, worker.name);
      if (!entry)
        throw new Error(
          `Missing worker export ${worker.name} in ${worker.file}`,
        );
      follow(entry);
    }

    function visit(node: ts.Node, usedAsValue: boolean): void {
      const seen = usedAsValue ? values : code;
      if (seen.has(node) || ts.isTypeNode(node)) return;
      seen.add(node);
      if (ts.isIdentifier(node)) {
        const symbol = usedAsValue && checker.getSymbolAtLocation(node);
        if (symbol) follow(symbol);
      } else if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
        if (usedAsValue) visit(node.body, false);
      } else if (
        ts.isFunctionDeclaration(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node) ||
        ts.isConstructorDeclaration(node)
      ) {
        // A declaration's body only executes through a reference to its binding.
      } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        if (!usedAsValue && ts.isPropertyAccessExpression(node.expression)) {
          visit(node.expression.expression, false);
          visit(node.expression.name, true);
        } else visit(node.expression, true);
        for (const argument of node.arguments ?? []) visit(argument, false);
        const source = node.getSourceFile();
        const site = registrations.get(
          `${path.normalize(source.fileName)}\0${node.expression.getText(source)}`,
        );
        const registered = site && node.arguments?.[site.argument];
        if (site && registered) {
          if (site.worker) readWorker(registered);
          else visit(registered, true);
        }
      } else if (ts.isVariableDeclaration(node)) {
        if (node.initializer) visit(node.initializer, false);
      } else if (ts.isIfStatement(node)) {
        visit(node.expression, false);
        if (node.expression.kind !== ts.SyntaxKind.FalseKeyword)
          visit(node.thenStatement, false);
        if (
          node.elseStatement &&
          node.expression.kind !== ts.SyntaxKind.TrueKeyword
        )
          visit(node.elseStatement, false);
      } else if (ts.isBlock(node)) {
        for (const statement of node.statements) {
          visit(statement, false);
          if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement))
            break;
        }
      } else ts.forEachChild(node, (child) => visit(child, usedAsValue));
    }

    follow(entry);
    for (const scenario of scenarios) {
      const list = owners.get(scenario) ?? [];
      list.push(name);
      owners.set(scenario, list);
    }
  }
  return owners;
}
