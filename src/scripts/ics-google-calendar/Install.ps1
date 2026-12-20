# Installs the Google Calendar .ics handler for the current user only.
# Windows 11's protected UserChoice is never overwritten.
$ErrorActionPreference = 'Stop'
try {
    # PowerShell 7+ cannot compile WindowsApplication assemblies using Add-Type.
    # Re-execute via the built-in Windows PowerShell 5.1 when necessary.
    if ($PSVersionTable.PSVersion.Major -ge 7) {
        $ps51 = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
        & $ps51 -NoLogo -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath
        exit $LASTEXITCODE
    }

    $base = Join-Path $env:LOCALAPPDATA 'IcsToGoogleCalendar'
    $source = Join-Path $PSScriptRoot 'Open-IcsInGoogleCalendar.ps1'
    $csSource = Join-Path $PSScriptRoot 'IcsGoogleCalendarLauncher.cs'
    if (-not (Test-Path -LiteralPath $source)) { throw 'Open-IcsInGoogleCalendar.ps1 not found.' }
    if (-not (Test-Path -LiteralPath $csSource)) { throw 'IcsGoogleCalendarLauncher.cs not found.' }
    New-Item -ItemType Directory -Path $base -Force | Out-Null

    $dest = Join-Path $base 'Open-IcsInGoogleCalendar.ps1'
    $exe = Join-Path $base 'IcsGoogleCalendarLauncher.exe'
    Copy-Item -LiteralPath $source -Destination $dest -Force

    # Compile a tiny .NET Framework WinExe launcher locally; no downloaded binaries.
    if (Test-Path -LiteralPath $exe) { Remove-Item -LiteralPath $exe -Force }
    Add-Type -Path $csSource -OutputAssembly $exe -OutputType WindowsApplication -ErrorAction Stop
    if (-not (Test-Path -LiteralPath $exe)) { throw 'Failed to build launcher executable.' }

    $display = 'Google Calendar (Chrome)'
    $progId = 'IcsToGoogleCalendar.1'
    $classes = 'HKCU:\Software\Classes'
    $handler = Join-Path $classes $progId
    $openCommand = '"' + $exe + '" "%1"'

    New-Item -Path $handler -Force | Out-Null
    Set-Item -Path $handler -Value $display
    New-Item -Path (Join-Path $handler 'shell\open\command') -Force | Out-Null
    Set-Item -Path (Join-Path $handler 'shell\open\command') -Value $openCommand
    New-Item -Path (Join-Path $handler 'DefaultIcon') -Force | Out-Null
    Set-Item -Path (Join-Path $handler 'DefaultIcon') -Value ('"' + $exe + '",0')

    # Offer the app for .ics through the shell's Open With list.
    $openWith = Join-Path $classes '.ics\OpenWithProgids'
    New-Item -Path $openWith -Force | Out-Null
    New-ItemProperty -Path $openWith -Name $progId -PropertyType String -Value '' -Force | Out-Null

    $appKey = Join-Path $classes 'Applications\IcsGoogleCalendarLauncher.exe'
    New-Item -Path $appKey -Force | Out-Null
    New-ItemProperty -Path $appKey -Name 'FriendlyAppName' -PropertyType String -Value $display -Force | Out-Null
    $types = Join-Path $appKey 'SupportedTypes'
    New-Item -Path $types -Force | Out-Null
    New-ItemProperty -Path $types -Name '.ics' -PropertyType String -Value '' -Force | Out-Null
    $appCommand = Join-Path $appKey 'shell\open\command'
    New-Item -Path $appCommand -Force | Out-Null
    Set-Item -Path $appCommand -Value $openCommand

    $appPaths = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\IcsGoogleCalendarLauncher.exe'
    New-Item -Path $appPaths -Force | Out-Null
    Set-Item -Path $appPaths -Value $exe

    # App name must match the RegisteredApplications entry name.
    $capabilities = 'HKCU:\Software\IcsToGoogleCalendar\Capabilities'
    New-Item -Path $capabilities -Force | Out-Null
    New-ItemProperty -Path $capabilities -Name 'ApplicationName' -PropertyType String -Value $display -Force | Out-Null
    New-ItemProperty -Path $capabilities -Name 'ApplicationDescription' -PropertyType String -Value 'Opens a simple .ics event in Google Calendar using Chrome.' -Force | Out-Null
    $associations = Join-Path $capabilities 'FileAssociations'
    New-Item -Path $associations -Force | Out-Null
    New-ItemProperty -Path $associations -Name '.ics' -PropertyType String -Value $progId -Force | Out-Null

    $registered = 'HKCU:\Software\RegisteredApplications'
    New-Item -Path $registered -Force | Out-Null
    Remove-ItemProperty -Path $registered -Name 'IcsToGoogleCalendar' -ErrorAction SilentlyContinue
    New-ItemProperty -Path $registered -Name $display -PropertyType String -Value 'Software\IcsToGoogleCalendar\Capabilities' -Force | Out-Null

    # Notify the shell that applications / file associations have changed.
    Add-Type -Namespace IcsToGoogleCalendar -Name Shell -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("shell32.dll")]
public static extern void SHChangeNotify(uint eventId, uint flags, System.IntPtr item1, System.IntPtr item2);
'@ -ErrorAction Stop
    [IcsToGoogleCalendar.Shell]::SHChangeNotify(0x08000000, 0x1003, [IntPtr]::Zero, [IntPtr]::Zero)

    Write-Host 'Google Calendar (Chrome) を Windows に登録しました。' -ForegroundColor Green
    Write-Host '一度「設定」を閉じて開き直し、.ics の既定アプリに Google Calendar (Chrome) を選択してください。'
    Write-Host ('起動用アプリ: ' + $exe)
    Start-Process 'ms-settings:defaultapps'
}
catch {
    Write-Host ('インストール失敗: ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
