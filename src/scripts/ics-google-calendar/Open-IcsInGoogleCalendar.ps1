# Open an ordinary single-event .ics file in Google Calendar's event editor.
# Complex invitations and recurring/multiple events are redirected to Google's import screen.
# Requires Windows PowerShell 5.1 or newer. Does not upload files to third-party services.
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string] $Path
)

$ErrorActionPreference = 'Stop'

function Show-Info([string] $message, [string] $title = 'ICS -> Google Calendar') {
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show($message, $title, 'OK', 'Information')
}

function Open-InChrome([string] $url) {
    $paths = @()
    if ($env:ProgramFiles) {
        $paths += (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe')
    }
    $programFilesX86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
    if ($programFilesX86) {
        $paths += (Join-Path $programFilesX86 'Google\Chrome\Application\chrome.exe')
    }
    if ($env:LOCALAPPDATA) {
        $paths += (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')
    }
    $chrome = $null
    foreach ($candidate in $paths) {
        if (Test-Path -LiteralPath $candidate) { $chrome = $candidate; break }
    }
    if ($chrome) {
        Start-Process -FilePath $chrome -ArgumentList $url
    } else {
        Start-Process $url # Use system default browser if Chrome is not detected.
    }
}

function Open-Import([string] $explanation) {
    Show-Info "$explanation`n`nGoogle Calendarの『インポートとエクスポート』を開きます。`n元の .ics ファイルを選んでインポートしてください。"
    Open-InChrome 'https://calendar.google.com/calendar/u/0/r/settings/export'
}

function Get-Property([string] $eventBody, [string] $key) {
    $m = [regex]::Match($eventBody, '(?m)^' + [regex]::Escape($key) + '(?<params>;[^:\r\n]*)?:(?<value>[^\r\n]*)\r?$', [Text.RegularExpressions.RegexOptions]::IgnoreCase)
    if (-not $m.Success) { return $null }
    return [pscustomobject]@{ Params = $m.Groups['params'].Value; Value = $m.Groups['value'].Value }
}

function Decode-ICalText([string] $s) {
    if ($null -eq $s) { return '' }
    $s = $s -replace '(?i)\\n', "`n"
    $s = $s -replace '\\,', ','
    $s = $s -replace '\\;', ';'
    $s = $s -replace '\\\\', '\'
    return $s
}

function Parse-ICalDate($property) {
    if ($null -eq $property) { return $null }
    $raw = $property.Value
    $params = $property.Params
    $tzid = ''
    if ($params -match '(?i)(?:^|;)TZID=(?:"([^"]+)"|([^;]+))') {
        $tzid = if ($Matches[1]) { $Matches[1] } else { $Matches[2] }
    }
    $allDay = ($params -match '(?i)(?:^|;)VALUE=DATE(?:;|$)') -or ($raw -match '^\d{8}$')
    if ($allDay -and $raw -match '^\d{8}$') {
        return [pscustomobject]@{ Value=$raw; AllDay=$true; TimeZone=''; Utc=$false }
    }
    if ($raw -notmatch '^\d{8}T\d{6}Z?$') { return $null }
    $utc = $raw.EndsWith('Z')
    return [pscustomobject]@{ Value=$raw; AllDay=$false; TimeZone=$tzid; Utc=$utc }
}

function Enc([string] $text) {
    return [uri]::EscapeDataString($text)
}

try {
    $fullPath = (Resolve-Path -LiteralPath $Path).ProviderPath
    if ([IO.Path]::GetExtension($fullPath) -ine '.ics') { throw 'ICSファイルを指定してください。' }
    $ics = [IO.File]::ReadAllText($fullPath, [Text.Encoding]::UTF8)
    $ics = $ics -replace '\r?\n[ \t]', '' # RFC 5545 line folding
    $events = [regex]::Matches($ics, '(?ms)^BEGIN:VEVENT\r?\n(.*?)^END:VEVENT\r?$')

    if ($ics -match '(?im)^METHOD:CANCEL\r?$' -or $ics -match '(?im)^STATUS:CANCELLED\r?$') {
        Show-Info 'これはキャンセル通知の可能性があります。誤登録を避けるため新規予定は作成しません。'
        exit 0
    }
    if ($events.Count -ne 1) {
        Open-Import 'このファイルには複数件、または解析できない形式の予定が含まれています。'
        exit 0
    }

    $ev = $events[0].Groups[1].Value
    if ($ev -match '(?im)^(RRULE|RDATE|EXDATE|RECURRENCE-ID|DURATION):|^(RRULE|RDATE|EXDATE|RECURRENCE-ID|DURATION);') {
        Open-Import '繰り返し予定や例外を含むため、正確な登録には標準インポートを使ってください。'
        exit 0
    }
    $start = Parse-ICalDate (Get-Property $ev 'DTSTART')
    $end = Parse-ICalDate (Get-Property $ev 'DTEND')
    if ($null -eq $start -or $null -eq $end -or $start.AllDay -ne $end.AllDay -or $start.Utc -ne $end.Utc -or $start.TimeZone -ne $end.TimeZone) {
        Open-Import '日時やタイムゾーンが単純な形式ではないため、標準インポートを使ってください。'
        exit 0
    }

    $summary = Get-Property $ev 'SUMMARY'
    $location = Get-Property $ev 'LOCATION'
    $description = Get-Property $ev 'DESCRIPTION'
    $title = if ($summary) { Decode-ICalText $summary.Value } else { '(無題)' }
    $loc = if ($location) { Decode-ICalText $location.Value } else { '' }
    $details = if ($description) { Decode-ICalText $description.Value } else { '' }

    # Google Calendar's event composer uses YYYYMMDD/YYYMMDD for all-day,
    # or YYYYMMDDTHHMMSS[Z] for timed events. End dates remain exclusive.
    $url = 'https://calendar.google.com/calendar/render?action=TEMPLATE'
    $url += '&text=' + (Enc $title)
    $url += '&dates=' + (Enc ($start.Value + '/' + $end.Value))
    if ($start.TimeZone) { $url += '&ctz=' + (Enc $start.TimeZone) }
    if ($loc) { $url += '&location=' + (Enc $loc) }
    if ($details) { $url += '&details=' + (Enc $details) }
    if ($url.Length -gt 7000) {
        Open-Import '説明文が長く、URLでの登録に適さないため標準インポートを使ってください。'
        exit 0
    }
    Open-InChrome $url
}
catch {
    Show-Info $_.Exception.Message 'ICS -> Google Calendar: エラー'
    exit 1
}
