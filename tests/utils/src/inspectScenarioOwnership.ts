import path from "node:path";
import ts from "ts-legacy";

/**
 * Indexes scenario declarations referenced from selected entry exports.
 *
 * Follow named calls, callback collections and the declared worker paths used
 * by the legacy suite. A worker path must be found through a selected entry.
 * These references provide discovery only. A runner receipt proves settlement.
 *
 * @evidence contracts/common.md#principled-implementation Starts only from the selected exports. The compiler binds local names, and explicit value references reach named imports and used callbacks. This is a discovery guard for the legacy registration forms.
 * @evidence contracts/common.md#clear-and-simple-design The input owns source collection and roots. The output distinguishes reachable source registrations from runtime coverage, which belongs to actual receipts.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Import presence is insufficient. Unused functions, type references and literal dead branches cannot certify source ownership.
 * @evidence contracts/common.md#meaningful-documentation Names the supported registration forms and the limit on conditional execution proof.
 * @evidence contracts/portability.md#os-neutral-implementation Relative modules resolve with native path operations over caller-supplied file identities. The compiler reads those exact paths from memory.
 * @evidence contracts/performance.md#efficient-algorithms Parse each supplied source once. Within each entry, each binding and AST node is followed at most once in each traversal mode.
 * @evidence contracts/performance.md#reuse-equivalent-work All entries share one parse and binding graph for these source bytes. Changing the caller's inputs requires a new inspection.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Parsed sources and traversal state are bounded by the input bytes and reachability graph. The output retains paths and owner names without compiler objects or file handles.
 */
export function inspectScenarioOwnership(props: {
  sources: ReadonlyMap<string, string>;
  entries: readonly { file: string; name: string }[];
  scenarios: ReadonlySet<string>;
  workers?: ReadonlyMap<string, { file: string; name: string }>;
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

    function follow(symbol: ts.Symbol): void {
      if (followed.has(symbol)) return;
      followed.add(symbol);
      for (const declaration of symbol.declarations ?? []) {
        if (ts.isImportSpecifier(declaration)) {
          const clause = declaration.parent.parent;
          const specifier = clause.parent.moduleSpecifier;
          if (declaration.isTypeOnly || clause.isTypeOnly) continue;
          if (!ts.isStringLiteral(specifier) || !specifier.text.startsWith("."))
            continue;
          const target = path.resolve(
            path.dirname(declaration.getSourceFile().fileName),
            specifier.text,
          );
          const candidate = props.sources.has(target)
            ? target
            : target.endsWith(".js")
              ? `${target.slice(0, -3)}.ts`
              : `${target}.ts`;
          const imported = exported(
            candidate,
            (declaration.propertyName ?? declaration.name).text,
          );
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
          if (ts.isVariableDeclaration(declaration) && declaration.initializer)
            visit(declaration.initializer, true);
          else if (ts.isFunctionDeclaration(declaration) && declaration.body)
            visit(declaration.body, false);
        }
      }
    }

    function visit(node: ts.Node, usedAsValue: boolean): void {
      const seen = usedAsValue ? values : code;
      if (seen.has(node) || ts.isTypeNode(node)) return;
      seen.add(node);
      if (ts.isIdentifier(node)) {
        const symbol = usedAsValue && checker.getSymbolAtLocation(node);
        if (symbol) follow(symbol);
      } else if (usedAsValue && ts.isStringLiteralLike(node)) {
        const worker = props.workers?.get(node.text);
        if (worker) {
          const entry = exported(worker.file, worker.name);
          if (!entry)
            throw new Error(
              `Missing worker export ${worker.name} in ${worker.file}`,
            );
          follow(entry);
        }
      } else if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
        if (usedAsValue) visit(node.body, false);
      } else if (ts.isFunctionDeclaration(node)) {
        // A declaration's body only executes through a reference to its binding.
      } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        visit(node.expression, true);
        for (const argument of node.arguments ?? []) visit(argument, true);
      } else if (ts.isForOfStatement(node)) {
        visit(node.expression, true);
        visit(node.statement, false);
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
