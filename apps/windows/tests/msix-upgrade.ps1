param([string]$Msix, [string]$Portable)
$ErrorActionPreference = 'Stop'
$portablePath = (Resolve-Path $Portable).Path
$sdk = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\makeappx.exe" |
    Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
$makeAppx = $sdk.FullName
$signTool = Join-Path $sdk.DirectoryName 'signtool.exe'
$tag = [guid]::NewGuid()
$scratch = (New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP $tag)).FullName
$identity = 'SuperJLU.Atlas.UpgradeSmoke'
$publisher = 'CN=SuperJLU Atlas Upgrade Smoke'
$shared = Join-Path $env:LOCALAPPDATA 'SuperJLU\Atlas'
$backup = "$shared.$tag.original"
$testProfile = "$shared.$tag.test"
$fixture = 'r7-msix-private-subscription'
$legacyVersion = '2.0.1.20002' # Previously emitted for 2.0.1-beta.20002.
[string]$releaseVersion = node "$PSScriptRoot/../../../scripts/build-windows/msix-version.mjs" '2.0.1-rc.3'
if ($LASTEXITCODE -or [version]$releaseVersion -le [version]$legacyVersion) {
    throw 'The published MSIX version must advance past the previous beta mapping'
}

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class MsixUpgrade {
    [ComImport, Guid("2E941141-7F97-4756-BA1D-9DECDE894A3D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IActivation {
        void ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string id,
            [MarshalAs(UnmanagedType.LPWStr)] string arguments, uint options, out uint process);
    }
    public static uint Start(string id) {
        var type = Type.GetTypeFromCLSID(new Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C"));
        var activation = (IActivation)Activator.CreateInstance(type);
        uint process;
        activation.ActivateApplication(id, null, 0, out process);
        return process;
    }
    [DllImport("user32.dll")]
    public static extern bool PostMessage(IntPtr window, uint message, IntPtr first, IntPtr second);
}
'@

function Run-Cli([string[]]$Arguments) {
    $run = @'
import subprocess, sys
cli = subprocess.run(sys.argv[1:], input='', capture_output=True, text=True, encoding='utf-8', timeout=30)
if cli.returncode:
    raise SystemExit(f'{sys.argv[2:]} exited {cli.returncode}: {cli.stderr}')
print(cli.stdout)
'@
    $result = & python -c $run $portablePath @Arguments
    if ($LASTEXITCODE) { throw 'Portable CLI failed during MSIX upgrade' }
    $result | ConvertFrom-Json
}

$certificate = New-SelfSignedCertificate -Type CodeSigningCert -Subject $publisher -CertStoreLocation Cert:\CurrentUser\My
try {
    Export-Certificate -Cert $certificate -FilePath "$scratch\test.cer" | Out-Null
    Import-Certificate -FilePath "$scratch\test.cer" -CertStoreLocation Cert:\LocalMachine\TrustedPeople | Out-Null
    & $makeAppx unpack /p (Resolve-Path $Msix).Path /d "$scratch\bundle" /o
    if ($LASTEXITCODE) { throw 'MakeAppx could not unpack the release artifact' }
    $manifestPath = "$scratch\bundle\AppxManifest.xml"
    $manifest = [xml](Get-Content $manifestPath -Raw)
    $manifest.Package.Identity.Name = $identity
    $manifest.Package.Identity.Publisher = $publisher
    $old = $manifest.Clone()
    $properties = $old.Package.Properties
    $virtualization = $properties.GetElementsByTagName('FileSystemWriteVirtualization',
        'http://schemas.microsoft.com/appx/manifest/desktop/windows10/6')[0]
    $properties.RemoveChild($virtualization) | Out-Null
    $old.Package.Identity.Version = $legacyVersion
    $manifest.Package.Identity.Version = $releaseVersion
    foreach ($stage in @('old', 'new')) {
        if ($stage -eq 'old') { $old.Save($manifestPath) } else { $manifest.Save($manifestPath) }
        $signed = "$scratch\$stage.msix"
        & $makeAppx pack /d "$scratch\bundle" /p $signed /o
        if ($LASTEXITCODE) { throw "MakeAppx could not pack $stage" }
        & $signTool sign /fd SHA256 /sha1 $certificate.Thumbprint $signed
        if ($LASTEXITCODE) { throw "SignTool could not sign $stage" }
    }

    Add-AppxPackage -Path "$scratch\old.msix"
    $older = Get-AppxPackage -Name $identity
    if ($older.Version.ToString() -ne $legacyVersion) { throw 'Old MSIX was not installed' }
    Write-Host "Installed original MSIX $($older.PackageFullName)"
    $private = Join-Path $env:LOCALAPPDATA "Packages\$($older.PackageFamilyName)\LocalCache\Local\SuperJLU\Atlas"
    if (Test-Path $shared) { Move-Item $shared $backup }
    try {
        $written = Run-Cli @('oa', 'subscribe', 'add', '-k', $fixture, '--json')
        if ($written.keyword -ne $fixture) { throw 'Could not create the synthetic archive' }
        New-Item -ItemType Directory -Path $private -Force | Out-Null
        Move-Item (Join-Path $shared 'store') $private
        $store = New-Item -ItemType Directory -Path (Join-Path $shared 'store')
        Set-Content -LiteralPath (Join-Path $store.FullName 'v-core_state.enc{915B6DA8-C575-4303-B658-B641CB1542E0}') -Value 'partial'
        $privateArchive = Join-Path $private 'store\v-core_state.enc'
        $hash = (Get-FileHash $privateArchive).Hash
        Add-AppxPackage -Path "$scratch\new.msix"
        $upgraded = Get-AppxPackage -Name $identity
        if ($upgraded.Version.ToString() -ne $releaseVersion -or $upgraded.PackageFamilyName -ne $older.PackageFamilyName -or
            (Get-FileHash $privateArchive).Hash -ne $hash) { throw 'The in-place upgrade lost its private archive' }
        Write-Host "Upgraded MSIX $($upgraded.PackageFullName)"
        $proc = Get-Process -Id ([MsixUpgrade]::Start("$($upgraded.PackageFamilyName)!SuperJLU"))
        try {
            $deadline = [DateTime]::UtcNow.AddSeconds(30)
            while (!(Test-Path (Join-Path $shared 'startup.log')) -and !$proc.HasExited -and [DateTime]::UtcNow -lt $deadline) {
                Start-Sleep -Milliseconds 50
            }
            if (!(Test-Path (Join-Path $shared 'store\v-core_state.enc')) -or (Test-Path $privateArchive)) {
                throw 'MSIX did not migrate its private archive'
            }
            $listed = Run-Cli @('oa', 'subscribe', 'list', '--json')
            if ($fixture -notin $listed.keyword) { throw 'Portable CLI cannot read the migrated subscription' }
            Write-Host 'PASS R7W-1/7: a signed MSIX advanced past the legacy beta and migrated the subscription despite a leftover temp file'
        } finally {
            $profile = Join-Path $shared 'webview2'
            $browsers = Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" |
                Where-Object { $_.CommandLine -like "*$profile*" }
            $proc.Refresh()
            if (!$proc.HasExited) {
                [MsixUpgrade]::PostMessage($proc.MainWindowHandle, 0x0010, [IntPtr]::Zero, [IntPtr]1) | Out-Null
                if (!$proc.WaitForExit(10000)) { $proc.Kill(); $proc.WaitForExit() }
            }
            $browsers | ForEach-Object { Wait-Process -Id $_.ProcessId -Timeout 10 -ErrorAction SilentlyContinue }
        }
    } finally {
        if (Test-Path $shared) { Move-Item $shared $testProfile }
        if (Test-Path $backup) { Move-Item $backup $shared }
    }
} finally {
    Get-AppxPackage -Name $identity | Remove-AppxPackage
    Remove-Item "Cert:\LocalMachine\TrustedPeople\$($certificate.Thumbprint)"
    Remove-Item "Cert:\CurrentUser\My\$($certificate.Thumbprint)" -DeleteKey
}
