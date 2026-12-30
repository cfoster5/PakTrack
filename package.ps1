$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
node build.js
if ($LASTEXITCODE) {throw "HTML build failed"}
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /reference:System.Web.Extensions.dll /reference:System.Windows.Forms.dll /resource:PakTrack.html /out:PakTrack.exe PakTrack.cs
if ($LASTEXITCODE) {throw "Launcher build failed"}
Compress-Archive -LiteralPath PakTrack.exe,PakTrack.html -DestinationPath PakTrack.zip -Force
