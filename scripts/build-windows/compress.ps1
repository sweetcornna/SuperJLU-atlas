param([Parameter(Mandatory)][string]$Manifest)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;

public static class AtlasCompression {
    [DllImport("cabinet.dll", SetLastError = true)]
    static extern bool CreateCompressor(uint algorithm, IntPtr allocators, out IntPtr handle);
    [DllImport("cabinet.dll", SetLastError = true)]
    static extern bool Compress(IntPtr handle, byte[] input, UIntPtr inputSize,
        byte[] output, UIntPtr outputSize, out UIntPtr written);
    [DllImport("cabinet.dll")]
    static extern bool CloseCompressor(IntPtr handle);

    public static void Pack(string source, string destination) {
        byte[] input = File.ReadAllBytes(source);
        IntPtr compressor;
        const uint Lzms = 5;
        if (!CreateCompressor(Lzms, IntPtr.Zero, out compressor))
            throw new Win32Exception();
        try {
            UIntPtr size;
            if (!Compress(compressor, input, (UIntPtr)input.Length, null, UIntPtr.Zero, out size)
                    && Marshal.GetLastWin32Error() != 122)
                throw new Win32Exception();
            byte[] output = new byte[checked((int)size.ToUInt64())];
            if (!Compress(compressor, input, (UIntPtr)input.Length, output, size, out size))
                throw new Win32Exception();
            using (var file = File.Create(destination))
                file.Write(output, 0, checked((int)size.ToUInt64()));
        } finally {
            CloseCompressor(compressor);
        }
    }
}
'@

foreach ($asset in (Get-Content -LiteralPath $Manifest -Encoding UTF8 -Raw | ConvertFrom-Json)) {
    [AtlasCompression]::Pack($asset.source, $asset.destination)
}
