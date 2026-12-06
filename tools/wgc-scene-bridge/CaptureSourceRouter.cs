using System;
using System.Threading;

namespace ObsidianPrism.WgcBridge;

internal sealed class CaptureSourceRouter : ICaptureSource
{
    private readonly int _width;
    private readonly int _height;
    private readonly string _mode;
    private readonly object _switchLock = new();
    private ICaptureSource _active;
    private long _deviceGeneration = 1;
    private int _targetFps = 60;
    private long _fpsGen;
    private bool _disposed;

    public CaptureSourceRouter(string mode, int width, int height)
    {
        _mode = mode;
        _width = width;
        _height = height;
        _active = CreateInitialSource();
        Hook(_active);
    }

    public string BackendName { get { lock (_switchLock) return _active.BackendName; } }
    public bool BorderDisabled { get { lock (_switchLock) return !_disposed && _active.BorderDisabled; } }
    public IntPtr CurrentHwnd { get { lock (_switchLock) return _disposed ? IntPtr.Zero : _active.CurrentHwnd; } }
    public bool IsPaused { get { lock (_switchLock) return _disposed || _active.IsPaused; } }
    public long FrameCounter { get { lock (_switchLock) return _disposed ? 0 : _active.FrameCounter; } }
    public long LastFrameTick { get { lock (_switchLock) return _disposed ? 0 : _active.LastFrameTick; } }
    public bool HasRealFrame { get { lock (_switchLock) return !_disposed && _active.HasRealFrame; } }
    public IntPtr D3D11Device { get { lock (_switchLock) return _disposed ? IntPtr.Zero : _active.D3D11Device; } }
    public IntPtr D3D11Context { get { lock (_switchLock) return _disposed ? IntPtr.Zero : _active.D3D11Context; } }
    public long DeviceGeneration => Volatile.Read(ref _deviceGeneration);

    public event Action? TargetClosed;
    public event Action<long>? FrameReady;

    public void SetTargetFps(int fps)
    {
        var next = fps <= 0 ? 0 : Math.Clamp(fps, 1, 120);
        lock (_switchLock)
        {
            if (_disposed) return;
            _targetFps = next;
            _fpsGen++;
            _active.SetTargetFps(next);
        }
    }

    public void Start(IntPtr hwnd)
    {
        var cur = GetActiveSnapshot();
        if (cur is null) return;
        try
        {
            cur.Start(hwnd);
        }
        catch when (_mode == "auto" && IsWgcSource(cur))
        {
            Console.Error.WriteLine("[capture-router] wgc_start_failed switching=printwindow-renderfull");
            SwitchToPrintWindow(hwnd);
            return;
        }

        if (_mode == "auto" && IsWgcSource(cur) && !cur.BorderDisabled)
        {
            Console.Error.WriteLine("[capture-router] wgc_borderless_unavailable switching=printwindow-renderfull");
            SwitchToPrintWindow(hwnd);
        }
    }

    public void Rebind(IntPtr newHwnd)
    {
        var cur = GetActiveSnapshot();
        if (cur is null) return;
        try
        {
            cur.Rebind(newHwnd);
        }
        catch when (_mode == "auto" && IsWgcSource(cur))
        {
            Console.Error.WriteLine("[capture-router] wgc_rebind_failed switching=printwindow-renderfull");
            SwitchToPrintWindow(newHwnd);
            return;
        }

        if (_mode == "auto" && IsWgcSource(cur) && !cur.BorderDisabled)
        {
            Console.Error.WriteLine("[capture-router] wgc_borderless_unavailable_on_rebind switching=printwindow-renderfull");
            SwitchToPrintWindow(newHwnd);
        }
    }

    public void PauseCapture()
    {
        GetActiveSnapshot()?.PauseCapture();
    }

    public bool ResumeCapture(IntPtr fallbackHwnd = default)
    {
        var cur = GetActiveSnapshot();
        return cur is not null && cur.ResumeCapture(fallbackHwnd);
    }

    public void ResetFrameState()
    {
        GetActiveSnapshot()?.ResetFrameState();
    }

    public bool TryCopyLatestFrame(byte[] destination)
    {
        lock (_switchLock) return !_disposed && _active.TryCopyLatestFrame(destination);
    }

    public bool TryCopyLatestGpuTexture(IntPtr dstBgraTexture, out long frameSeq)
    {
        lock (_switchLock)
        {
            if (_disposed) { frameSeq = 0; return false; }
            return _active.TryCopyLatestGpuTexture(dstBgraTexture, out frameSeq);
        }
    }

    public bool TryUsePrintWindowFallback(IntPtr hwnd)
    {
        lock (_switchLock)
        {
            if (_disposed || _mode != "auto" || !IsWgcSource(_active)) return false;
        }
        SwitchToPrintWindow(hwnd);
        return true;
    }

    /// <summary>WGC 后端是否超过 stallMs 未产出新帧（切换到 PrintWindow 离屏后永远返回 false）。</summary>
    public bool IsWgcStalled(int stallMs)
    {
        lock (_switchLock)
        {
            if (_disposed || !IsWgcSource(_active)) return false;
            var lastTick = _active.LastFrameTick;
            return lastTick > 0 && Environment.TickCount64 - lastTick > Math.Max(1, stallMs);
        }
    }

    private ICaptureSource? GetActiveSnapshot()
    {
        lock (_switchLock) return _disposed ? null : _active;
    }

    private static bool IsWgcSource(ICaptureSource source) =>
        source.BackendName.StartsWith("wgc", StringComparison.Ordinal);

    private ICaptureSource CreateInitialSource()
    {
        return _mode == "printwindow"
            ? new PrintWindowCapturer(_width, _height)
            : new WgcCapturer(_width, _height);
    }

    private void SwitchToPrintWindow(IntPtr hwnd)
    {
        int initialFps;
        long buildFpsGen;
        lock (_switchLock)
        {
            if (_disposed || !IsWgcSource(_active)) return;
            initialFps = _targetFps;
            buildFpsGen = _fpsGen;
        }

        var next = new PrintWindowCapturer(_width, _height);
        next.SetTargetFps(initialFps);

        ICaptureSource prev;
        lock (_switchLock)
        {
            if (_disposed || !IsWgcSource(_active))
            {
                next.Dispose();
                return;
            }
            prev = _active;
            Unhook(prev);
            _active = next;
            if (_fpsGen != buildFpsGen || _targetFps != initialFps)
            {
                next.SetTargetFps(_targetFps);
            }
            Interlocked.Increment(ref _deviceGeneration);
            Hook(next);
        }

        try { prev.Dispose(); } catch { }
        lock (_switchLock)
        {
            if (_disposed || !ReferenceEquals(_active, next)) return;
        }
        next.Start(hwnd);
        lock (_switchLock)
        {
            if (!_disposed && ReferenceEquals(_active, next) && _fpsGen != buildFpsGen)
            {
                next.SetTargetFps(_targetFps);
            }
        }
    }

    private void Hook(ICaptureSource source)
    {
        source.TargetClosed += OnTargetClosed;
        source.FrameReady += OnFrameReady;
    }

    private void Unhook(ICaptureSource source)
    {
        source.TargetClosed -= OnTargetClosed;
        source.FrameReady -= OnFrameReady;
    }

    private void OnTargetClosed() => TargetClosed?.Invoke();
    private void OnFrameReady(long frameSeq) => FrameReady?.Invoke(frameSeq);

    public void Dispose()
    {
        ICaptureSource toDispose;
        lock (_switchLock)
        {
            if (_disposed) return;
            _disposed = true;
            toDispose = _active;
            Unhook(toDispose);
        }
        try { toDispose.Dispose(); } catch { }
    }
}
