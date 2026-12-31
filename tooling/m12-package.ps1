param([int]$Port=54962)
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $root
& .\tooling\activate.ps1
if ((Get-FileHash -LiteralPath '.tools/electron.zip').Hash -ne 'ecd177071a451c969516cc945187ea1c9dcd5c95804c852081e8d36a994c7600'){throw 'Electron archive digest mismatch'}
$dest=Join-Path $root '.local/m12-package'
if(Test-Path -LiteralPath $dest){throw 'Use a fresh package directory'}
$lab=Join-Path $root '.local/m5-lab'
if(Test-Path -LiteralPath $lab){throw 'Build from clean inputs, preserve existing lab'}
node tooling/m5/bundle.mjs $Port --service
if($LASTEXITCODE){throw 'Store Core package failed'}
$stage=Join-Path $root ('.local/build-'+[guid]::NewGuid())
$payload=Join-Path $stage 'payload'
New-Item -ItemType Directory -Path $stage|Out-Null
Copy-Item -LiteralPath $lab -Destination $payload -Recurse
Rename-Item -LiteralPath "$payload/DineHaloLab.exe" -NewName DineHalo.exe
Rename-Item -LiteralPath "$payload/DineHaloLab.xml" -NewName DineHalo.xml
$xml=(Get-Content -Raw -LiteralPath "$payload/DineHalo.xml").Replace('DineHaloLab','DineHaloStore').Replace(' (lab preview)','').Replace('Isolated Store Core service rehearsal','DineHalo Store Core').Replace('value="relaxed"','value="strict"')
[IO.File]::WriteAllText("$payload/DineHalo.xml",$xml)
Expand-Archive -LiteralPath .tools/electron.zip -DestinationPath "$payload/terminal"
$client=Join-Path $payload 'terminal/resources/app'
New-Item -ItemType Directory -Path $client|Out-Null
foreach($file in 'electron.mjs','electron-window.mjs','electron-policy.mjs'){
Copy-Item -LiteralPath "tooling/m5/$file" -Destination $client
}
[IO.File]::WriteAllText("$client/package.json",'{"name":"dinehalo","version":"1.0.0","main":"electron.mjs"}')
[IO.File]::WriteAllText("$payload/Terminal.cmd","@echo off`r`nset DINEHALO_ORIGIN=http://127.0.0.1:$Port`r`nstart `"`" `"%~dp0terminal\electron.exe`"`r`n")
Copy-Item -LiteralPath tooling/m12-release.mjs -Destination $stage
$hash=node tooling/m12-release.mjs digest $payload
if($LASTEXITCODE){throw 'Verification failed'}
[IO.File]::WriteAllText("$stage/payload.sha256",$hash)
Move-Item -LiteralPath $stage -Destination $dest
Write-Output "Windows x64 package $dest $hash"
