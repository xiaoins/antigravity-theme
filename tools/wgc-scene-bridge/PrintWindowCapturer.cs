using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

namespace ObsidianPrism.WgcBridge;

/// <summary>
/// 无系统黄框采集备选后端：通过 PrintWindow(..., PW_RENDERFULLCONTENT) 抓取 DX11/CEF 合成内容，
/// 复用 top-down DIBSection 与 D3D11 UpdateSubresource 零拷贝上传至 GPU 纹理供编码器与 BakeRecorder 使用。
/// </summary>
internal sealed unsafe class PrintWindowCapturer : ICaptureSource
{
    private readonly int _width;
    private readonly int _height;
    private readonly int _frameBytes;
    private readonly object _d3dLock = new();
    private readonly object _frameLock = new();

    private IntPtr _d3dDevice;
    private IntPtr _d3dContext;
    private IntPtr _gpuTexture;
    private IntPtr _memDc;
    private IntPtr _dibBitmap;
    private IntPtr _prevBitmap;
    private IntPtr _dibBits;

    private readonly byte[] _latestFrame;
    private IntPtr _currentHwnd;
    private volatile bool _isPaused;
    private volatile bool _hasRealFrame;
    private volatile bool _disposed;
    private int _targetFps = 60;
    private long _frameCounter;
    private long _lastFrameTick;
    private int _loggedFirstFrame;

    private CancellationTokenSource? _loopCts;
    private Thread? _captureThread;

    public string BackendName => "printwindow-renderfull";
    public bool BorderDisabled => true;
    public IntPtr CurrentHwnd => _currentHwnd;
    public bool IsPaused => _isPaused;
    public long FrameCounter => Interlocked.Read(ref _frameCounter);
    public long LastFrameTick => Interlocked.Read(ref _lastFrameTick);
    public bool HasRealFrame => _hasRealFrame;
    public IntPtr D3D11Device => _d3dDevice;
    public IntPtr D3D11Context => _d3dContext;
    public long DeviceGeneration => 1;
    private int _gdiCleaned;

    public event Action? TargetClosed;
    public event Action<long>? FrameReady;

    public PrintWindowCapturer(int width, int height)
    {
        _width = width;
        _height = height;
        _frameBytes = width * height * 4;
        _latestFrame = new byte[_frameBytes];
    }

    public void SetTargetFps(int fps)
    {
        var next = fps <= 0 ? 0 : Math.Clamp(fps, 1, 120);
        Interlocked.Exchange(ref _targetFps, next);
    }

    public void Start(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || !NativeInterop.IsWindow(hwnd))
        {
            throw new ArgumentException("Invalid target hwnd for PrintWindowCapturer", nameof(hwnd));
        }

        lock (_d3dLock)
        {
            if (_disposed) throw new ObjectDisposedException(nameof(PrintWindowCapturer));
            EnsureResourcesLocked();
            _currentHwnd = hwnd;
            _isPaused = false;
            _hasRealFrame = false;
            Interlocked.Exchange(ref _lastFrameTick, Environment.TickCount64);
            Interlocked.Exchange(ref _loggedFirstFrame, 0);
            StartCaptureThreadLocked();
        }
    }

    public void Rebind(IntPtr newHwnd)
    {
        if (newHwnd == IntPtr.Zero || !NativeInterop.IsWindow(newHwnd))
        {
            throw new ArgumentException("Invalid rebind hwnd for PrintWindowCapturer", nameof(newHwnd));
        }

        lock (_d3dLock)
        {
            if (_disposed) throw new ObjectDisposedException(nameof(PrintWindowCapturer));
            EnsureResourcesLocked();
            _currentHwnd = newHwnd;
            _isPaused = false;
            Interlocked.Exchange(ref _lastFrameTick, Environment.TickCount64);
            ResetFrameState();
            Interlocked.Exchange(ref _loggedFirstFrame, 0);
            StartCaptureThreadLocked();
        }
    }

    public void PauseCapture()
    {
        _isPaused = true;
    }

    public bool ResumeCapture(IntPtr fallbackHwnd = default)
    {
        lock (_d3dLock)
        {
            if (_disposed) return false;
            var target = fallbackHwnd != IntPtr.Zero ? fallbackHwnd : _currentHwnd;
            if (target == IntPtr.Zero || !NativeInterop.IsWindow(target)) return false;
            _currentHwnd = target;
            _isPaused = false;
            Interlocked.Exchange(ref _lastFrameTick, Environment.TickCount64);
            StartCaptureThreadLocked();
            return true;
        }
    }

    public void ResetFrameState()
    {
        lock (_frameLock)
        {
            _hasRealFrame = false;
            Array.Clear(_latestFrame, 0, _latestFrame.Length);
        }
    }

    public bool TryCopyLatestFrame(byte[] destination)
    {
        if (destination is null || destination.Length < _frameBytes) return false;
        lock (_frameLock)
        {
            if (!_hasRealFrame) return false;
            Buffer.BlockCopy(_latestFrame, 0, destination, 0, _frameBytes);
            return true;
        }
    }

    public bool TryCopyLatestGpuTexture(IntPtr dstBgraTexture, out long frameSeq)
    {
        frameSeq = 0;
        if (dstBgraTexture == IntPtr.Zero) return false;
        lock (_d3dLock)
        {
            if (_disposed || _isPaused || !_hasRealFrame || _gpuTexture == IntPtr.Zero || _d3dContext == IntPtr.Zero)
            {
                return false;
            }
            NativeInterop.CopyResource(_d3dContext, dstBgraTexture, _gpuTexture);
            frameSeq = Interlocked.Read(ref _frameCounter);
            return frameSeq > 0;
        }
    }

    private void EnsureResourcesLocked()
    {
        if (_d3dDevice == IntPtr.Zero || _d3dContext == IntPtr.Zero)
        {
            var flags = NativeInterop.D3D11_CREATE_DEVICE_BGRA_SUPPORT | NativeInterop.D3D11_CREATE_DEVICE_VIDEO_SUPPORT;
            var hr = NativeInterop.D3D11CreateDevice(
                IntPtr.Zero,
                NativeInterop.D3D_DRIVER_TYPE_HARDWARE,
                IntPtr.Zero,
                flags,
                IntPtr.Zero,
                0,
                NativeInterop.D3D11_SDK_VERSION,
                out _d3dDevice,
                out _,
                out _d3dContext);
            if (hr < 0)
            {
                hr = NativeInterop.D3D11CreateDevice(
                    IntPtr.Zero,
                    NativeInterop.D3D_DRIVER_TYPE_WARP,
                    IntPtr.Zero,
                    flags,
                    IntPtr.Zero,
                    0,
                    NativeInterop.D3D11_SDK_VERSION,
                    out _d3dDevice,
                    out _,
                    out _d3dContext);
            }
            Marshal.ThrowExceptionForHR(hr);
            NativeInterop.TryEnableMultithreadProtection(_d3dDevice);
        }

        if (_gpuTexture == IntPtr.Zero)
        {
            var desc = new NativeInterop.D3D11_TEXTURE2D_DESC
            {
                Width = (uint)_width,
                Height = (uint)_height,
                MipLevels = 1,
                ArraySize = 1,
                Format = NativeInterop.DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleCount = 1,
                SampleQuality = 0,
                Usage = NativeInterop.D3D11_USAGE_DEFAULT,
                BindFlags = NativeInterop.D3D11_BIND_RENDER_TARGET | NativeInterop.D3D11_BIND_SHADER_RESOURCE,
                CPUAccessFlags = 0,
                MiscFlags = 0
            };
            var hr = NativeInterop.CreateTexture2D(_d3dDevice, ref desc, out _gpuTexture);
            Marshal.ThrowExceptionForHR(hr);
        }

        if (_memDc == IntPtr.Zero || _dibBitmap == IntPtr.Zero || _dibBits == IntPtr.Zero)
        {
            var screenDc = NativeInterop.GetDC(IntPtr.Zero);
            try
            {
                _memDc = NativeInterop.CreateCompatibleDC(screenDc);
                if (_memDc == IntPtr.Zero)
                {
                    throw new InvalidOperationException("CreateCompatibleDC failed for PrintWindowCapturer");
                }
            }
            finally
            {
                if (screenDc != IntPtr.Zero) NativeInterop.ReleaseDC(IntPtr.Zero, screenDc);
            }

            var bmi = new NativeInterop.BITMAPINFO
            {
                Header = new NativeInterop.BITMAPINFOHEADER
                {
                    Size = (uint)Marshal.SizeOf<NativeInterop.BITMAPINFOHEADER>(),
                    Width = _width,
                    Height = -_height, // top-down DIB matching D3D11 BGRA8 row order
                    Planes = 1,
                    BitCount = 32,
                    Compression = NativeInterop.BI_RGB,
                    SizeImage = (uint)_frameBytes
                }
            };
            _dibBitmap = NativeInterop.CreateDIBSection(_memDc, ref bmi, NativeInterop.DIB_RGB_COLORS, out _dibBits, IntPtr.Zero, 0);
            if (_dibBitmap == IntPtr.Zero || _dibBits == IntPtr.Zero)
            {
                throw new InvalidOperationException("CreateDIBSection failed for PrintWindowCapturer");
            }
            _prevBitmap = NativeInterop.SelectObject(_memDc, _dibBitmap);
        }
    }

    private void StartCaptureThreadLocked()
    {
        if (_captureThread is not null && _captureThread.IsAlive) return;
        _loopCts?.Dispose();
        _loopCts = new CancellationTokenSource();
        var token = _loopCts.Token;
        _captureThread = new Thread(() => CaptureLoop(token))
        {
            IsBackground = true,
            Name = "PrintWindowCapturer"
        };
        _captureThread.Start();
    }

    private void CaptureLoop(CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var nextTickMs = 0.0;
        var windowMissingCount = 0;
        try
        {
            while (!ct.IsCancellationRequested && !_disposed)
            {
                var curFps = Volatile.Read(ref _targetFps);
                if (_isPaused || curFps <= 0)
                {
                    Thread.Sleep(25);
                    nextTickMs = sw.Elapsed.TotalMilliseconds;
                    continue;
                }
                var intervalMs = 1000.0 / Math.Clamp(curFps, 1, 120);

                var hwnd = _currentHwnd;
                if (hwnd == IntPtr.Zero || !NativeInterop.IsWindow(hwnd))
                {
                    windowMissingCount++;
                    if (windowMissingCount >= 5)
                    {
                        TargetClosed?.Invoke();
                        return;
                    }
                    Thread.Sleep(40);
                    continue;
                }
                windowMissingCount = 0;

                CaptureOneFrame(hwnd);

                nextTickMs += intervalMs;
                var remainingMs = nextTickMs - sw.Elapsed.TotalMilliseconds;
                if (remainingMs > 1.0)
                {
                    Thread.Sleep((int)Math.Min(remainingMs, 50.0));
                }
                else if (remainingMs < -intervalMs * 3)
                {
                    nextTickMs = sw.Elapsed.TotalMilliseconds;
                }
            }
        }
        finally
        {
            if (_disposed) CleanupGdiResources();
        }
    }

    private void CaptureOneFrame(IntPtr hwnd)
    {
        if (_disposed || _isPaused || _memDc == IntPtr.Zero || _dibBits == IntPtr.Zero) return;
        if (!NativeInterop.PrintWindow(hwnd, _memDc, NativeInterop.PW_RENDERFULLCONTENT)) return;
        if (_disposed || _isPaused) return;

        lock (_d3dLock)
        {
            if (_disposed || _isPaused || _d3dContext == IntPtr.Zero || _gpuTexture == IntPtr.Zero || _dibBits == IntPtr.Zero)
            {
                return;
            }
            NativeInterop.UpdateSubresource(_d3dContext, _gpuTexture, _dibBits, (uint)(_width * 4));
        }

        lock (_frameLock)
        {
            if (_disposed || _dibBits == IntPtr.Zero) return;
            fixed (byte* dst = _latestFrame)
            {
                Buffer.MemoryCopy((void*)_dibBits, dst, _frameBytes, _frameBytes);
            }
            _hasRealFrame = true;
        }

        var seq = Interlocked.Increment(ref _frameCounter);
        Interlocked.Exchange(ref _lastFrameTick, Environment.TickCount64);
        if (Interlocked.Exchange(ref _loggedFirstFrame, 1) == 0)
        {
            Console.Error.WriteLine($"[printwindow-diag] first_frame hwnd=0x{hwnd.ToInt64():X8} size=({_width}x{_height})");
        }
        FrameReady?.Invoke(seq);
    }

    private void CleanupGdiResources()
    {
        if (Interlocked.Exchange(ref _gdiCleaned, 1) != 0) return;
        if (_memDc != IntPtr.Zero && _prevBitmap != IntPtr.Zero)
        {
            NativeInterop.SelectObject(_memDc, _prevBitmap);
            _prevBitmap = IntPtr.Zero;
        }
        if (_dibBitmap != IntPtr.Zero)
        {
            NativeInterop.DeleteObject(_dibBitmap);
            _dibBitmap = IntPtr.Zero;
        }
        if (_memDc != IntPtr.Zero)
        {
            NativeInterop.DeleteDC(_memDc);
            _memDc = IntPtr.Zero;
        }
        _dibBits = IntPtr.Zero;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        try { _loopCts?.Cancel(); } catch { }
        var thread = _captureThread;
        var joined = thread is null;
        if (thread is not null)
        {
            try { joined = thread.Join(500); } catch { joined = false; }
        }
        if (joined)
        {
            CleanupGdiResources();
            _loopCts?.Dispose();
            _loopCts = null;
        }

        lock (_d3dLock)
        {
            NativeInterop.SafeRelease(ref _gpuTexture);
            NativeInterop.SafeRelease(ref _d3dContext);
            NativeInterop.SafeRelease(ref _d3dDevice);
        }
    }
}
