[CmdletBinding()]
param([switch]$Down)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..')
try {
    # Enumerate entry names because Windows PowerShell 5.1 can follow dangling links with Test-Path.
    $entries = Get-ChildItem -LiteralPath . -Force -Name
    foreach ($marker in @('.scopesigma-served-checkout', '.scopedelta-served-checkout')) {
        if ($entries -contains $marker) {
            [Console]::Error.WriteLine('REFUSED: this is a served checkout (served-checkout marker present). Deploy the live host only with scripts/ops/deploy/ (docs/11).')
            exit 1
        }
    }

    function Invoke-Docker {
        # Windows PowerShell 5.1 can emit native stderr as non-terminating errors.
        $ErrorActionPreference = 'Continue'
        & docker @args
        if ($LASTEXITCODE -ne 0) { throw 'Docker command failed.' }
    }
    $compose = @('-f', 'compose.yaml', '-f', 'compose.pilot.yaml', '-f', 'compose.local.yaml', '--profile', 'pilot')
    $checkout = [System.Management.Automation.Language.CodeGeneration]::EscapeSingleQuotedStringContent($PWD.ProviderPath)
    $logs_hint = "& { Push-Location -LiteralPath '$checkout' -ErrorAction Stop; try { docker compose $($compose -join ' ') logs pilot } finally { Pop-Location } }"
    try {
        $config = Invoke-Docker compose @compose config --format json
        $projectName = ($config | Out-String | ConvertFrom-Json).name
        if ($projectName -isnot [string] -or $projectName -cnotmatch '^[a-z0-9][a-z0-9_-]*$') {
            throw 'Invalid Compose project name.'
        }
    }
    catch {
        [Console]::Error.WriteLine('REFUSED: cannot determine the effective Compose project name.')
        exit 1
    }
    if ($projectName -clike 'scopesigma-site*' -or $projectName -clike 'scopesigma-site*') {
        [Console]::Error.WriteLine('REFUSED: reserved live Compose project name (scopesigma-site* or the pre-cutover scopesigma-site* rollback). Deploy the live host only with scripts/ops/deploy/ (docs/11).')
        exit 1
    }
    if ($Down) {
        Write-Host 'Stopping local stack; keeping database volume.'
        Invoke-Docker compose @compose down
        return
    }

    Write-Host 'Preparing backup directory.'
    New-Item -ItemType Directory -Force -Path 'reports/private/backups' | Out-Null
    Write-Host 'Building production runtime image.'
    Invoke-Docker compose @compose build pilot
    Write-Host 'Starting PostgreSQL.'
    Invoke-Docker compose @compose up -d postgres
    Write-Host 'Running migrations.'
    Invoke-Docker compose @compose run --rm --build migrate
    Write-Host 'Starting local application.'
    Invoke-Docker compose @compose up -d --no-deps --force-recreate pilot
    Write-Host 'Waiting up to 180 seconds for application health.'
    $container = Invoke-Docker compose @compose ps -q pilot
    if ([string]::IsNullOrWhiteSpace($container)) {
        Write-Host 'ERROR: no application container found.'
        Write-Host "$logs_hint"
        exit 1
    }
    $timer = [System.Diagnostics.Stopwatch]::StartNew()
    $healthy = $false
    while ($timer.Elapsed.TotalSeconds -lt 180) {
        $status = Invoke-Docker inspect --format '{{.State.Health.Status}}' $container
        if ($status -eq 'healthy') {
            $healthy = $true
            break
        }
        Start-Sleep -Seconds 2
    }
    $port = $env:PILOT_PORT
    if ([string]::IsNullOrEmpty($port)) { $port = '3001' }
    if (-not $healthy) {
        Write-Host 'ERROR: application did not become healthy within 180 seconds.'
        Write-Host "$logs_hint"
        Write-Host "Open http://127.0.0.1:${port}"
        exit 1
    }
    Write-Host 'Application is healthy.'
    Write-Host "Open http://127.0.0.1:${port}"
}
finally {
    Pop-Location
}
