<#
.SYNOPSIS
    Zet de PWA-versie in alle bestanden die de versie dragen.

.DESCRIPTION
    De versie staat op meerdere plekken en moet overal gelijk zijn, anders
    serveert de service worker een verouderde app-shell. Dit script doet dat
    in één keer, zodat het niet meer met de hand hoeft.

    Gewijzigde bestanden:
      js/config.js        window.SVR_PWA_VERSION
      js/app.js           window.SVR_PWA_VERSION
      js/pwa_install.js   const APP_VERSION
      sw.js               CACHE_NAME (svr-pwa-c-v<versie>)
      version.json        { "version": "<versie>" }
      index.html          ?v=<versie> op css en js

.EXAMPLE
    .\tools\bump-version.ps1 -To 1.7.1
    .\tools\bump-version.ps1 -Bump patch
#>
param(
    [Parameter(ParameterSetName = 'Explicit')]
    [string]$To,

    [Parameter(ParameterSetName = 'Bump')]
    [ValidateSet('major', 'minor', 'patch')]
    [string]$Bump = 'patch'
)

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

$configPath = 'js\config.js'
if (-not (Test-Path -LiteralPath $configPath)) {
    throw "Niet in de projectmap. Start dit script vanuit de repo."
}

# Huidige versie uit config.js trekken
$configText = [System.IO.File]::ReadAllText((Resolve-Path $configPath))
$match = [regex]::Match($configText, "SVR_PWA_VERSION\s*=\s*'([^']+)'")
if (-not $match.Success) {
    throw "Kon de huidige versie niet vinden in $configPath"
}

$current = $match.Groups[1].Value

if ($PSCmdlet.ParameterSetName -eq 'Bump') {
    $parts = $current.Split('.')
    if ($parts.Count -lt 3) { throw "Versie '$current' is geen x.y.z" }
    $major = [int]$parts[0]
    $minor = [int]$parts[1]
    $patch = [int]$parts[2]

    switch ($Bump) {
        'major' { $major++; $minor = 0; $patch = 0 }
        'minor' { $minor++; $patch = 0 }
        'patch' { $patch++ }
    }

    $new = "$major.$minor.$patch"
} else {
    if (-not $To) { throw 'Geef -To <versie> of -Bump major|minor|patch' }
    $new = $To
}

if ($new -eq $current) {
    Write-Host "Versie is al $current. Niets te doen."
    exit 0
}

Write-Host "$current -> $new"

# Alle te vervangen tekstvormen, van specifiek naar algemeen
$replacements = @(
    @{ File = 'js\config.js';      Pattern = "SVR_PWA_VERSION = '$current'"; Replacement = "SVR_PWA_VERSION = '$new'" },
    @{ File = 'js\app.js';         Pattern = 'SVR_PWA_VERSION = "' + $current + '"'; Replacement = 'SVR_PWA_VERSION = "' + $new + '"' },
    @{ File = 'js\pwa_install.js'; Pattern = "APP_VERSION = `"$current`""; Replacement = "APP_VERSION = `"$new`"" },
    @{ File = 'sw.js';             Pattern = "CACHE_NAME = 'svr-pwa-c-v$current'"; Replacement = "CACHE_NAME = 'svr-pwa-c-v$new'" },
    @{ File = 'version.json';      Pattern = "`"version`": `"$current`""; Replacement = "`"version`": `"$new`"" },
    @{ File = 'index.html';        Pattern = "?v=$current"; Replacement = "?v=$new" }
)

foreach ($r in $replacements) {
    if (-not (Test-Path -LiteralPath $r.File)) {
        Write-Warning "Ontbreekt, overgeslagen: $($r.File)"
        continue
    }

    $path = Resolve-Path $r.File
    $text = [System.IO.File]::ReadAllText($path)
    $updated = $text.Replace($r.Pattern, $r.Replacement)

    if ($updated -ne $text) {
        [System.IO.File]::WriteAllText($path, $updated)
        Write-Host "  bijgewerkt: $($r.File)"
    } else {
        Write-Warning "  geen match in $($r.File) voor: $($r.Pattern)"
    }
}

# Ter controle: geen enkele file mag de oude versie nog bevatten
$stale = Get-ChildItem -Path . -Recurse -Include '*.js', '*.json', '*.html', '*.css' |
    Where-Object { $_.FullName -notlike '*\assets\*' } |
    Select-String -Pattern "\?v=$current|v$current|APP_VERSION = `"$current`"" -SimpleMatch:$false

if ($stale) {
    Write-Warning "Restanten van $current gevonden:"
    $stale | ForEach-Object { Write-Warning "  $($_.Path):$($_.LineNumber)" }
} else {
    Write-Host "Geen restanten van $current meer gevonden."
}

Write-Host "Versie bijgewerkt naar $new."
Write-Host "Vergeet niet te committen."