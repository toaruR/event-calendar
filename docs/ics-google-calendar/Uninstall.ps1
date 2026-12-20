# Removes registrations created by Install.ps1. Does not touch Windows' protected UserChoice.
$ErrorActionPreference = 'Stop'
$progId = 'IcsToGoogleCalendar.1'
Remove-Item -Path 'HKCU:\Software\Classes\IcsToGoogleCalendar.1' -Recurse -Force -ErrorAction SilentlyContinue
Remove-ItemProperty -Path 'HKCU:\Software\Classes\.ics\OpenWithProgids' -Name $progId -ErrorAction SilentlyContinue
Remove-Item -Path 'HKCU:\Software\Classes\Applications\IcsGoogleCalendarLauncher.exe' -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\IcsGoogleCalendarLauncher.exe' -Recurse -Force -ErrorAction SilentlyContinue
Remove-ItemProperty -Path 'HKCU:\Software\RegisteredApplications' -Name 'Google Calendar (Chrome)' -ErrorAction SilentlyContinue
Remove-ItemProperty -Path 'HKCU:\Software\RegisteredApplications' -Name 'IcsToGoogleCalendar' -ErrorAction SilentlyContinue
Remove-Item -Path 'HKCU:\Software\IcsToGoogleCalendar' -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item -Path (Join-Path $env:LOCALAPPDATA 'IcsToGoogleCalendar') -Recurse -Force -ErrorAction SilentlyContinue
Write-Host 'ツールの登録を削除しました。必要なら .ics の既定アプリを変更してください。'
