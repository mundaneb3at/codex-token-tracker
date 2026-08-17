param(
  [int]$IntervalSeconds = 60,
  # ponytail: default to the tracker's own parent directory (no assumption about
  # a specific nested workspace layout) - pass -CodexCwd to launch Codex anywhere else.
  [string]$CodexCwd
)

$ErrorActionPreference = 'Stop'

$TrackerRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$PublicRoot = if ($CodexCwd) { (Resolve-Path $CodexCwd).Path } else { (Resolve-Path (Join-Path $TrackerRoot '..')).Path }

$codexCommand = 'codex'
# Call node directly instead of `npm run ... -- --interval=N`: the npm `--` passthrough
# plus wt.exe's own arg grammar mangle the nested command and wt tries to launch the
# whole string as an executable (0x80070002). A single node invocation avoids that.
$trackerScript = Join-Path $TrackerRoot 'src\tracker.js'
$quotaCommand = "node `"$trackerScript`" --quota --watch --interval=$IntervalSeconds"

$wt = Get-Command wt.exe -ErrorAction SilentlyContinue
if ($wt) {
  & $wt.Source -w 0 new-tab --title "Codex" --startingDirectory $PublicRoot powershell.exe -NoExit -NoProfile -Command $codexCommand `
    `; split-pane --size 0.25 --title "Quota" --startingDirectory $TrackerRoot powershell.exe -NoExit -NoProfile -Command $quotaCommand
  exit $LASTEXITCODE
}

Write-Host "Windows Terminal (wt.exe) was not found. Opening two PowerShell windows instead."
Start-Process powershell.exe -ArgumentList @('-NoExit', '-NoProfile', '-Command', $codexCommand) -WorkingDirectory $PublicRoot -WindowStyle Normal
Start-Process powershell.exe -ArgumentList @('-NoExit', '-NoProfile', '-Command', $quotaCommand) -WorkingDirectory $TrackerRoot -WindowStyle Normal
