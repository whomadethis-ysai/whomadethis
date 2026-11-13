param(
  [ValidateSet('mock', 'dev', 'build', 'check', 'e2e-mock', 'e2e')]
  [string]$Action = 'mock',
  [switch]$OpenBrowser
)
$ErrorActionPreference = 'Stop'
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
$candidates = @()
if ($nodeCommand) { $candidates += $nodeCommand.Source }
# Codex desktop may include Node 24 even if the system Node is older.
$candidates += Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
foreach ($candidate in $candidates) {
  if (!(Test-Path -LiteralPath $candidate)) { continue }
  $version = & $candidate --version
  if ($version -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 24) { continue }
  Write-Host "Node $version / $Action"
  if ($OpenBrowser) {
    & $candidate (Join-Path $PSScriptRoot 'start.mjs')
    if ($LASTEXITCODE -ne 0) {
      Write-Host "The editor stopped with an error. See the messages above." -ForegroundColor Red
    }
    return
  } else {
    & $candidate (Join-Path $PSScriptRoot 'run.mjs') $Action
  }
  exit $LASTEXITCODE
}
throw 'Node.js 24 or later is required. Install Node 24, then reopen PowerShell.'
