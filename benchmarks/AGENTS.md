# Benchmarks

`benchmarks/` holds the performance, graph and evidence harnesses. Run and publish them under the [benchmark](../.agents/skills/benchmark/SKILL.md) skill.

In the performance and graph harnesses, a CLI entry in `src/executable` imports one `TtscBenchmark*` owner and calls `main()`, within 12 lines. Every other module exports, from a file of its name, one `TtscBenchmark*` class or namespace, or one `ITtscBenchmark*` interface with its companion namespace. Never export a standalone function, constant, enum or type alias.

Document each member's role and each field's unit and default. Run the README's strict type check before committing.
