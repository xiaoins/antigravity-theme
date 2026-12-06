using System;

namespace ObsidianPrism.WgcBridge;

internal interface ICaptureSource : IDisposable
{
    string BackendName { get; }
    bool BorderDisabled { get; }
    IntPtr CurrentHwnd { get; }
    bool IsPaused { get; }
    long FrameCounter { get; }
    long LastFrameTick { get; }
    bool HasRealFrame { get; }
    IntPtr D3D11Device { get; }
    IntPtr D3D11Context { get; }
    long DeviceGeneration { get; }

    event Action? TargetClosed;
    event Action<long>? FrameReady;

    void SetTargetFps(int fps);
    void Start(IntPtr hwnd);
    void Rebind(IntPtr newHwnd);
    void PauseCapture();
    bool ResumeCapture(IntPtr fallbackHwnd = default);
    void ResetFrameState();
    bool TryCopyLatestFrame(byte[] destination);
    bool TryCopyLatestGpuTexture(IntPtr dstBgraTexture, out long frameSeq);
}
