$ErrorActionPreference = 'Stop'
$framework = Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319'
$metadata = Join-Path $env:windir 'System32\WinMetadata'
$runtime = Get-ChildItem "$env:windir\Microsoft.NET\assembly\GAC_MSIL\System.Runtime" -Filter System.Runtime.dll -Recurse | Select-Object -First 1
$output = Join-Path $PSScriptRoot '..\..\dist\fixture-wgc.exe'
& "$framework\csc.exe" /nologo /target:exe /platform:x64 "/out:$output" "/r:$framework\System.Runtime.WindowsRuntime.dll" "/r:$framework\System.Runtime.InteropServices.WindowsRuntime.dll" "/r:$($runtime.FullName)" "/r:$metadata\Windows.Foundation.winmd" "/r:$metadata\Windows.Graphics.winmd" "/r:$metadata\Windows.Storage.winmd" "$PSScriptRoot\SyntheticCapture.cs"
exit $LASTEXITCODE
