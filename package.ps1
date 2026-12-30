$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
node build.js
if ($LASTEXITCODE) { throw 'HTML build failed' }
go build -trimpath -ldflags '-s -w -H=windowsgui' -o PakTrack.exe .
if ($LASTEXITCODE) { throw 'Windows launcher build failed' }
Compress-Archive -LiteralPath PakTrack.exe,PakTrack.html -DestinationPath PakTrack.zip -Force
