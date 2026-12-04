$ErrorActionPreference = 'Stop'
$source = $env:PI_DESK_REPLACE_FROM
$target = $env:PI_DESK_REPLACE_TO
$backup = Join-Path ([IO.Path]::GetDirectoryName($source)) 'previous.exe'
try {
    # The portable launcher releases its executable after Electron and its host exit.
    $launcher = Get-Process -Id ([int]$env:PI_DESK_LAUNCHER_PID) -ErrorAction SilentlyContinue
    if ($launcher -and $launcher.Path -eq $target) { $launcher.WaitForExit(120000) | Out-Null }
    for ($attempt = 0; ; $attempt++) {
        try { [IO.File]::Replace($source, $target, $backup); break }
        catch [IO.IOException] {
            if ($attempt -ge 120) { throw }
            Start-Sleep -Milliseconds 500
        }
    }
    try { Start-Process -FilePath $target -WorkingDirectory ([IO.Path]::GetDirectoryName($target)) }
    catch { [IO.File]::Replace($backup, $target, $source); throw }
} catch {
    Add-Type -AssemblyName PresentationFramework
    $message = if ($env:PI_DESK_UI_LANG -eq 'en') { 'Could not replace Pi Desk. The downloaded update is in' } else { '无法替换 Pi Desk。已下载的更新保存在' }
    [void][Windows.MessageBox]::Show("$message`n$([IO.Path]::GetDirectoryName($source))", 'Pi Desk')
    exit 1
}
# A scanner or the old launcher can briefly retain its backup after the update succeeds.
for ($attempt = 0; $attempt -lt 20; $attempt++) {
    try {
        [IO.File]::Delete($backup)
        [IO.Directory]::Delete([IO.Path]::GetDirectoryName($source))
        break
    } catch { Start-Sleep -Milliseconds 500 }
}
