function Get-TestCiCoverage {
  $file = Join-Path $PSScriptRoot '../../../tests/test-e2e/migration/ci-coverage.json'
  $coverage = Get-Content -LiteralPath $file -Raw -ErrorAction Stop | ConvertFrom-Json
  if ($coverage.version -ne 1 -or @($coverage.boundary.PSObject.Properties).Count -ne 4) {
    throw 'Expected a version 1 CI coverage ledger with four boundary cells'
  }
  return $coverage
}

# A migration record names boundary cases as assertion owners. Without this check
# a case could leave together with its ledger entry while a record still cites it.
function Assert-TestCiCitedBoundaries($Coverage) {
  $folder = Join-Path $PSScriptRoot '../../../tests/test-e2e/migration'
  $planned = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  foreach ($cell in $Coverage.boundary.PSObject.Properties) {
    foreach ($case in $cell.Value.cases) { [void]$planned.Add($case.id) }
  }
  $pattern = '`((?:compiler|evidence|graph|metro|packaging|runtime|source|unplugin)\.[a-z0-9.-]+|utility/[a-z0-9-]+|watch-[a-z0-9.-]+)`'
  $cited = 0
  $problems = @()
  foreach ($record in Get-ChildItem -LiteralPath $folder -Filter '*.md') {
    $text = Get-Content -LiteralPath $record.FullName -Raw -ErrorAction Stop
    foreach ($match in [regex]::Matches($text, $pattern)) {
      ++$cited
      $id = $match.Groups[1].Value
      if (-not $planned.Contains($id)) { $problems += "$($record.Name): $id is not in the coverage ledger" }
    }
  }
  if (-not $cited) { throw 'No migration record cites a boundary ID' }
  if ($problems.Count) { throw (($problems | Sort-Object -Unique) -join "`n") }
}

function Read-TestCiJson([string]$File, [hashtable]$Identity) {
  $observation = Get-Content -LiteralPath $File -Raw -ErrorAction Stop | ConvertFrom-Json
  foreach ($key in $Identity.Keys) {
    if ($null -eq $observation.$key -or [string]$observation.$key -cne [string]$Identity[$key]) {
      throw "Mismatched observation field $key in $File"
    }
  }
  return $observation
}

function Read-TestCiProfile([string]$Folder, [hashtable]$Identity) {
  return Read-TestCiJson (Join-Path $Folder 'ci-profile.json') $Identity
}

function Assert-TestCiCaseOutcomes($Expected, $Observed) {
  $outstanding = [Collections.Generic.Dictionary[string, object]]::new([StringComparer]::Ordinal)
  foreach ($case in $Expected) {
    if ([string]::IsNullOrWhiteSpace($case.id) -or $outstanding.ContainsKey($case.id)) {
      throw "Invalid or duplicated planned case ID: $($case.id)"
    }
    if ($case.skipRequired -and [string]::IsNullOrWhiteSpace($case.skipReason)) {
      throw "Missing reason for required skip: $($case.id)"
    }
    $outstanding.Add($case.id, $case)
  }

  $returned = 0
  foreach ($receipt in $Observed) {
    $id = $receipt.id
    if ([string]::IsNullOrWhiteSpace($id) -or -not $outstanding.ContainsKey($id)) {
      throw "Unplanned or duplicated receipt: $id"
    }
    $case = $outstanding[$id]
    [void]$outstanding.Remove($id)
    if ($receipt.status -ceq 'returned' -and -not $case.skipRequired) {
      ++$returned
    } elseif ($receipt.status -ceq 'skipped') {
      if ([string]::IsNullOrWhiteSpace($case.skipReason) -or $receipt.reason -cne $case.skipReason) {
        throw "Unplanned skip for ${id}: $($receipt.reason)"
      }
    } else {
      throw "Unexpected outcome for ${id}: $($receipt.status)"
    }
  }
  if ($outstanding.Count) {
    throw "Missing receipts: $([string]::Join(', ', ($outstanding.Keys | Sort-Object)))"
  }
  if (-not $returned) { throw 'No selected case passed' }
}

function Read-TestCiBoundaryReceipts([string]$Folder, $Profile, $Plan) {
  $file = Join-Path $Folder 'receipts/candidate-boundaries.jsonl'
  $rows = @(Get-Content -LiteralPath $file -ErrorAction Stop | ConvertFrom-Json)
  $first = $rows[0]
  $last = $rows[-1]
  $expectedPlatform = $Profile.cell -replace '-typescript-7\.1$', ''
  $platform = "$($Profile.runner.platform)-$($Profile.runner.arch)"
  if ($platform -cne $expectedPlatform -or $Profile.node.request -cne $Plan.node -or $first.type -cne 'cell' -or $first.commit -cne $Profile.checkout -or $first.node -cne $Profile.node.version -or $first.attempt -cne $Profile.attempt -or $first.platform -cne $Profile.runner.platform -or $first.arch -cne $Profile.runner.arch) {
    throw "Mismatched tested checkout or runtime in $file"
  }
  if ($last.type -cne 'complete' -or @($rows | Where-Object cell -CNE $Profile.cell).Count) {
    throw "Missing successful completion or mismatched cell in $file"
  }
  if (@($rows | Where-Object type -CEQ 'cell').Count -ne 1 -or @($rows | Where-Object type -CEQ 'complete').Count -ne 1) {
    throw "Duplicated cell or completion record in $file"
  }
  $cases = @($rows | Where-Object type -CEQ 'case')
  Assert-TestCiCaseOutcomes $Plan.cases $cases
  if ($last.cases -ne $cases.Count) { throw "Mismatched completion count in $file" }
  return [pscustomobject]@{
    Sdk = ($rows | Where-Object type -CEQ 'sdk')
    Targets = @($rows | Where-Object type -CEQ 'compiler-target')
    Cases = $cases
  }
}
