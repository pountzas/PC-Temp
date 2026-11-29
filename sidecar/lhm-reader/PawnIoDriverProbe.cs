using System;
using System.Reflection;
using LhmPawnIo = LibreHardwareMonitor.PawnIo.PawnIo;

namespace LhmReader;

/// <summary>Detects whether the PawnIO kernel device is loaded for MSR reads.</summary>
public static class PawnIoDriverProbe
{
    public const string UnavailableError = "PawnIO driver unavailable";

    /// <summary>When set, overrides <see cref="IsDriverLoaded"/> (unit tests only).</summary>
    public static bool? TestOverrideIsLoaded { get; set; }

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

        var pawn = CreateDriverProbe();
        try
        {
            return pawn.IsLoaded;
        }
        finally
        {
            pawn.Close();
        }
    }

    private static LhmPawnIo CreateDriverProbe()
    {
        return (LhmPawnIo)Activator.CreateInstance(
            typeof(LhmPawnIo),
            BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.CreateInstance,
            binder: null,
            args: new object?[] { null },
            culture: null)!;
    }
}