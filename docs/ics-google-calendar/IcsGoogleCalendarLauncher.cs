using System;
using System.Diagnostics;
using System.IO;

// Launcher registered as a real Windows application for .ics files.
// Starts the bundled, human-readable PowerShell calendar parser.
internal static class IcsGoogleCalendarLauncher
{
    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length == 0) return;
        string script = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Open-IcsInGoogleCalendar.ps1");
        string powershell = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),
                                         @"System32\WindowsPowerShell\v1.0\powershell.exe");
        if (!File.Exists(script) || !File.Exists(powershell)) return;
        ProcessStartInfo p = new ProcessStartInfo();
        p.FileName = powershell;
        p.Arguments = "-NoLogo -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + script + "\" \"" + args[0] + "\"";
        p.UseShellExecute = false;
        p.CreateNoWindow = true;
        Process.Start(p);
    }
}
