using System;

namespace LhmReader;

public sealed class PawnIoDriverUnavailableException : Exception
{
    public PawnIoDriverUnavailableException()
        : base(PawnIoDriverProbe.UnavailableError)
    {
    }
}