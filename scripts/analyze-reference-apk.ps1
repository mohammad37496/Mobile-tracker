$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$apkPath = Join-Path $projectRoot 'reference\app.apk'
$expectedSha256 = 'd56fdb9f42beb123595f809d4c206efbfdd58f9436064f9bff4f5673195c8f77'
$outputRoot = Join-Path $projectRoot 'analysis-output'

if (-not (Test-Path -LiteralPath $apkPath -PathType Leaf)) {
    throw "Reference APK is not present at '$apkPath'. Complete the separately recorded file-transfer step first."
}

$actualSha256 = (Get-FileHash -LiteralPath $apkPath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualSha256 -ne $expectedSha256) {
    throw "Reference APK SHA-256 mismatch. Expected $expectedSha256; received $actualSha256. No analysis was started."
}

$runDirectory = Join-Path $outputRoot ('rea-6.7.0-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $runDirectory -Force | Out-Null

$steps = @(
    @{ Name = 'rea-doctor'; Args = @('doctor', '--format', 'json') },
    @{ Name = 'rea-capabilities'; Args = @('capabilities', '--format', 'json') },
    @{ Name = 'apktool-client'; Args = @('inspect-apktool-client', '--format', 'json') },
    @{ Name = 'artifact-inventory'; Args = @('inspect-artifact', $apkPath, '--format', 'json') },
    @{ Name = 'safe-extraction'; Args = @('extract-artifact', $apkPath, '--format', 'json') },
    @{ Name = 'android-package'; Args = @('inspect-android-package', $apkPath, '--format', 'json') },
    @{ Name = 'android-resources'; Args = @('decode-android-resources', $apkPath, '--format', 'json') }
)

$results = @()
Push-Location $runDirectory
try {
    foreach ($step in $steps) {
        $commandArgs = @('--yes', 'rea-agents@6.7.0') + $step.Args
        $output = & npx.cmd @commandArgs 2>&1
        $exitCode = $LASTEXITCODE
        $output | Set-Content -LiteralPath (Join-Path $runDirectory ($step.Name + '.txt')) -Encoding UTF8
        $results += [pscustomobject]@{ command = $step.Name; exitCode = $exitCode }
    }

    $zipOutput = & python (Join-Path $PSScriptRoot 'analyze-reference-zip.py') --apk $apkPath --output $runDirectory 2>&1
    $zipExitCode = $LASTEXITCODE
    $zipOutput | Set-Content -LiteralPath (Join-Path $runDirectory 'zip-analysis-run.txt') -Encoding UTF8
    $results += [pscustomobject]@{ command = 'read-only-zip-analysis-and-selected-elf-extraction'; exitCode = $zipExitCode }

    if ($zipExitCode -eq 0) {
        foreach ($nativeFile in (Get-ChildItem -LiteralPath (Join-Path $runDirectory 'native') -File)) {
            $nativeArgs = @('--yes', 'rea-agents@6.7.0', 'inspect-artifact', $nativeFile.FullName, '--format', 'json')
            $nativeOutput = & npx.cmd @nativeArgs 2>&1
            $nativeExitCode = $LASTEXITCODE
            $nativeOutput | Set-Content -LiteralPath (Join-Path $runDirectory ('rea-native-' + $nativeFile.BaseName + '.txt')) -Encoding UTF8
            $results += [pscustomobject]@{ command = ('rea-native-' + $nativeFile.Name); exitCode = $nativeExitCode }
        }
    }
}
finally {
    Pop-Location
}

$manifest = [pscustomobject]@{
    referencePath = $apkPath
    sha256 = $actualSha256
    reaVersion = '6.7.0'
    executionPolicy = 'static-only; APK was not installed or executed'
    results = $results
}
$manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $runDirectory 'run-manifest.json') -Encoding UTF8

Write-Output "REA static analysis outputs: $runDirectory"
$results | Format-Table -AutoSize
if ($results | Where-Object { $_.exitCode -ne 0 }) {
    Write-Warning 'One or more REA probes were unavailable or failed. Inspect their captured output; do not infer absence from an unavailable probe.'
}
