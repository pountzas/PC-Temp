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
}