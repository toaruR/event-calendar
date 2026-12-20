ICS -> Google Calendar (Chrome) / Windows 11
============================================

Install:
  1. Extract this ZIP.
  2. Open PowerShell in the extracted folder and run:
     powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Install.ps1
  3. Close Settings if open. Open Settings > Apps > Default apps.
     Search .ics > choose Google Calendar (Chrome) > Set default.
  4. Double-click a single-event .ics file to verify.

Notes:
  * No administrator permission required.
  * Install.ps1 locally builds IcsGoogleCalendarLauncher.exe from the
    included source file IcsGoogleCalendarLauncher.cs using Windows PowerShell 5.1.
    No ready-made executable is downloaded.
  * The launcher starts Open-IcsInGoogleCalendar.ps1 for the clicked .ics file.
  * Simple single events open a Chrome Google Calendar editor with fields filled.
    You still must click Save in Google Calendar.
  * Recurrences, multiple events, or special cases open Google's import page.
  * Windows 11 controls UserChoice: changing the default is done by the user.

Uninstall:
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Uninstall.ps1
  After uninstall, if necessary switch .ics back to Outlook in Default apps.

For the previously installed v1/v2, running the new Install.ps1 is enough.
