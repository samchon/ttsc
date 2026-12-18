module github.com/samchon/ttsc/packages/ttsc

go 1.27

// Maintained shim sub-modules are resolved by these package-local replacements.
// Their pinned typescript-go dependency is resolved through the Go module cache;
// a sibling go.work or local upstream checkout is not required.
replace (
	github.com/microsoft/typescript-go/shim/ast => ./shim/ast
	github.com/microsoft/typescript-go/shim/astnav => ./shim/astnav
	github.com/microsoft/typescript-go/shim/bundled => ./shim/bundled
	github.com/microsoft/typescript-go/shim/checker => ./shim/checker
	github.com/microsoft/typescript-go/shim/compiler => ./shim/compiler
	github.com/microsoft/typescript-go/shim/core => ./shim/core
	github.com/microsoft/typescript-go/shim/diagnosticwriter => ./shim/diagnosticwriter
	github.com/microsoft/typescript-go/shim/lsp => ./shim/lsp
	github.com/microsoft/typescript-go/shim/parser => ./shim/parser
	github.com/microsoft/typescript-go/shim/printer => ./shim/printer
	github.com/microsoft/typescript-go/shim/scanner => ./shim/scanner
	github.com/microsoft/typescript-go/shim/stringutil => ./shim/stringutil
	github.com/microsoft/typescript-go/shim/tsoptions => ./shim/tsoptions
	github.com/microsoft/typescript-go/shim/tspath => ./shim/tspath
	github.com/microsoft/typescript-go/shim/vfs => ./shim/vfs
	github.com/microsoft/typescript-go/shim/vfs/cachedvfs => ./shim/vfs/cachedvfs
	github.com/microsoft/typescript-go/shim/vfs/osvfs => ./shim/vfs/osvfs
	github.com/microsoft/TypeScript/tsc/shim/ast => ./bridge/ast
	github.com/microsoft/TypeScript/tsc/shim/astnav => ./bridge/astnav
	github.com/microsoft/TypeScript/tsc/shim/bundled => ./bridge/bundled
	github.com/microsoft/TypeScript/tsc/shim/checker => ./bridge/checker
	github.com/microsoft/TypeScript/tsc/shim/compiler => ./bridge/compiler
	github.com/microsoft/TypeScript/tsc/shim/core => ./bridge/core
	github.com/microsoft/TypeScript/tsc/shim/diagnosticwriter => ./bridge/diagnosticwriter
	github.com/microsoft/TypeScript/tsc/shim/lsp => ./bridge/lsp
	github.com/microsoft/TypeScript/tsc/shim/parser => ./bridge/parser
	github.com/microsoft/TypeScript/tsc/shim/printer => ./bridge/printer
	github.com/microsoft/TypeScript/tsc/shim/scanner => ./bridge/scanner
	github.com/microsoft/TypeScript/tsc/shim/stringutil => ./bridge/stringutil
	github.com/microsoft/TypeScript/tsc/shim/transformers => ./bridge/transformers
	github.com/microsoft/TypeScript/tsc/shim/tsoptions => ./bridge/tsoptions
	github.com/microsoft/TypeScript/tsc/shim/tspath => ./bridge/tspath
	github.com/microsoft/TypeScript/tsc/shim/vfs => ./bridge/vfs
	github.com/microsoft/TypeScript/tsc/shim/vfs/cachedvfs => ./bridge/vfs/cachedvfs
	github.com/microsoft/TypeScript/tsc/shim/vfs/osvfs => ./bridge/vfs/osvfs
)

require (
	github.com/microsoft/typescript-go/shim/ast v0.0.0
	github.com/microsoft/typescript-go/shim/bundled v0.0.0
	github.com/microsoft/typescript-go/shim/checker v0.0.0
	github.com/microsoft/typescript-go/shim/compiler v0.0.0
	github.com/microsoft/typescript-go/shim/core v0.0.0
	github.com/microsoft/typescript-go/shim/diagnosticwriter v0.0.0
	github.com/microsoft/typescript-go/shim/parser v0.0.0
	github.com/microsoft/typescript-go/shim/printer v0.0.0
	github.com/microsoft/typescript-go/shim/scanner v0.0.0
	github.com/microsoft/typescript-go/shim/stringutil v0.0.0
	github.com/microsoft/typescript-go/shim/tsoptions v0.0.0
	github.com/microsoft/typescript-go/shim/tspath v0.0.0
	github.com/microsoft/typescript-go/shim/vfs v0.0.0
	github.com/microsoft/typescript-go/shim/vfs/cachedvfs v0.0.0
	github.com/microsoft/typescript-go/shim/vfs/osvfs v0.0.0
	golang.org/x/sys v0.46.0
)

require (
	github.com/go-json-experiment/json v0.0.0-20260623181947-01eb4420fa68 // indirect
	github.com/klauspost/cpuid/v2 v2.2.10 // indirect
	github.com/microsoft/typescript-go v0.0.0-20260708042240-2bd066d87f5b // indirect
	github.com/zeebo/xxh3 v1.1.0 // indirect
	golang.org/x/sync v0.21.0 // indirect
	golang.org/x/text v0.38.0 // indirect
)
