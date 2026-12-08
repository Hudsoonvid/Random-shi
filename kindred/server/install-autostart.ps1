# Optional: start the Kindred server automatically when you log in to Windows.
# Run once:   powershell -ExecutionPolicy Bypass -File install-autostart.ps1
# Undo:       delete "Kindred server.lnk" from your Startup folder (Win+R, shell:startup).
$startup = [Environment]::GetFolderPath('Startup')
$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut((Join-Path $startup 'Kindred server.lnk'))
$lnk.TargetPath = Join-Path $PSScriptRoot 'start-kindred.cmd'
$lnk.WorkingDirectory = $PSScriptRoot
$lnk.WindowStyle = 7  # start minimized
$lnk.Save()
Write-Host "Kindred will start when you log in. Shortcut: $($lnk.FullName)"
