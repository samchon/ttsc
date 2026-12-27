// gen_shims:hand-maintained

package core

import innercore "github.com/microsoft/TypeScript/tsc/internal/core"

// ProjectReference describes a project dependency for tsoptions.NewParsedCommandLine.
// Path is normalized and OriginalPath preserves the spelling in the config.
//
// @evidence contracts/common.md#principled-implementation The alias preserves the upstream reference and its circularity flag.
// @evidence contracts/common.md#clear-and-simple-design Callers can construct the slice of reference pointers the parser accepts.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The compiler reads the caller's records directly.
// @evidence contracts/common.md#meaningful-documentation The summary distinguishes the two path fields.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The alias resolves no paths.
// @evidenceExclude contracts/performance.md#efficient-algorithms No conversion runs.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A type alias prepares no work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the slice and its records.
type ProjectReference = innercore.ProjectReference

// BuildOptions receives the options parsed by tsoptions.ParseBuildOptions.
// Pass a pointer and keep using that instance for subsequent options.
//
// @evidence contracts/common.md#principled-implementation The original record retains the compiler's distinction between absent and explicit flags.
// @evidence contracts/common.md#clear-and-simple-design ParseBuildOptions writes directly into the record a plugin allocates.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The alias duplicates no option schema.
// @evidence contracts/common.md#meaningful-documentation The pointer preserves the compiler record's no-copy contract.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Naming the record touches no native resource.
// @evidenceExclude contracts/performance.md#efficient-algorithms No conversion runs.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A type alias prepares no work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the parsed options.
type BuildOptions = innercore.BuildOptions

// TypeAcquisition receives the include and exclude lists and flags parsed
// by tsoptions.ParseTypeAcquisition.
//
// @evidence contracts/common.md#principled-implementation The alias gives the parser its original destination type.
// @evidence contracts/common.md#clear-and-simple-design The plugin can allocate the destination before parsing the first field.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No local option defaults override the compiler.
// @evidence contracts/common.md#meaningful-documentation The summary identifies the fields and writer.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The alias performs no file or process operations.
// @evidenceExclude contracts/performance.md#efficient-algorithms No conversion runs.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A type alias prepares no work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The parsed lists belong to the caller.
type TypeAcquisition = innercore.TypeAcquisition

// ScriptTarget is the compiler's language target and the key of the library
// table returned by tsoptions.TargetToLibMap.
//
// @evidence contracts/common.md#principled-implementation Each key below is the upstream constant, including the two latest-version aliases.
// @evidence contracts/common.md#clear-and-simple-design A caller can use a target from CompilerOptions directly in the table.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No copied ordinals fix a compiler version in the bridge.
// @evidence contracts/common.md#meaningful-documentation The summary names the table that consumes these keys.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The target has no native boundary.
// @evidenceExclude contracts/performance.md#efficient-algorithms No conversion runs.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A type alias prepares no work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A scalar retains no resources.
type ScriptTarget = innercore.ScriptTarget

const (
  ScriptTargetNone           = innercore.ScriptTargetNone
  ScriptTargetES5            = innercore.ScriptTargetES5
  ScriptTargetES2015         = innercore.ScriptTargetES2015
  ScriptTargetES2016         = innercore.ScriptTargetES2016
  ScriptTargetES2017         = innercore.ScriptTargetES2017
  ScriptTargetES2018         = innercore.ScriptTargetES2018
  ScriptTargetES2019         = innercore.ScriptTargetES2019
  ScriptTargetES2020         = innercore.ScriptTargetES2020
  ScriptTargetES2021         = innercore.ScriptTargetES2021
  ScriptTargetES2022         = innercore.ScriptTargetES2022
  ScriptTargetES2023         = innercore.ScriptTargetES2023
  ScriptTargetES2024         = innercore.ScriptTargetES2024
  ScriptTargetES2025         = innercore.ScriptTargetES2025
  ScriptTargetES2026         = innercore.ScriptTargetES2026
  ScriptTargetESNext         = innercore.ScriptTargetESNext
  ScriptTargetJSON           = innercore.ScriptTargetJSON
  ScriptTargetLatest         = innercore.ScriptTargetLatest
  ScriptTargetLatestStandard = innercore.ScriptTargetLatestStandard
)

// UTF16Offset measures the scanner's character position within a line in
// UTF-16 code units. A non-BMP character occupies two units.
//
// @evidence contracts/common.md#principled-implementation The offset keeps the compiler's unit across position conversions.
// @evidence contracts/common.md#clear-and-simple-design The same type serves the scanner's input and result.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The bridge performs no independent character counting.
// @evidence contracts/common.md#meaningful-documentation The example distinguishes code units from code points.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The offset is independent of native file encodings.
// @evidenceExclude contracts/performance.md#efficient-algorithms No conversion runs.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A type alias prepares no work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A scalar retains no resources.
type UTF16Offset = innercore.UTF16Offset

// LanguageVariant selects standard or JSX identifier rules in the scanner.
//
// @evidence contracts/common.md#principled-implementation The constants below preserve the two compiler modes.
// @evidence contracts/common.md#clear-and-simple-design IsIdentifierText and IsIdentifierPartEx take the same discriminator.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Only the compiler interprets identifier characters.
// @evidence contracts/common.md#meaningful-documentation The summary identifies what the mode controls.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The mode has no native boundary.
// @evidenceExclude contracts/performance.md#efficient-algorithms No conversion runs.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A type alias prepares no work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A scalar retains no resources.
type LanguageVariant = innercore.LanguageVariant

const (
  LanguageVariantStandard = innercore.LanguageVariantStandard
  LanguageVariantJSX      = innercore.LanguageVariantJSX
)
