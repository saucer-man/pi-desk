$ErrorActionPreference = 'Stop'
Wait-Process -Id $env:PI_DESK_REPLACE_PID -ErrorAction SilentlyContinue
$archive = [IO.Path]::GetFullPath($env:PI_DESK_REPLACE_FROM)
$exe = [IO.Path]::GetFullPath($env:PI_DESK_REPLACE_TO)
$root = [IO.Path]::GetDirectoryName($exe)
$stage = [IO.Path]::GetDirectoryName($archive)
if ([IO.Path]::GetDirectoryName($stage) -ne $root -or [IO.Path]::GetFileName($stage) -notlike '.pi-desk-update-*') { throw 'Invalid update directory' }
$payload = Join-Path $stage 'new'
$changed = [Collections.Generic.List[object]]::new()
try {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, $payload)
    if (![IO.File]::Exists((Join-Path $payload 'Pi Desk.exe'))) { throw 'Missing Pi Desk.exe' }
    foreach ($file in [IO.Directory]::EnumerateFiles($payload, '*', 'AllDirectories')) {
        $relative = $file.Substring($payload.Length + 1)
        $target = if ($relative -eq 'Pi Desk.exe') { $exe } else { Join-Path $root $relative }
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
        $backup = $null
        if ([IO.File]::Exists($target)) {
            $backup = Join-Path $stage ("previous-" + $changed.Count)
            for ($attempt = 0; ; $attempt++) {
                try { [IO.File]::Replace($file, $target, $backup); break }
                catch [IO.IOException] {
                    if ($attempt -ge 10) { throw }
                    Start-Sleep -Milliseconds 300
                }
            }
        } else { [IO.File]::Move($file, $target) }
        $changed.Add(@{ target = $target; backup = $backup })
    }
    Start-Process -FilePath $exe -WorkingDirectory $root -ArgumentList ('"--user-data-dir=' + $env:PI_DESK_USER_DATA + '"')
} catch {
    try {
        for ($i = $changed.Count - 1; $i -ge 0; $i--) {
            $entry = $changed[$i]
            if ($entry.backup) { [IO.File]::Copy($entry.backup, $entry.target, $true) }
            else { [IO.File]::Delete($entry.target) }
        }
    } finally {
        Add-Type -AssemblyName PresentationFramework
        $message = if ($env:PI_DESK_UI_LANG -eq 'en') { 'Could not update Pi Desk. The update files are in' } else { '更新失败。更新包和备份保存在' }
        [void][Windows.MessageBox]::Show("$message`n$stage", 'Pi Desk')
    }
    exit 1
}
[IO.Directory]::Delete($stage, $true)
