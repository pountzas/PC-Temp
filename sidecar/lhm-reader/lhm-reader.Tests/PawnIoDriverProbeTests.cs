using LhmPawnIo = LibreHardwareMonitor.PawnIo.PawnIo;
using Xunit;

namespace LhmReader.Tests;

public sealed class PawnIoDriverProbeTests
{
    [Fact]
    public void read_snapshot_throws_when_test_override_reports_driver_unloaded()
    {
        PawnIoDriverProbe.TestOverrideIsLoaded = false;
        try
        {
            using var probe = new LhmCpuProbe();
            probe.Open();
            Assert.Throws<PawnIoDriverUnavailableException>(() => probe.ReadSnapshot());
        }
        finally
        {
            PawnIoDriverProbe.TestOverrideIsLoaded = null;
        }
    }

    [Fact]
    public void IsDriverLoaded_returns_false_when_not_installed_without_override()
    {
        PawnIoDriverProbe.TestOverrideIsLoaded = null;
        try
        {
            if (LhmPawnIo.IsInstalled)
            {
                return;
            }

            var loaded = PawnIoDriverProbe.IsDriverLoaded();
            Assert.False(loaded);
        }
        finally
        {
            PawnIoDriverProbe.TestOverrideIsLoaded = null;
        }
    }
}