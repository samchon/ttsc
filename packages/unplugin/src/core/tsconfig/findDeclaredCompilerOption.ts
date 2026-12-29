import { TsconfigReadTransaction } from "./TsconfigReadTransaction";
import { findDeclaredValue } from "./findDeclaredValue";

/**
 * Locate one compiler option while retaining its declaring directory.
 *
 * A declared null clears the option and is no value. Every other own value is
 * returned as it is, and the caller decides whether it is usable. An optional
 * decoded-source map or graph transaction belongs to one caller read;
 * independent option searches retain their selectors and physical ancestry
 * contexts.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The selector tells an own value, an own null and no declaration apart, so
 *   the shared reader merges them as the compiler does and keeps the directory.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   This adapter owns compilerOptions lookup while shared traversal owns config
 *   precedence and caller-specific readers own value validation.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Native declaring-directory spelling comes from the shared config walk;
 *   unknown option values remain unconverted until their semantic reader acts.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Unknown option values are retained rather than replaced by a fabricated
 *   value chosen to make generated configuration pass.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs explain the declaring anchor and the meaning of null,
 *   the facts a template-path reader needs beyond the return type.
 * @evidence contracts/performance.md#efficient-algorithms
 *   One own-key selector delegates contextual memoized inheritance. Acyclic
 *   shared nodes select once per query; source/identity witnesses follow
 *   accumulated subtree volume. A graph transaction shares native observations.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   A supplied graph transaction shares decoded sources, identities and extends
 *   observations across keys; a legacy map shares decoding. Selections remain
 *   query-local and ancestry-qualified; changed inputs require a fresh owner.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   Its Set is local to the call.
 */
export function findDeclaredCompilerOption(
  tsconfig: string,
  key: string,
  configs?: Map<string, unknown> | TsconfigReadTransaction,
): { baseDir: string; value: unknown } | null {
  const declared = findDeclaredValue(
    tsconfig,
    (parsed) => {
      const options = (parsed as { compilerOptions?: Record<string, unknown> })
        .compilerOptions;
      if (
        typeof options !== "object" ||
        options === null ||
        Array.isArray(options) ||
        !Object.prototype.hasOwnProperty.call(options, key)
      )
        return undefined;
      const value = options[key];
      return value === null ? null : { value };
    },
    new Set(),
    undefined,
    configs,
  );
  return declared === null
    ? null
    : { baseDir: declared.baseDir, value: declared.value.value };
}
