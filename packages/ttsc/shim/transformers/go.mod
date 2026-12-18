module github.com/microsoft/typescript-go/shim/transformers

go 1.27

require github.com/microsoft/TypeScript/tsc/shim/transformers v0.0.0

require (
	github.com/klauspost/compress v1.20.5 // indirect
	github.com/klauspost/cpuid/v2 v2.2.10 // indirect
	github.com/microsoft/TypeScript/tsc v0.0.0-20261217180605-715a8bf8d11b // indirect
	github.com/zeebo/xxh3 v1.1.0 // indirect
	golang.org/x/sync v0.25.0 // indirect
	golang.org/x/sys v0.50.0 // indirect
	golang.org/x/text v0.44.0 // indirect
	github.com/microsoft/TypeScript/tsc/shim/ast v0.0.0
	github.com/microsoft/TypeScript/tsc/shim/printer v0.0.0
)

replace github.com/microsoft/TypeScript/tsc/shim/transformers => ../../bridge/transformers

replace github.com/microsoft/TypeScript/tsc/shim/ast => ../../bridge/ast

replace github.com/microsoft/TypeScript/tsc/shim/printer => ../../bridge/printer
