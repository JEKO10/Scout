# Scout autopilot loop.
# Runs Claude Code headless, one roadmap item per cycle (see docs/AUTOPILOT.md),
# until all remaining work needs the owner, the roadmap is done, or usage runs out
# for too long. When usage runs out it waits and retries.
#
# Start (from the repo root):
#   powershell -ExecutionPolicy Bypass -File scripts\autopilot.ps1
# Stop: create the file .autopilot\STOP (or press Ctrl+C).

param(
  [int]$RetryMinutes = 30,            # wait after a failed run (usage limit, error)
  [int]$MaxConsecutiveFailures = 16,  # 16 x 30 min = 8 hours of retries, then exit
  [int]$MaxTurns = 300                # safety cap per cycle
)

# Headless runs must use the Bash tool (Git Bash): the permission rules and the
# protocol are written for it. This turns off Claude Code's PowerShell tool for
# the autopilot only.
$env:CLAUDE_CODE_USE_POWERSHELL_TOOL = "0"

$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

$autopilotDir = Join-Path $repo ".autopilot"
$logDir = Join-Path $autopilotDir "logs"
$stopFile = Join-Path $autopilotDir "STOP"
$stateFile = Join-Path $repo "docs\autopilot\STATE.md"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$prompt = "Run exactly one autopilot cycle as defined in docs/AUTOPILOT.md. Follow its hard rules strictly. End the session when the cycle is complete."

function Get-AutopilotStatus {
  if (-not (Test-Path $stateFile)) { return "UNKNOWN" }
  $m = Select-String -Path $stateFile -Pattern '^STATUS:\s*(\S+)' | Select-Object -First 1
  if ($m) { return $m.Matches[0].Groups[1].Value.ToUpper() }
  return "UNKNOWN"
}

$failures = 0
$cycle = 0

:main while ($true) {
  if (Test-Path $stopFile) { Write-Host "STOP file found. Exiting."; break main }

  $status = Get-AutopilotStatus
  if ($status -eq "BLOCKED") { Write-Host "All remaining work needs the owner (see docs/autopilot/STATE.md). Exiting."; break main }
  if ($status -eq "DONE") { Write-Host "Roadmap complete. Exiting."; break main }

  $cycle++
  $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
  $log = Join-Path $logDir "cycle-$stamp.log"
  Write-Host "[$stamp] Cycle $cycle starting (status: $status)..."

  $stateBefore = if (Test-Path $stateFile) { (Get-FileHash $stateFile).Hash } else { "" }

  claude -p $prompt --permission-mode acceptEdits --max-turns $MaxTurns *>&1 | Tee-Object -FilePath $log
  $exitCode = $LASTEXITCODE

  # Only the last lines: the cycle summary itself may mention API rate limits.
  $tail = (Get-Content $log -Tail 5 -ErrorAction SilentlyContinue) -join "`n"
  $limitHit = $tail -match '(?i)(usage limit|limit will reset|limit reached)'

  # A real cycle always updates STATE.md. No change = no progress.
  $stateAfter = if (Test-Path $stateFile) { (Get-FileHash $stateFile).Hash } else { "" }
  $noProgress = ($stateBefore -eq $stateAfter)

  if ($exitCode -ne 0 -or $limitHit -or $noProgress) {
    $failures++
    Write-Host "No completed cycle (exit $exitCode, limit: $limitHit, no progress: $noProgress). Failure $failures of $MaxConsecutiveFailures."
    if ($failures -ge $MaxConsecutiveFailures) { Write-Host "Too many consecutive failures. Exiting."; break main }
    Write-Host "Waiting $RetryMinutes minutes before retrying..."
    Start-Sleep -Seconds ($RetryMinutes * 60)
    continue main
  }

  $failures = 0
  Start-Sleep -Seconds 10
}
