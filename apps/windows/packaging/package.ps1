param(
    [Parameter(Mandatory)][string]$Exe,
    [Parameter(Mandatory)][string]$Output,
    [ValidateSet('x64', 'x86', 'arm64')][string]$Architecture = 'x64',
    [string]$Identity = 'SuperJLU.Atlas.Placeholder',
    [string]$Publisher = 'CN=SuperJLU Atlas Development',
    [string]$Version = '2.0.0.0',
    [string]$SignPath = $env:SignPath
)
$ErrorActionPreference = 'Stop'
$sourceExecutable = (Resolve-Path $Exe).Path
$directory = (New-Item -ItemType Directory -Path $Output -Force).FullName
$portable = Join-Path $directory 'superjlu.exe'
$msix = Join-Path $directory "SuperJLU-Atlas-$Architecture.msix"
$stage = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid()))).FullName

function Invoke-SignTool([string]$File) {
    if (!$env:SIGN_TOOL) { return }
    $signArgs = @('sign', '/fd', 'SHA256')
    if ($SignPath) { $signArgs += @('/f', $SignPath) } else { $signArgs += '/a' }
    & $env:SIGN_TOOL @signArgs $File
    if ($LASTEXITCODE -ne 0) { throw "Signing failed for $File ($LASTEXITCODE)" }
}

try {
    Copy-Item $sourceExecutable $portable -Force
    Invoke-SignTool $portable
    Copy-Item $portable (Join-Path $stage 'superjlu.exe')
    $manifest = [xml](Get-Content -LiteralPath (Join-Path $PSScriptRoot 'AppxManifest.xml') -Raw)
    $manifest.Package.Identity.Name = $Identity
    $manifest.Package.Identity.Publisher = $Publisher
    $manifest.Package.Identity.Version = $Version
    $manifest.Package.Identity.ProcessorArchitecture = $Architecture
    $manifest.Save((Join-Path $stage 'AppxManifest.xml'))

    Add-Type -AssemblyName System.Drawing
    $assets = (New-Item -ItemType Directory -Path (Join-Path $stage 'Assets')).FullName
    # Placeholder Store icons. Swap these for frontend assets at package time.
    foreach ($entry in @{StoreLogo = 50; Square44 = 44; Square150 = 150}.GetEnumerator()) {
        $size = [int]$entry.Value
        $bitmap = [Drawing.Bitmap]::new($size, $size)
        $canvas = [Drawing.Graphics]::FromImage($bitmap)
        $font = [Drawing.Font]::new('Segoe UI', [single]($size * .41), [Drawing.FontStyle]::Bold,
                                    [Drawing.GraphicsUnit]::Pixel)
        $format = [Drawing.StringFormat]::new()
        try {
            $canvas.Clear([Drawing.Color]::FromArgb(250, 249, 245))
            $format.Alignment = $format.LineAlignment = [Drawing.StringAlignment]::Center
            $rect = [Drawing.RectangleF]::new(0, 0, $size, $size)
            $canvas.DrawString('SJ', $font, [Drawing.Brushes]::DarkRed, $rect, $format)
            $bitmap.Save((Join-Path $assets ($entry.Key + '.png')), [Drawing.Imaging.ImageFormat]::Png)
        } finally {
            $format.Dispose()
            $font.Dispose()
            $canvas.Dispose()
            $bitmap.Dispose()
        }
    }
    $kit = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
    $makeappx = Get-ChildItem -Path (Join-Path $kit '*\x64\makeappx.exe') |
        Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
    if (!$makeappx) { throw 'MakeAppx.exe not found in the Windows SDK' }
    & $makeappx.FullName pack /d $stage /p $msix /o
    if ($LASTEXITCODE -ne 0) { throw "MakeAppx failed ($LASTEXITCODE)" }
    Invoke-SignTool $msix

    foreach ($file in @($portable, $msix)) {
        $hash = (Get-FileHash $file -Algorithm SHA256).Hash.ToLowerInvariant()
        $name = Split-Path $file -Leaf
        [IO.File]::WriteAllText("$file.sha256", "$hash  $name`n", [Text.Encoding]::ASCII)
        Write-Host "$name bytes=$((Get-Item $file).Length) sha256=$hash"
    }
} finally {
    Remove-Item -LiteralPath $stage -Recurse -Force
}
