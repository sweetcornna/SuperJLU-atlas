param(
    [Parameter(Mandatory)][string]$Version,
    [Parameter(Mandatory)][string]$Build,
    [Parameter(Mandatory)][string]$Output
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$msixVersion = node scripts/build-windows/msix-version.mjs $Version
cmake -S apps/windows -B build/windows-release -A x64 -DBUILD_TESTING=OFF "-DATLAS_VERSION=$Version" "-DATLAS_BUILD=$Build"
cmake --build build/windows-release --config Release --parallel
$exe = 'build/windows-release/Release/superjlu.exe'
$package = @{
    Exe = $exe
    Output = $Output
    Identity = 'SuperJLU.Atlas'
    Version = $msixVersion
}
$signed = $env:WINDOWS_SIGN_PFX_BASE64 -and $env:WINDOWS_SIGN_PFX_PASSWORD -and $env:WINDOWS_SIGN_PUBLISHER
$status = '未签名，请核对 sha256'
if ($signed) {
    $sdk = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
    $signtool = Get-ChildItem (Join-Path $sdk '*\x64\signtool.exe') |
        Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
    $pfx = Join-Path $env:RUNNER_TEMP 'atlas-windows-signing.pfx'
    [IO.File]::WriteAllBytes($pfx, [Convert]::FromBase64String($env:WINDOWS_SIGN_PFX_BASE64))
    $package.Publisher = $env:WINDOWS_SIGN_PUBLISHER
    try {
        & $signtool.FullName sign /fd SHA256 /tr https://timestamp.digicert.com /td SHA256 /f $pfx /p $env:WINDOWS_SIGN_PFX_PASSWORD $exe
        apps/windows/packaging/package.ps1 @package
        $msix = Join-Path $Output 'SuperJLU-Atlas-x64.msix'
        & $signtool.FullName sign /fd SHA256 /tr https://timestamp.digicert.com /td SHA256 /f $pfx /p $env:WINDOWS_SIGN_PFX_PASSWORD $msix
        & $signtool.FullName verify /pa (Join-Path $Output 'superjlu.exe')
        & $signtool.FullName verify /pa $msix
        $status = 'Authenticode 签名已验证'
    } finally {
        Remove-Item -LiteralPath $pfx -Force
    }
} else {
    apps/windows/packaging/package.ps1 @package
}

# The platform packager writes intermediate hashes before the MSIX is signed.
Get-ChildItem -LiteralPath $Output -Filter '*.sha256' | Remove-Item
if ($env:GITHUB_OUTPUT) {
    "status=$status" | Out-File -FilePath $env:GITHUB_OUTPUT -Encoding utf8 -Append
}
