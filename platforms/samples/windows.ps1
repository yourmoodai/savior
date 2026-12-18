# Run in an x64 Visual Studio developer shell with the Windows SDK.
param([ValidateSet("debug","release")][string]$Mode = "release")
$ErrorActionPreference = "Stop"
$root = Resolve-Path "$PSScriptRoot/../.."
$output = "$root/.cache/samples/windows/$Mode"
$stage = "$output/package"
New-Item -ItemType Directory -Force $stage | Out-Null
Push-Location $output
try {
    $rust = if ($Mode -eq "debug") { "-g" } else { "-O" }
    $opt = if ($Mode -eq "debug") { "/Od" } else { "/O2" }
    rustc --edition=2024 --crate-type=staticlib --target x86_64-pc-windows-msvc -C target-feature=+crt-static $rust "$PSScriptRoot/demo.rs" -o demo.lib
    if ($LASTEXITCODE) { throw "rust sample failed" }
    cl.exe /nologo /EHsc /MT $opt "$PSScriptRoot/Savior.cpp" demo.lib /link /subsystem:windows /out:package\Savior.exe user32.lib advapi32.lib ntdll.lib ws2_32.lib userenv.lib bcrypt.lib dbghelp.lib synchronization.lib
    if ($LASTEXITCODE) { throw "native sample failed" }
    Copy-Item "$PSScriptRoot/AppxManifest.xml" $stage
    Add-Type -AssemblyName System.Drawing
    foreach ($logo in @{StoreLogo=50; Tile=150; App=44}.GetEnumerator()) {
        $size = $logo.Value
        $image = [Drawing.Bitmap]::new($size, $size)
        $graphics = [Drawing.Graphics]::FromImage($image)
        $font = [Drawing.Font]::new("Segoe UI", $size * 0.58, [Drawing.GraphicsUnit]::Pixel)
        try {
            $graphics.Clear([Drawing.Color]::FromArgb(17,66,61))
            $graphics.DrawString("S", $font, [Drawing.Brushes]::White, $size * 0.23, $size * 0.1)
            $image.Save("$stage/$($logo.Key).png", [Drawing.Imaging.ImageFormat]::Png)
        } finally { $font.Dispose(); $graphics.Dispose(); $image.Dispose() }
    }
    MakeAppx.exe pack /d $stage /p "$output/Savior.msix" /o
    if ($LASTEXITCODE) { throw "msix packaging failed" }
} finally { Pop-Location }
