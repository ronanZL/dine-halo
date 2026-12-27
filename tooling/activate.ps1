# Dot-source from the repository root. Only this PowerShell process changes.
$root = Join-Path $PSScriptRoot '..\.tools'
$node = Join-Path $root 'node_modules\node-win-x64\bin'
$bin = Join-Path $root 'node_modules\.bin'
if (!(Test-Path "$node\node.exe") -or !(Test-Path "$bin\pnpm.cmd")) {
    npm.cmd install --prefix $root --no-audit --no-fund --ignore-scripts node-win-x64@26.15.1 pnpm@10.34.10
    if ($LASTEXITCODE) { throw 'Toolchain installation failed' }
}
$env:Path = "$node;$bin;$env:Path"
node -v
pnpm.cmd -v
