module github.com/samchon/ttsc/packages/ttsc/tools/shim_audit

go 1.27

require (
	github.com/samchon/ttsc/packages/ttsc/tools/bridgetypes v0.0.0
	golang.org/x/tools v0.52.0
)

require (
	golang.org/x/mod v0.42.0 // indirect
	golang.org/x/sync v0.24.0 // indirect
)

replace github.com/samchon/ttsc/packages/ttsc/tools/bridgetypes => ../bridgetypes
