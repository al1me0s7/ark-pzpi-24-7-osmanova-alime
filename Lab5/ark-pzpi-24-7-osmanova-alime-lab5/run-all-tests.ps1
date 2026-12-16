param(
  [ValidateSet("all", "lab2", "lab3", "lab4", "lab5")]
  [string]$Target = "all"
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = (Resolve-Path (Join-Path $ScriptDir "..\..")).Path

function Invoke-LabCompose {
  param(
    [string]$Name,
    [string]$Dir,
    [string]$Service
  )
  Write-Host "`n============================================================"
  Write-Host "Running $Name..."
  Write-Host "============================================================"
  Push-Location $Dir
  try {
    $envArgs = @()
    if ((Test-Path ".env.example") -and -not (Test-Path ".env")) {
      $envArgs = @("--env-file", ".env.example")
    }
    docker compose @envArgs --profile test up --build --abort-on-container-exit --exit-code-from $Service $Service
    $ec = $LASTEXITCODE
    if ($ec -ne 0) {
      throw "$Name failed with exit code $ec"
    }
  } finally {
    $envArgs = @()
    if ((Test-Path ".env.example") -and -not (Test-Path ".env")) {
      $envArgs = @("--env-file", ".env.example")
    }
    docker compose @envArgs --profile test down -v | Out-Null
    Pop-Location
  }
}

$targets = if ($Target -eq "all") { @("lab2", "lab3", "lab4", "lab5") } else { @($Target) }

foreach ($t in $targets) {
  switch ($t) {
    "lab2" { Invoke-LabCompose "Lab 2 (PostgreSQL 16 + REST API)" (Join-Path $RootDir "Lab2\ark-pzpi-24-7-osmanova-alime-lab2") "test-runner" }
    "lab3" { Invoke-LabCompose "Lab 3 (Business Logic + Admin + RBAC + GDPR)" (Join-Path $RootDir "Lab3\ark-pzpi-24-7-osmanova-alime-lab3") "test-runner" }
    "lab4" { Invoke-LabCompose "Lab 4 (ESP32 IoT C++17 Client)" (Join-Path $RootDir "Lab4\ark-pzpi-24-7-osmanova-alime-lab4") "iot-tests" }
    "lab5" { Invoke-LabCompose "Lab 5 (Full-Stack Deployment + Live IoT-to-Server E2E)" (Join-Path $RootDir "Lab5\ark-pzpi-24-7-osmanova-alime-lab5") "e2e-runner" }
  }
}

Write-Host "`nALL REQUESTED DOSEGUARD TEST SUITES PASSED."
