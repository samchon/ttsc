// gen_shims:hand-maintained

package checker

import innerchecker "github.com/microsoft/TypeScript/tsc/internal/checker"

// NodeBuilderContext is the checker state for one node builder scope.
// The checker initializes its private fields. Use WithNodeBuilderContext
// to run a conversion while the builder owns the active scope.
//
// @evidence contracts/common.md#principled-implementation The alias preserves the context type used by the upstream symbol tracker.
// @evidence contracts/common.md#clear-and-simple-design The public name leaves initialization and stack management with the checker.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No private fields are copied or accessed.
// @evidence contracts/common.md#meaningful-documentation The summary identifies the scope owner and conversion entry point.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The alias has no filesystem or process boundary.
// @evidenceExclude contracts/performance.md#efficient-algorithms A type alias performs no conversion.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The declaration computes no value.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The alias stores no context.
type NodeBuilderContext = innerchecker.NodeBuilderContext
