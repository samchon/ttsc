import { readFileSync } from "node:fs";
import { globSync } from "tinyglobby";
// The build-config package pins a legacy v6 `typescript`, whose classic JS
// compiler API native TypeScript 7 drops.
import ts from "typescript";

// The source modules of the package in the working directory that emit code.
//
// An interface or a type alias often has a module of its own. Such a module has
// no runtime code, and bundling it would publish an empty chunk beside its
// declaration. The declarations of all modules still come from `tsc`.
export const runtimeModules = () =>
  globSync("./src/**/*.ts").filter(emitsRuntimeCode);

function emitsRuntimeCode(file) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  return source.statements.some(
    (statement) =>
      !ts.isInterfaceDeclaration(statement) &&
      !ts.isTypeAliasDeclaration(statement) &&
      !(ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly) &&
      !(ts.isExportDeclaration(statement) && statement.isTypeOnly),
  );
}
