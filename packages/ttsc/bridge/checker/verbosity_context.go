// gen_shims:hand-maintained

package checker

import innerchecker "github.com/microsoft/TypeScript/tsc/internal/checker"

// VerbosityContext controls expansion in checker formatting calls. Pass nil
// for ordinary output or a fresh context with Level zero to check whether a
// hover can expand. Read CanIncreaseVerbosity and Truncated after the call.
//
// @evidence contracts/common.md#principled-implementation The compiler receives its own context and updates the flags on that same instance.
// @evidence contracts/common.md#clear-and-simple-design The alias names the optional argument of TypeToStringEx and the other hover formatting methods.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The bridge sets no size or depth limits.
// @evidence contracts/common.md#meaningful-documentation The summary distinguishes nil from level zero and names both output flags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The record touches no file or process.
// @evidenceExclude contracts/performance.md#efficient-algorithms No conversion runs.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A type alias prepares no work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the context.
type VerbosityContext = innerchecker.VerbosityContext
