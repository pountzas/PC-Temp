using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
using LhmPawnIo = LibreHardwareMonitor.PawnIo.PawnIo;

namespace LhmReader;

/// <summary>Detects whether the PawnIO kernel device is loaded for MSR reads.</summary>
public static class PawnIoDriverProbe
{
    public const string UnavailableError = "PawnIO driver unavailable";
    private const string DevicePath = @"\\?\GLOBALROOT\Device\PawnIO";
    private const uint ReadWrite = 3;
    private const uint ShareReadWrite = 3;
    private const uint OpenExisting = 3;
    private const uint FileAttributeNormal = 0x80;

    /// <summary>When set, overrides <see cref="IsDriverLoaded"/> (unit tests only).</summary>
    internal static bool? TestOverrideIsLoaded { get; set; }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(
        string lpFileName, uint dwDesiredAccess, uint dwShareMode, IntPtr lpSecurityAttributes,
        uint dwCreationDisposition, uint dwFlagsAndAttributes, IntPtr hTemplateFile);

    public static bool IsDriverLoaded()
    {
        if (TestOverrideIsLoaded is bool forced)
        {
            return forced;
        }

        if (!LhmPawnIo.IsInstalled)
        {
            return false;
        }

        using var handle = CreateFileW(DevicePath, ReadWrite, ShareReadWrite, IntPtr.Zero,
            OpenExisting, FileAttributeNormal, IntPtr.Zero);
        return !handle.IsInvalid;
    }
}