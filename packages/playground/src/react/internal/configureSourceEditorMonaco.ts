import { DEFAULT_PLAYGROUND_COMPILER_OPTIONS } from "../../compiler/DEFAULT_PLAYGROUND_COMPILER_OPTIONS";
import type { EditorExtraLibs, IEditorLibTarget } from "./EditorExtraLibs";

/**
 * Subset of Monaco's TypeScript language defaults configured on editor mount.
 *
 * @evidence contracts/common.md#principled-implementation Mirrors Monaco's documented typescriptDefaults methods and enum values required by SourceEditor.
 * @evidence contracts/common.md#clear-and-simple-design Isolates Monaco configuration from React rendering so mount options are unit-tested without loading Monaco.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Production passes the real Monaco instance; tests supply a plain double without monkey-patching.
 * @evidence contracts/common.md#meaningful-documentation Native prose states Monaco subset scope under the documentation skill.
 */
export interface ISourceEditorMonaco {
  readonly languages: {
    readonly typescript: {
      readonly ScriptTarget: { readonly ESNext: number };
      readonly ModuleKind: { readonly ESNext: number };
      readonly ModuleResolutionKind: { readonly NodeJs: number };
      readonly typescriptDefaults: IEditorLibTarget & {
        /** Apply TypeScript compiler options to Monaco's preview service. */
        setCompilerOptions(options: Record<string, unknown>): void;

        /** Configure Monaco diagnostic filters for preview editing. */
        setDiagnosticsOptions(options: Record<string, unknown>): void;
      };
    };
  };
}

/**
 * Configure Monaco's TypeScript defaults for `SourceEditor` and attach the
 * active {@link EditorExtraLibs} registry.
 *
 * @evidence contracts/common.md#principled-implementation Applies DEFAULT_PLAYGROUND_COMPILER_OPTIONS with skipLibCheck and TS2307 preview suppression, then attaches the current extra-lib registry.
 * @evidence contracts/common.md#clear-and-simple-design Pure mount wiring extracted from SourceEditor so Monaco defaults and registry attachment are verified without a browser.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses Monaco's documented public APIs without patching editor internals.
 * @evidence contracts/common.md#meaningful-documentation Native prose states compiler/diagnostic configuration and attachment ordering under the documentation skill.
 */
export function configureSourceEditorMonaco(
  monaco: ISourceEditorMonaco,
  libs: Pick<EditorExtraLibs, "attach">,
): void {
  const { typescript } = monaco.languages;
  const tsd = typescript.typescriptDefaults;
  tsd.setCompilerOptions({
    target: typescript.ScriptTarget.ESNext,
    module: typescript.ModuleKind.ESNext,
    moduleResolution: typescript.ModuleResolutionKind.NodeJs,
    esModuleInterop: DEFAULT_PLAYGROUND_COMPILER_OPTIONS.esModuleInterop,
    strict: DEFAULT_PLAYGROUND_COMPILER_OPTIONS.strict,
    experimentalDecorators:
      DEFAULT_PLAYGROUND_COMPILER_OPTIONS.experimentalDecorators,
    allowNonTsExtensions: true,
    // External .d.ts packs (typia, etc.) routinely reference transitive types
    // Monaco cannot reach (deep paths in JSDoc, optional peers). skipLibCheck
    // keeps the editor lean by not type-checking the lib pack.
    skipLibCheck: true,
  });
  tsd.setDiagnosticsOptions({
    noSemanticValidation: false,
    noSyntaxValidation: false,
    diagnosticCodesToIgnore: [
      // 2307: Cannot find module — JSDoc-only stubbed deps still occasionally
      //       leak through Monaco's module resolution.
      2307,
    ],
  });
  libs.attach(tsd);
}
