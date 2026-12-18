module github.com/microsoft/typescript-go/shim/bundled

go 1.27

require (
	github.com/microsoft/TypeScript/tsc/shim/bundled v0.0.0
	github.com/microsoft/TypeScript/tsc/shim/tspath v0.0.0
	github.com/microsoft/TypeScript/tsc/shim/vfs v0.0.0
)

require (
	github.com/microsoft/TypeScript/tsc v0.0.0-20261217180605-715a8bf8d11b // indirect
	golang.org/x/sync v0.25.0 // indirect
	golang.org/x/sys v0.50.0 // indirect
)

replace github.com/microsoft/TypeScript/tsc/shim/bundled => ../../bridge/bundled

replace github.com/microsoft/TypeScript/tsc/shim/tspath => ../../bridge/tspath

replace github.com/microsoft/TypeScript/tsc/shim/vfs => ../../bridge/vfs
