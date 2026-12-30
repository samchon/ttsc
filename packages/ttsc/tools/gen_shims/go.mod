module github.com/samchon/ttsc/packages/ttsc/tools/gen_shims

go 1.27

require (
	github.com/go-json-experiment/json v0.0.0-20260214004413-d219187c3433
	github.com/samchon/ttsc/packages/ttsc/tools/bridgetypes v0.0.0
	golang.org/x/text v0.35.0
	golang.org/x/tools v0.52.0
)

require (
	golang.org/x/mod v0.42.0 // indirect
	golang.org/x/sync v0.24.0 // indirect
)

replace github.com/samchon/ttsc/packages/ttsc/tools/bridgetypes => ../bridgetypes
