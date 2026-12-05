param(
  [Parameter(Mandatory)][long[]]$BuildRun,
  [Parameter(Mandatory)][long[]]$LegacyRun,
  [Parameter(Mandatory)][long[]]$TestRun,
  [Parameter(Mandatory)][string]$ObservationRoot,
  [string]$Repository = 'samchon/ttsc'
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'test-ci-observations.ps1')
$coverage = Get-TestCiCoverage
$unitLedger = Join-Path $PSScriptRoot '../../../tests/test-e2e/migration/unit-transfers.json'
$unitLedgerDigest = (Get-FileHash -LiteralPath $unitLedger -Algorithm SHA256).Hash.ToLowerInvariant()

function Get-ActionsJson([string]$Endpoint) {
  $result = gh api "repos/$Repository/actions/$Endpoint"
  if ($LASTEXITCODE -ne 0) { throw "Cannot read Actions endpoint $Endpoint" }
  return ($result | ConvertFrom-Json)
}

function Get-ActionsJobs([long]$RunId) {
  return (Get-ActionsJson "runs/$RunId/attempts/1/jobs?per_page=100").jobs
}

function Get-RequestedRun([long]$RunId, [string]$Name) {
  try {
    return Get-ActionsJson "runs/$RunId"
  } catch {
    return [pscustomobject]@{
      id = $RunId
      name = $Name
      status = 'unavailable'
      lookupFailure = $_.Exception.Message
    }
  }
}

function Require-Success($Entries, [string]$Name) {
  $matches = @($Entries | Where-Object name -CEQ $Name)
  if ($matches.Count -ne 1 -or $matches[0].conclusion -ne 'success') {
    throw "Missing successful verdict for $Name"
  }
  return $matches[0]
}

function Get-Seconds($Start, $End) {
  return ([datetimeoffset]$End - [datetimeoffset]$Start).TotalSeconds
}

function Get-LastCompletion($Entries) {
  return ($Entries.completed_at | Sort-Object | Select-Object -Last 1)
}

function Get-GoCacheSaveSeconds($Job) {
  $seconds = 0
  foreach ($step in ($Job.steps | Where-Object {
    $_.name -in @('Save Built Go Modules and Objects', 'Save Completed Native Go Caches') -and
    $_.conclusion -ne 'skipped' -and $_.started_at -and $_.completed_at
  })) {
    $seconds += Get-Seconds $step.started_at $step.completed_at
  }
  return $seconds
}

function Read-Profile($Run, [string]$Prefix, [string]$Cell) {
  $folder = Get-ObservationFolder $Run $Prefix $Cell
  $profile = Read-TestCiProfile $folder @{
    suite = $Prefix
    cell = $Cell
    head = $Run.head_sha
    run = $Run.id
    event = $Run.event
    attempt = '1'
  }
  if ($profile.node.request -cne $coverage.boundary.$Cell.node -or $profile.cache.mode -cnotin @('normal', 'cold')) {
    throw "Unexpected runtime or cache request in $folder"
  }
  return $profile
}

function Get-ObservationFolder($Run, [string]$Prefix, [string]$Cell) {
  return (Join-Path (Join-Path $ObservationRoot ([string]$Run.id)) "$Prefix-observations-$Cell-1")
}

function Read-RunnerObservations([string]$Folder, [switch]$Legacy) {
  $root = (Get-Item -LiteralPath $Folder -ErrorAction Stop).FullName
  $started = @{}
  $batchStarts = @{}
  $batches = @{}
  $fallback = [System.Collections.Generic.List[object]]::new()
  $events = '"event":"process-(?:start|result)"'
  if ($Legacy) { $events += '|"event":"(?:test-invocation|test-result|scenario-result)"' }
  foreach ($file in (Get-ChildItem -LiteralPath $root -Recurse -File -Filter '*.jsonl')) {
    foreach ($line in [IO.File]::ReadLines($file.FullName)) {
      if ($line -notmatch $events) { continue }
      $row = ConvertFrom-Json -InputObject $line
      $invocation = "$($row.instance)/$($row.invocation)"
      if ($row.event -eq 'process-start' -or ($row.event -eq 'process-result' -and $row.started)) {
        if (-not $row.instance -or -not $row.invocation -or $row.pid -le 0 -or -not $row.argv.Count) { continue }
        $started[$invocation] = ($row.argv[0] -split '[\\/]')[-1]
      } elseif ($row.event -eq 'scenario-result' -and $row.data.suite -ceq 'legacy:scenarios') {
        $fallback.Add($row.data)
      } elseif ($row.data.name -cmatch '^test_e2e_\w+_batch$') {
        $name = $row.data.name
        if ($row.event -eq 'test-invocation') {
          $batchStarts[$invocation] = $row.at
        } else {
          if ($batches.ContainsKey($name)) { throw "Duplicate legacy batch $name in $Folder" }
          $start = $batchStarts[$invocation]
          if (-not $start) { throw "No start for legacy batch $name in $Folder" }
          $batches[$name] = [pscustomobject]@{
            Name = $name
            Outcome = $row.data.outcome
            Seconds = Get-Seconds $start $row.at
          }
        }
      }
    }
  }
  return [pscustomobject]@{
    Batches = $batches
    Fallback = $fallback
    Launches = [pscustomobject]@{
      ObservedStarts = $started.Count
      ByCommand = @($started.Values | Group-Object | Sort-Object Count -Descending | Select-Object Name, Count)
      IncompleteWriters = @(Get-ChildItem -LiteralPath $root -Recurse -File -Filter '*.jsonl.integrity' | ForEach-Object { $_.FullName.Substring($root.Length + 1) })
    }
  }
}

function Read-BoundaryOutcomes($Run, [string]$Cell, $Profile) {
  $folder = Get-ObservationFolder $Run 'boundary' $Cell
  $receipts = Read-TestCiBoundaryReceipts $folder $Profile $coverage.boundary.$Cell
  $observed = Read-RunnerObservations $folder
  return [pscustomobject]@{
    Sdk = $receipts.Sdk
    Targets = @($receipts.Targets)
    Cases = @($receipts.Cases | Sort-Object elapsedMs -Descending | Select-Object id, status, reason, elapsedMs)
    Launches = $observed.Launches
  }
}

function Read-LegacyBatches($Run, [string]$Cell) {
  $folder = Get-ObservationFolder $Run 'e2e' $Cell
  $observed = Read-RunnerObservations $folder -Legacy
  foreach ($batch in $coverage.legacy.batches) {
    $name = "test_e2e_${batch}_batch"
    $expectation = if ($batch -eq 'evidence' -and $Cell -eq 'linux-x64-typescript-7.1') { 'skipped' } else { 'returned' }
    if ($observed.Batches[$name].Outcome -ne $expectation) { throw "Missing $expectation result for $name in $Cell" }
  }
  if ($observed.Batches.Count -ne $coverage.legacy.batches.Count) { throw "Unexpected legacy batch in $Cell" }
  $expected = foreach ($id in $coverage.legacy.fallback) {
    $skip = $coverage.legacy.skips.$id
    if ($Cell -cin $skip.cells) {
      @{ id = $id; skipReason = 'Legacy callback returned false'; skipRequired = ($skip.required -or $Cell -cin $skip.requiredCells) }
    } else {
      @{ id = $id }
    }
  }
  $actual = foreach ($receipt in $observed.Fallback) {
    @{ id = $receipt.id; status = $receipt.outcome; reason = $receipt.reason }
  }
  Assert-TestCiCaseOutcomes $expected $actual
  return [pscustomobject]@{
    Batches = @($observed.Batches.Values | Sort-Object Seconds -Descending)
    FallbackCases = @($observed.Fallback | Sort-Object elapsedMs -Descending | Select-Object id, outcome, reason, elapsedMs)
    Launches = $observed.Launches
  }
}

function Compare-Run($Build, $Legacy, $Test) {
  $runs = @($Build, $Legacy, $Test)
  $start = $runs.created_at | Sort-Object | Select-Object -First 1
  if (@($runs.head_sha | Select-Object -Unique).Count -ne 1 -or (Get-Seconds $start ($runs.created_at | Sort-Object | Select-Object -Last 1)) -gt 60) {
    throw 'Run IDs must belong to the same workflow cohort for one PR head'
  }
  if (@($runs | Where-Object { $_.event -ne 'pull_request' -or $_.run_attempt -ne 1 -or $_.conclusion -ne 'success' }).Count) {
    throw 'The three runs must be successful first-attempt PR validations'
  }

  $units = @(Get-ActionsJobs $Test.id)
  $legacyJobs = @(Get-ActionsJobs $Legacy.id)
  $buildJob = Require-Success (Get-ActionsJobs $Build.id) 'build'
  $unitJobs = @('win32-x64', 'linux-x64', 'darwin-arm64' | ForEach-Object {
    $job = Require-Success $units "test ($_)"
    Require-Success $job.steps 'Run pnpm run test:go' | Out-Null
    Require-Success $job.steps 'Run pnpm run test:go:7.1' | Out-Null
    Require-Success $job.steps 'Run pnpm run test:units' | Out-Null
    Require-Success $job.steps 'Require migrated unit outcomes' | Out-Null
    if ($_ -eq 'linux-x64') { Require-Success $job.steps 'Run pnpm run test:go:race' | Out-Null }
    $job
  })
  $gate = Require-Success $units 'verify boundary receipts'
  $cellResults = foreach ($entry in $coverage.boundary.PSObject.Properties) {
    $cell = $entry.Name
    $beforeJob = Require-Success $legacyJobs "e2e ($cell, Node $($entry.Value.node))"
    $afterJob = if ($cell -eq 'win32-x64') { $unitJobs[0] } else { Require-Success $units "boundaries ($cell)" }
    $before = Read-Profile $Legacy 'e2e' $cell
    $after = Read-Profile $Test 'boundary' $cell
    if ($before.checkout -ne $after.checkout -or $before.node.version -ne $after.node.version -or $before.go -ne $after.go -or $before.runner.platform -ne $after.runner.platform -or $before.runner.arch -ne $after.runner.arch -or $before.runner.image -ne $after.runner.image -or $before.runner.version -ne $after.runner.version) {
      throw "Different checkout, runtime, SDK, or hosted image for $cell"
    }
    if ($cell -in @('win32-x64', 'linux-x64-typescript-7.1') -and (-not $after.secondGo -or $before.secondGo -ne $after.secondGo)) {
      throw "Different or missing delegated Go SDK for $cell"
    }
    if ($before.cache.mode -ne $after.cache.mode -or $before.cache.goMatch -ne $after.cache.goMatch -or $before.cache.pnpmHit -ne $after.cache.pnpmHit) {
      throw "Different restored dependency caches for $cell"
    }
    if ($before.cache.mode -eq 'cold' -and ($before.cache.goMatch -or $before.cache.pnpmHit)) {
      throw "A cold profile restored dependency data for $cell"
    }

    $beforeStep = Require-Success $beforeJob.steps 'Run pnpm test:e2e'
    $afterStep = Require-Success $afterJob.steps 'Run compatibility boundaries'
    $oldCases = Read-LegacyBatches $Legacy $cell
    $newCases = Read-BoundaryOutcomes $Test $cell $after
    if ($newCases.Sdk.compiler.version -notmatch '^7\.0\.' -or $after.workspaceCompiler.version -notmatch '^7\.0\.') {
      throw "Candidate lacks the verified 7.0 workspace and installation for $cell"
    }
    if ($cell -eq 'linux-x64-typescript-7.1') {
      $oldHead = $before.workspaceCompiler.gitHead
      $newTarget = @($newCases.Targets | Where-Object line -EQ '7.1')
      if (-not $oldHead -or -not $newTarget.Count -or @($newTarget | Where-Object { $_.gitHead -ne $oldHead -or $_.version -ne $before.workspaceCompiler.version }).Count) {
        throw "Different or missing installed nightly identity for $cell"
      }
    } elseif ($before.workspaceCompiler.version -ne $after.workspaceCompiler.version) {
      throw "Different workspace compiler for $cell"
    }
    [pscustomobject]@{
      Cell = $cell
      Checkout = $after.checkout
      Profile = $after.cache.mode
      Legacy = [pscustomobject]@{
        Environment = $before
        Executions = $oldCases
        SetupSeconds = Get-Seconds $beforeJob.started_at $beforeStep.started_at
        GoCacheSaveSeconds = Get-GoCacheSaveSeconds $beforeJob
        TestSeconds = Get-Seconds $beforeStep.started_at $beforeStep.completed_at
        RunnerSeconds = Get-Seconds $beforeJob.started_at $beforeJob.completed_at
        Verdict = $beforeJob.completed_at
        Link = $beforeJob.html_url
      }
      Candidate = [pscustomobject]@{
        Environment = $after
        Executions = $newCases
        SetupSeconds = Get-Seconds $afterJob.started_at $afterStep.started_at
        GoCacheSaveSeconds = Get-GoCacheSaveSeconds $afterJob
        TestSeconds = Get-Seconds $afterStep.started_at $afterStep.completed_at
        RunnerSeconds = Get-Seconds $afterJob.started_at $afterJob.completed_at
        Verdict = $afterJob.completed_at
        Link = $afterJob.html_url
      }
    }
  }
  $cacheModes = @($cellResults.Profile | Select-Object -Unique)
  $checkouts = @($cellResults.Checkout | Select-Object -Unique)
  if ($cacheModes.Count -ne 1 -or $checkouts.Count -ne 1) { throw 'Mixed cell profiles in one cohort' }
  foreach ($platform in @('win32-x64', 'linux-x64', 'darwin-arm64')) {
    Assert-TestCiUnitTransfers (Get-ObservationFolder $Test 'unit' $platform) @{
      checkout = $checkouts[0]
      run = $Test.id
      attempt = '1'
      host = $platform
      ledger = $unitLedgerDigest
    }
  }

  # The legacy unit share ends with its last test step. The cache save runs only
  # on a cache miss, so counting it would move the floor with cache state.
  $unitFloor = Get-LastCompletion ($unitJobs[0].steps | Where-Object {
    $_.conclusion -eq 'success' -and $_.name -in @('Run pnpm run test:go', 'Run pnpm run test:go:7.1', 'Run pnpm run test:units')
  })
  $sharedJobs = @($buildJob, $unitJobs[1], $unitJobs[2])
  $legacyEnd = @($unitFloor, (Get-LastCompletion $sharedJobs), ($cellResults.Legacy.Verdict | Sort-Object | Select-Object -Last 1)) | Sort-Object | Select-Object -Last 1
  $candidateEnd = Get-LastCompletion (@($buildJob) + $units)
  $legacyRunnerSeconds = (Get-Seconds $unitJobs[0].started_at $unitFloor) + ($cellResults.Legacy.RunnerSeconds | Measure-Object -Sum).Sum
  $legacyRunnerSeconds += ($sharedJobs | ForEach-Object { Get-Seconds $_.started_at $_.completed_at } | Measure-Object -Sum).Sum
  $candidateRunnerSeconds = ((@($buildJob) + $units) | ForEach-Object { Get-Seconds $_.started_at $_.completed_at } | Measure-Object -Sum).Sum

  $otherRuns = (Get-ActionsJson "runs?head_sha=$($Test.head_sha)&event=pull_request&per_page=100").workflow_runs |
    Where-Object { $_.id -notin $runs.id }
  $otherJobs = @($otherRuns | ForEach-Object { Get-ActionsJobs $_.id })
  $otherEnd = if (@($otherRuns | Where-Object { $_.status -ne 'completed' -or $_.run_attempt -ne 1 }).Count -eq 0) {
    Get-LastCompletion $otherJobs
  }
  $wholeLegacy = if ($otherEnd) {
    Get-Seconds $start (@($legacyEnd, $otherEnd) | Sort-Object | Select-Object -Last 1)
  }
  $wholeCandidate = if ($otherEnd) {
    Get-Seconds $start (@($candidateEnd, $otherEnd) | Sort-Object | Select-Object -Last 1)
  }
  return [pscustomobject]@{
    Head = $Test.head_sha
    Checkout = $checkouts[0]
    Profile = $cacheModes[0]
    Started = $start
    LegacyVerdict = $legacyEnd
    CandidateVerdict = $candidateEnd
    BoundaryReceiptVerdict = $gate.completed_at
    LegacySeconds = Get-Seconds $start $legacyEnd
    CandidateSeconds = Get-Seconds $start $candidateEnd
    LegacyRunnerMinutes = $legacyRunnerSeconds / 60
    CandidateRunnerMinutes = $candidateRunnerSeconds / 60
    OtherWorkflows = @($otherRuns | Select-Object name, conclusion, run_attempt, html_url)
    WholeActionsLegacySeconds = $wholeLegacy
    WholeActionsCandidateSeconds = $wholeCandidate
    Cells = @($cellResults)
  }
}

function Measure-Cohort([double[]]$Values) {
  if ($Values.Count -eq 0) { return $null }
  $sorted = $Values | Sort-Object
  $low = [int][Math]::Floor(($Values.Count - 1) / 2)
  $high = [int][Math]::Floor($Values.Count / 2)
  return @{ Minimum = $sorted[0]; Median = ($sorted[$low] + $sorted[$high]) / 2; Maximum = $sorted[-1] }
}

if ($BuildRun.Count -ne $LegacyRun.Count -or $LegacyRun.Count -ne $TestRun.Count -or @($TestRun | Select-Object -Unique).Count -ne $TestRun.Count) {
  throw 'Supply the same number of build, legacy, and unique test workflow run IDs'
}

$excluded = @()
$included = @(for ($i = 0; $i -lt $TestRun.Count; ++$i) {
  $build = Get-RequestedRun $BuildRun[$i] 'build'
  $legacy = Get-RequestedRun $LegacyRun[$i] 'e2e'
  $test = Get-RequestedRun $TestRun[$i] 'test'
  $runs = @($build, $legacy, $test)
  try {
    $unavailable = @($runs | Where-Object lookupFailure)
    if ($unavailable.Count) {
      throw ($unavailable.lookupFailure -join ', ')
    }
    if ($build.path -ne '.github/workflows/build.yml' -or $legacy.path -ne '.github/workflows/e2e.yml' -or $test.path -ne '.github/workflows/test.yml') {
      throw 'Unexpected workflow paths for the three runs'
    }
    Compare-Run $build $legacy $test
  } catch {
    $excluded += [pscustomobject]@{
      Runs = @($runs | Select-Object name, id, head_sha, status, conclusion, run_attempt)
      Reason = $_.Exception.Message
    }
  }
})
$normal = @($included | Where-Object Profile -EQ 'normal')
$cold = @($included | Where-Object Profile -EQ 'cold')
$wholeActions = @($normal | Where-Object { $null -ne $_.WholeActionsCandidateSeconds })
$before = Measure-Cohort $normal.LegacySeconds
$after = Measure-Cohort $normal.CandidateSeconds
$reduction = if ($before -and $after) { 1 - $after.Median / $before.Median }
[pscustomobject]@{
  NormalPairs = $normal
  ColdPairs = $cold
  ExcludedPairs = $excluded
  LegacyFirstPartySeconds = $before
  CandidateFirstPartySeconds = $after
  WholeActionsPairs = $wholeActions.Count
  LegacyWholeActionsSeconds = Measure-Cohort $wholeActions.WholeActionsLegacySeconds
  CandidateWholeActionsSeconds = Measure-Cohort $wholeActions.WholeActionsCandidateSeconds
  LegacyRunnerMinutes = Measure-Cohort $normal.LegacyRunnerMinutes
  CandidateRunnerMinutes = Measure-Cohort $normal.CandidateRunnerMinutes
  FirstPartyMedianReduction = $reduction
  TimingTargetMet = @($normal.Head | Select-Object -Unique).Count -ge 5 -and $cold.Count -gt 0 -and $reduction -ge 0.5
} | ConvertTo-Json -Depth 10
