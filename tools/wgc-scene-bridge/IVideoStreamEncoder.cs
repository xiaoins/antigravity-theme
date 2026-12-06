using System;
using System.Threading;

namespace ObsidianPrism.WgcBridge;

internal interface IVideoStreamEncoder : IDisposable
{
    string ActiveEncoder { get; }
    string EncoderBackend { get; }

    event Action<byte[], bool>? AccessUnitReady;
    event Action<string>? EncoderFailed;

    void Start(CancellationToken parentCt);
    void UpdateTargetFps(int fps);
    byte[]? GetLatestKeyframePacket();
    bool TryWriteFrame(byte[] bgraFrame);
    bool TryEncodeFromSource(ICaptureSource source, long frameSeq);
}
