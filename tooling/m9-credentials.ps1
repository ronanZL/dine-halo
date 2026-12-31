# Windows development only. ConvertFrom-SecureString uses current-user DPAPI.
function Get-DineHaloCloudKeys([string]$Path) {
  $target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
  $exists = Test-Path -LiteralPath $target
  $config = if ($exists) {
    Get-Content -LiteralPath $target -Raw -Encoding UTF8 | ConvertFrom-Json
  } else {
    [pscustomobject]@{manager=[Guid]::NewGuid().ToString();host=[Guid]::NewGuid().ToString()}
  }
  if ($config.manager -and !$config.managerProtected) {
    $protected = ConvertTo-SecureString -String $config.manager -AsPlainText -Force | ConvertFrom-SecureString
    $config | Add-Member -NotePropertyName managerProtected -NotePropertyValue $protected
    $config.PSObject.Properties.Remove('manager')
    $temp = $target + '.' + [Guid]::NewGuid().ToString('N')
    [IO.File]::WriteAllText($temp, ($config | ConvertTo-Json -Depth 20))
    if ($exists) { [IO.File]::Replace($temp, $target, [NullString]::Value) }
    else { [IO.File]::Move($temp, $target) }
  }
  $secure = ConvertTo-SecureString -String $config.managerProtected -ErrorAction Stop
  return @{manager=[PSCredential]::new('manager', $secure).GetNetworkCredential().Password;host=$config.host}
}
