/**
 * Public entry of `ttsc/tsconfig`.
 *
 * How a `tsconfig.json` is read is decided once, in ttsc: the JSONC grammar,
 * the resolution of an `extends` specifier by TypeScript-Go's rule, what a
 * config inherits through it, the default that the name `jsconfig.json` brings,
 * where a path option or a reference leads, and whether a plugin entry's path
 * is relative, as ttsc's plugin loader reads it.
 *
 * `@ttsc/unplugin` reads the same configs to build its membership policy, its
 * alias overlay, and the snapshot of the config chain, so it imports these
 * rules rather than copying them. The text rule its strict JSON reader shares
 * with every `package.json` reader, a leading byte order mark accepted as Node
 * and TypeScript accept it, is exported too (`ConfigJsonText`). This barrel is
 * the one module path such a reader imports, so the implementation keeps one
 * declaration per file.
 */
export * from "./ConfigJsonText";
export * from "../compiler/internal/project/CONFIG_DIR_TEMPLATE_LIST_OPTIONS";
export * from "../compiler/internal/project/CONFIG_DIR_TEMPLATE_SCALAR_OPTIONS";
export * from "../compiler/internal/project/compilerUsesCaseSensitiveFileNames";
export * from "../compiler/internal/project/extendsSpecifiers";
export * from "../compiler/internal/project/inheritDeclaration";
export * from "../compiler/internal/project/jsconfigAllowsJavaScript";
export * from "../compiler/internal/project/nearestPackageType";
export * from "../compiler/internal/project/parseJsonc";
export * from "../compiler/internal/project/projectReferenceConfig";
export * from "../compiler/internal/project/resolveCompilerOptionPath";
export * from "../compiler/internal/project/resolveTsconfigExtends";
export * from "../compiler/internal/project/startsWithConfigDirTemplate";
export * from "../compiler/internal/project/tsconfigExtendsFileCandidates";
export * from "../plugin/internal/load/isRelativePluginSpecifier";
