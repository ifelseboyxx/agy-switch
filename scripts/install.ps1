param(
  [string]$Version = '',
  [switch]$FromMain,
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'agy-switch'),
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$Repo = 'ifelseboyxx/agy-switch'
$CliPath = Join-Path $InstallDir 'cli.mjs'
$ShimPath = Join-Path $InstallDir 'agy-switch.cmd'

if ($Uninstall) {
  if (-not (Test-Path -LiteralPath $InstallDir)) {
    Write-Host "[INFO] $InstallDir is not installed"
    exit 0
  }
  $DirItem = Get-Item -LiteralPath $InstallDir -Force
  if ($DirItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
    throw "Refusing to uninstall from symlink or reparse point directory: $InstallDir"
  }
  $RemovedAny = $false
  foreach ($OwnedFile in @($CliPath, $ShimPath)) {
    if (Test-Path -LiteralPath $OwnedFile) {
      $Item = Get-Item -LiteralPath $OwnedFile -Force
      if (($Item.Attributes -band [System.IO.FileAttributes]::Directory) -or ($Item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
        throw "Refusing to remove directory or reparse point: $OwnedFile"
      }
      if ($OwnedFile -eq $CliPath) {
        if (-not (Select-String -LiteralPath $OwnedFile -SimpleMatch -Quiet 'agy-switch-vault')) {
          throw "Refusing to remove ${OwnedFile}: file does not appear to be an agy-switch binary"
        }
      } elseif (-not (Select-String -LiteralPath $OwnedFile -SimpleMatch -Quiet 'cli.mjs')) {
        throw "Refusing to remove ${OwnedFile}: file does not appear to be an agy-switch shim"
      }
      Remove-Item -LiteralPath $OwnedFile -Force
      $RemovedAny = $true
    }
  }
  $Remaining = @(Get-ChildItem -LiteralPath $InstallDir -Force)
  if ($Remaining.Count -eq 0) {
    Remove-Item -LiteralPath $InstallDir
    Write-Host "[OK] Removed agy-switch files and empty directory $InstallDir"
  } elseif ($RemovedAny) {
    Write-Host "[OK] Removed agy-switch files from $InstallDir (kept non-empty directory)"
  } else {
    Write-Host "[INFO] No agy-switch files found in $InstallDir"
  }
  exit 0
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'Node.js (^22.20.0 || >=24.0.0) is required. Install Node.js first.'
}
$NodeCheck = node -e 'const [maj, min] = process.versions.node.split(".").map(Number); process.exit((maj >= 24 || (maj === 22 && min >= 20)) ? 0 : 1)'
if ($LASTEXITCODE -ne 0) {
  $NodeVer = node -p 'process.versions.node'
  throw "Node.js $NodeVer does not satisfy ^22.20.0 || >=24.0.0"
}

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("agy-switch-install-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $TmpDir | Out-Null

try {
  $Staged = Join-Path $TmpDir 'agy-switch.mjs'
  if ($FromMain) {
    $Url = "https://raw.githubusercontent.com/$Repo/main/dist/cli.mjs"
    Write-Warning 'Installing with -FromMain skips SHA256SUMS.txt checksum verification. Prefer a tagged release for verified installs.'
    Write-Host "[INFO] Downloading $Url"
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $Staged
  } else {
    $BaseUrl = if ($Version) {
      "https://github.com/$Repo/releases/download/$Version"
    } else {
      "https://github.com/$Repo/releases/latest/download"
    }
    $SumsPath = Join-Path $TmpDir 'SHA256SUMS.txt'
    Write-Host "[INFO] Downloading agy-switch release from $BaseUrl"
    Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/agy-switch.mjs" -OutFile $Staged
    Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/SHA256SUMS.txt" -OutFile $SumsPath

    $Expected = (Get-Content $SumsPath | Where-Object { $_ -match '\s\*?agy-switch\.mjs$' } | Select-Object -First 1)
    if (-not $Expected) {
      throw 'SHA256SUMS.txt does not contain an entry for agy-switch.mjs'
    }
    $ExpectedHash = ($Expected -split '\s+')[0].ToLowerInvariant()
    $ActualHash = (Get-FileHash -Algorithm SHA256 -Path $Staged).Hash.ToLowerInvariant()
    if ($ActualHash -ne $ExpectedHash) {
      throw "SHA-256 checksum mismatch (expected $ExpectedHash, got $ActualHash)"
    }
    Write-Host "[OK] Verified SHA-256 ($ActualHash)"
  }

  $InstalledVer = node $Staged --version
  if ($LASTEXITCODE -ne 0 -or -not ($InstalledVer -like 'agy-switch *')) {
    throw "Staged artifact failed --version verification (exit $LASTEXITCODE): $InstalledVer"
  }

  if (Test-Path -LiteralPath $InstallDir) {
    $ExistingDir = Get-Item -LiteralPath $InstallDir -Force
    if ($ExistingDir.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
      throw "Refusing to install into symlink or reparse point directory: $InstallDir"
    }
  } else {
    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  }

  foreach ($TargetFile in @($CliPath, $ShimPath)) {
    if (Test-Path -LiteralPath $TargetFile) {
      $TargetItem = Get-Item -LiteralPath $TargetFile -Force
      if (($TargetItem.Attributes -band [System.IO.FileAttributes]::Directory) -or ($TargetItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
        throw "Refusing to overwrite directory or reparse point: $TargetFile"
      }
    }
  }

  Copy-Item -Force -LiteralPath $Staged -Destination $CliPath
  "@echo off`r`nnode `"%~dp0cli.mjs`" %*`r`n" | Set-Content -Encoding ASCII -NoNewline -LiteralPath $ShimPath

  $UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if ($UserPath -notlike "*$InstallDir*") {
    $NextPath = if ($UserPath) { "$UserPath;$InstallDir" } else { $InstallDir }
    [Environment]::SetEnvironmentVariable('Path', $NextPath, 'User')
    Write-Host "[NOTE] Added $InstallDir to User PATH. Reopen your terminal to use agy-switch."
  }

  Write-Host "[OK] Installed $InstalledVer to $InstallDir"
} finally {
  Remove-Item -Recurse -Force $TmpDir -ErrorAction SilentlyContinue
}
