# Dot-source from the worktree root. Isolated from the integration suite's PG cluster.
param([int]$Port=54687,[switch]$Stop)
$ErrorActionPreference='Stop'
if ((Resolve-Path '.').Path -ne (Resolve-Path (Join-Path $PSScriptRoot '..')).Path) {throw 'Run from the worktree root'}
if ($Port -lt 1024 -or $Port -gt 65535) {throw 'Invalid development port'}
$bin='.tools/node_modules/@embedded-postgres/windows-x64/native/bin'
$cluster='.local/cloud-pg'
$pw='.local/cloud-pg-pass'
$envPath='.local/cloud-dev.json'
if ($Stop) {
  & "$bin/pg_ctl.exe" stop -D $cluster -m fast -w
  if ($LASTEXITCODE) {throw 'Cluster did not stop'}
  return
}
if (!(Test-Path "$bin/pg_ctl.exe")) {
  npm.cmd install --prefix .tools --no-audit --no-fund --ignore-scripts '@embedded-postgres/windows-x64@17.12.0-beta.19'
  if ($LASTEXITCODE) {throw 'PostgreSQL install failed'}
}
New-Item -ItemType Directory -Force .local | Out-Null
if (!(Test-Path $cluster)) {
  if (!(Test-Path $pw)) { [IO.File]::WriteAllText((Join-Path $PWD $pw), [Guid]::NewGuid().ToString('N')) }
  & "$bin/initdb.exe" -D $cluster -U dinehalo -A scram-sha-256 "--pwfile=$pw" -E UTF8 --locale=C
  if ($LASTEXITCODE) {throw 'Cluster initialization failed'}
}
. "$PSScriptRoot/m9-credentials.ps1"
$keys=Get-DineHaloCloudKeys -Path $envPath
& "$bin/pg_ctl.exe" status -D $cluster | Out-Null
if ($LASTEXITCODE) {
  & "$bin/pg_ctl.exe" start -D $cluster -l .local/cloud-pg.log -o "-h 127.0.0.1 -p $Port" -w
  if ($LASTEXITCODE) {throw 'Cluster startup failed'}
}
if ((Get-Content "$cluster/postmaster.pid")[3] -ne "$Port") {throw 'Cluster running on a different port'}
$env:DINEHALO_TEST_PG='postgresql://dinehalo:'+(Get-Content -Raw $pw).Trim()+"@127.0.0.1:$Port/postgres"
$env:DINEHALO_MANAGER_TOKEN=$keys.manager
$env:DINEHALO_CLOUD_TOKEN=$keys.host
$env:DINEHALO_CLOUD_STORE='pine-garden'
$env:DINEHALO_CLOUD_GENERATION='1'
$env:CLOUD_PORT='4389'
$env:DINEHALO_CLOUD_URL='http://127.0.0.1:4389'
$env:DINEHALO_ENV='m7'
Write-Host 'Isolated Cloud Core environment ready. Use the same script in each terminal.'
