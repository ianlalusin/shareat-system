# Nightly pg_dump of shareat-system-db (DO managed Postgres 18) to this PC.
# Password comes from %APPDATA%\postgresql\pgpass.conf — never stored in this file.
# Optional alert URL (DEF-632 / DEF-1087) comes from -AlertUrl or JOB_ALERT_URL env var — never stored or logged here.
param(
    [string]$DbHost    = 'shareat-system-db-do-user-39783702-0.m.db.ondigitalocean.com',
    [int]$Port         = 25060,
    [string]$DbUser    = 'doadmin',
    [string]$Database  = 'defaultdb',
    [string]$BackupDir = 'C:\Backups\shareat-system-db',
    [int]$KeepDays     = 30,
    [string]$AlertUrl  = $env:JOB_ALERT_URL
)

$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force $BackupDir | Out-Null
$log = Join-Path $BackupDir 'backup.log'
function Log($msg) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $msg" | Tee-Object -FilePath $log -Append }

# Normalize optional healthchecks.io-style alert URL (trim whitespace, strip wrapping quotes and trailing slash).
$alertBase = if ($AlertUrl) { $AlertUrl.Trim().Trim('"', "'").TrimEnd('/') } else { '' }
function Send-JobAlert([bool]$Ok) {
    if (-not $alertBase) { return }
    if ($Ok) {
        try {
            Invoke-RestMethod -Uri $alertBase -Method Get -TimeoutSec 10 | Out-Null
        } catch {
            Log 'WARN job alert ping failed'
        }
        return
    }
    $ts = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    try {
        Invoke-RestMethod -Uri "$alertBase/fail" -Method Post -Body "shareat-db-home-backup failed at $ts" -ContentType 'text/plain' -TimeoutSec 10 | Out-Null
        Start-Sleep -Seconds 5
        try {
            Invoke-RestMethod -Uri $alertBase -Method Get -TimeoutSec 10 | Out-Null
        } catch {
            Log 'WARN job alert re-arm failed'
        }
    } catch {
        Log 'WARN job alert delivery failed'
    }
}

# Locate pg_dump 18+ (PATH first, then the default EDB install folders)
$pgBin = $null
$onPath = Get-Command pg_dump.exe -ErrorAction SilentlyContinue
if ($onPath) { $pgBin = Split-Path $onPath.Source }
if (-not $pgBin) {
    $pgBin = Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\pg_dump.exe' -ErrorAction SilentlyContinue |
        Sort-Object { [int]$_.Directory.Parent.Name } -Descending | Select-Object -First 1 | ForEach-Object { $_.DirectoryName }
}
if (-not $pgBin) {
    Log 'FAIL pg_dump.exe not found - install PostgreSQL 18 command line tools'
    Send-JobAlert -Ok $false
    exit 1
}
$pgDump    = Join-Path $pgBin 'pg_dump.exe'
$pgRestore = Join-Path $pgBin 'pg_restore.exe'

$stamp = Get-Date -Format 'yyyy-MM-dd_HHmm'
$out   = Join-Path $BackupDir "shareat-system-db_$stamp.dump"
$tmp   = "$out.partial"
$env:PGSSLMODE = 'require'

try {
    & $pgDump -h $DbHost -p $Port -U $DbUser -d $Database -Fc --no-password -f $tmp 2>> $log
    if ($LASTEXITCODE -ne 0) { throw "pg_dump exit code $LASTEXITCODE" }

    # Verify the archive is readable before trusting it
    & $pgRestore --list $tmp > $null 2>> $log
    if ($LASTEXITCODE -ne 0) { throw "pg_restore --list failed on the new dump" }

    Move-Item $tmp $out -Force
    $mb = [math]::Round((Get-Item $out).Length / 1MB, 1)
    Log "OK   $out ($mb MB)"
    Send-JobAlert -Ok $true
}
catch {
    Remove-Item $tmp -ErrorAction SilentlyContinue
    Log "FAIL $_"
    Send-JobAlert -Ok $false
    exit 1
}

# Prune old dumps, but always keep the 7 newest regardless of age
Get-ChildItem $BackupDir -Filter 'shareat-system-db_*.dump' | Sort-Object LastWriteTime -Descending |
    Select-Object -Skip 7 | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$KeepDays) } |
    ForEach-Object { Remove-Item $_.FullName; Log "PRUNE $($_.Name)" }
