$ErrorActionPreference = 'Stop'
$source = $env:PI_DESK_REPLACE_FROM
$target = $env:PI_DESK_REPLACE_TO
$backup = Join-Path ([IO.Path]::GetDirectoryName($source)) 'previous.exe'
try {
    # The portable launcher releases its executable after Electron and its host exit.
    for ($attempt = 0; ; $attempt++) {
        try { [IO.File]::Replace($source, $target, $backup); break }
        catch [IO.IOException] {
            if ($attempt -ge 120) { throw }
            Start-Sleep -Milliseconds 500
        }
    }
    try { Start-Process -FilePath $target }
    catch { [IO.File]::Replace($backup, $target, $source); throw }
    [IO.File]::Delete($backup)
    [IO.Directory]::Delete([IO.Path]::GetDirectoryName($source))
} catch {
    Add-Type -AssemblyName PresentationFramework
    $message = if ($env:PI_DESK_UI_LANG -eq 'en') { 'Could not replace Pi Desk. The downloaded update is in' } else { '无法替换 Pi Desk。已下载的更新保存在' }
    [void][Windows.MessageBox]::Show("$message`n$([IO.Path]::GetDirectoryName($source))", 'Pi Desk')
}
