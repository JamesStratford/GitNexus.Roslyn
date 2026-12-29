# GitNexus.Roslyn

[![Compatibility](https://github.com/JamesStratford/GitNexus.Roslyn/actions/workflows/compatibility.yml/badge.svg)](https://github.com/JamesStratford/GitNexus.Roslyn/actions/workflows/compatibility.yml)

A standalone C# companion for GitNexus. Roslyn resolves calls across source
files, including partial classes and overloads. The adapter adds missing
`CALLS` edges while GitNexus builds its graph, before process and impact
analysis. The command-line helper also works on its own.

This is an independent integration. GitNexus is installed separately. The
preload uses an internal ingestion phase and only enables graph writes on
**GitNexus 1.6.12**. Other versions keep their native analysis.

In a [reproducible four-file benchmark](BENCHMARKS.md), GitNexus resolved
7 of 13 expected caller pairs on its own and 13 of 13 with Roslyn. The
adapter added 1.858 seconds to that indexing run.

## Build and test

Use the .NET 10 SDK and Node.js 22.18+ or 24.11+. From this repository run

```sh
node test.mjs
```

The test runner publishes the helper and adapter to `artifacts/adapter` and
exercises those files. The project references Roslyn from the installed SDK.
Tests use temporary C# files and a graph fixture to check overload resolution,
partial declarations, duplicate calls, ambiguous and missing endpoints,
source discovery, conditional compilation, references and signature changes.
Keep the published folder together. It includes the preload, the helper and
its dependencies.

## Inspect C# without GitNexus

Pass a repository or source directory to the published helper. Examples use
PowerShell from this repository.

```powershell
$helper = (Resolve-Path ./artifacts/adapter/Callers.dll).Path
$target = (Resolve-Path ../MyProject).Path
dotnet $helper $target --refs Handle
dotnet $helper $target
```

`--refs` returns JSON sites with paths, lines, symbols and documentation IDs
where available. Use IDs to distinguish overloads. The report includes
method declarations, method groups, explicit constructor calls, event
assignments, implementations and overrides. The unresolved count covers
the requested spelling across overloads.

With only a path, the helper returns a declaration table and indexed call
pairs with source spans. A call row contains the caller index, target index,
start line, start column, end line and end column. Lines start at one,
columns and indices at zero.

For a syntactic snapshot of explicitly public members, pipe a JSON array
of C# source strings to `--surface TYPE`.

```powershell
'["public class Service { public void Run() {} }"]' | dotnet $helper --surface Service
```

The snapshot groups declarations by simple type name. Compare snapshots as
a review aid. Accessor bodies and syntax changes can affect the output and
it cannot establish binary compatibility.

## Add calls to an index

Use a trusted local installation of GitNexus 1.6.12. This PowerShell example
assumes it is installed globally with npm. Run it in a fresh shell and
substitute the target checkout. Use a dedicated checkout for initial testing.

```powershell
$adapter = ([uri](Resolve-Path ./artifacts/adapter/roslyn.mjs).Path).AbsoluteUri
$cli = Join-Path (npm root -g) 'gitnexus/dist/cli/index.js'
Set-Location ../MyProject
$env:GITNEXUS_ROSLYN_ROOT = (Get-Location).Path
$env:GITNEXUS_STREAM_GRAPH_EMIT = '0'
node --import $adapter $cli analyze --index-only --force
```

Check stderr for `[callers] Roslyn added` and verify a known caller in the
resulting graph. Close the shell afterwards. Omit `--force` for subsequent
incremental runs with unchanged settings. Set `GITNEXUS_ROSLYN_DEFINES`
to a semicolon-separated list before analyzing conditional C# sources.
Force a new analysis when the adapter or these symbols change.

## Coverage

- The helper reads C# sources recursively, including tests. It skips hidden
  directories, reparse points, bin, obj, node_modules and packages. It does
  not apply Git ignore rules. Choose a narrow root for large repositories.
- It combines source into a single compilation with framework metadata. It
  does not load the target's project, run generators or resolve third-party
  libraries. Project boundaries, generated types and missing dependencies
  can affect resolution.
- Only ordinary method calls with unique matching graph endpoints are added.
  Existing edges remain. Local functions, reflection, delegate invocation,
  constructors and runtime dispatch are outside the graph supplement.
- A missing compiler or unsupported analyzer can leave a native-only graph.
  Inspect logs before relying on negative results.


## Licence

The code and documentation in this repository are available under the
[MIT licence](LICENSE). This independent project does not bundle GitNexus.
[GitNexus 1.6.12](https://github.com/abhigyanpatwari/GitNexus/blob/v1.6.12/LICENSE)
has its own PolyForm Noncommercial licence. Its terms still apply when
using the analyzer. Roslyn and the .NET SDK retain their respective licences.
