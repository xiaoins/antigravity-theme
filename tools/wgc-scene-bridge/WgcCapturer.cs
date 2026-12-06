using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using Windows.Graphics;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using WinRT;

namespace ObsidianPrism.WgcBridge;

/// <summary>
/// 封装 Windows.Graphics.Capture 与 Direct3D11 Staging 纹理零遮挡帧抓取，
/// 支持热重绑 Rebind、真暂停 PauseCapture / 毫秒恢复 ResumeCapture 以及 unsafe 整块内存拷贝。
/// </summary>
internal sealed unsafe class WgcCapturer : ICaptureSource
{
    private readonly int _width;
    private readonly int _height;
    private readonly object _d3dLock = new();
    private readonly object _frameLock = new();

    private IntPtr _d3dDevice;
    private IntPtr _d3dContext;
    private IntPtr _stagingTexture;
    private IntPtr _latestGpuTexture;
    private IDirect3DDevice? _winrtDevice;
    private GraphicsCaptureItem? _captureItem;
    private Direct3D11CaptureFramePool? _framePool;
    private GraphicsCaptureSession? _session;

    private IntPtr _currentHwnd;
    private volatile bool _isPaused;
    private volatile bool _suppressClosedEvent;
    private long _frameCounter;
    private long _lastFrameTick;
    private int _loggedFirstFrame;

    private readonly byte[] _latestFrame;
    private bool _hasRealFrame;
    private bool _hasGpuFrame;
    private long _cpuCacheFrameSeq;
    private bool _disposed;
    private const int E_NOINTERFACE = unchecked((int)0x80004002);
    private int _desiredTargetFps = 60;
    private volatile int _appliedNativeIntervalFps;
    private volatile bool _sessionLacksMinInterval5;
    private long _lastCaptureTimestamp;
    private bool _borderDisabled;
    private static int _borderlessAccessRequested;
    private static int _borderlessAccessAllowed = 1;

    public event Action? TargetClosed;
    public event Action<long>? FrameReady;

    public string BackendName => BorderDisabled ? "wgc-borderless" : "wgc-fallback";
    public bool BorderDisabled => _borderDisabled && Volatile.Read(ref _borderlessAccessAllowed) == 1;
    public IntPtr CurrentHwnd => _currentHwnd;
    public bool IsPaused => _isPaused;
    public long FrameCounter => Interlocked.Read(ref _frameCounter);
    public long LastFrameTick => Interlocked.Read(ref _lastFrameTick);
    public IntPtr D3D11Device => _d3dDevice;
    public IntPtr D3D11Context => _d3dContext;
    public long DeviceGeneration => 1;

    public bool HasRealFrame
    {
        get { lock (_frameLock) return _hasRealFrame || _hasGpuFrame; }
    }

    public WgcCapturer(int width, int height)
    {
        _width = width;
        _height = height;
        _latestFrame = new byte[width * height * 4];
    }

    public void SetTargetFps(int fps)
    {
        var next = fps <= 0 ? 0 : Math.Clamp(fps, 1, 120);
        var prev = Interlocked.Exchange(ref _desiredTargetFps, next);
        if (prev != next)
        {
            Interlocked.Exchange(ref _lastCaptureTimestamp, 0);
        }
        if (next <= 0 || _disposed) return;
        if (_sessionLacksMinInterval5 || _appliedNativeIntervalFps == next) return;
        if (Monitor.TryEnter(_d3dLock, 50))
        {
            try
            {
                ApplyPendingMinUpdateIntervalLocked();
            }
            finally
            {
                Monitor.Exit(_d3dLock);
            }
        }
    }

    public void Start(IntPtr hwnd)
    {
        lock (_d3dLock)
        {
            if (_disposed) throw new ObjectDisposedException(nameof(WgcCapturer));
            EnsureD3D11InitializedLocked();
            TryRequestBorderlessAccess();
            Interlocked.Exchange(ref _lastCaptureTimestamp, 0);
            BindCaptureTargetLocked(hwnd, maxAttempts: 10, retryDelayMs: 200);
            Interlocked.Exchange(ref _lastFrameTick, Environment.TickCount64);
            _isPaused = false;
        }
    }

    /// <summary>
    /// 热重绑到新 HWND：保留已创建的 D3D11 设备与 Staging 纹理，仅重建 CaptureItem / FramePool / Session。
    /// </summary>
    public void Rebind(IntPtr newHwnd)
    {
        if (newHwnd == IntPtr.Zero) throw new ArgumentException("newHwnd must not be zero", nameof(newHwnd));

        lock (_d3dLock)
        {
            if (_disposed) throw new ObjectDisposedException(nameof(WgcCapturer));
            EnsureD3D11InitializedLocked();
            TeardownCaptureObjectsLocked();
            ClearLatestFrameState();
            Interlocked.Exchange(ref _lastCaptureTimestamp, 0);
            BindCaptureTargetLocked(newHwnd, maxAttempts: 10, retryDelayMs: 120);
            Interlocked.Exchange(ref _lastFrameTick, Environment.TickCount64);
            _isPaused = false;
        }
    }

    public void ResetFrameState()
    {
        Interlocked.Exchange(ref _lastCaptureTimestamp, 0);
        lock (_frameLock)
        {
            _hasRealFrame = false;
            _hasGpuFrame = false;
            _cpuCacheFrameSeq = 0;
        }
    }

    private void ClearLatestFrameState()
    {
        lock (_frameLock)
        {
            _hasRealFrame = false;
            _hasGpuFrame = false;
            _cpuCacheFrameSeq = 0;
            Array.Clear(_latestFrame, 0, _latestFrame.Length);
        }
    }

    /// <summary>
    /// 真暂停抓帧：释放当前 GraphicsCaptureSession 停止 DWM 抓帧以节省 GPU，保留 D3D11/Item/Pool 以便毫秒级恢复。
    /// </summary>
    public void PauseCapture()
    {
        lock (_d3dLock)
        {
            if (_disposed || _isPaused) return;
            _isPaused = true;
            if (_session is not null)
            {
                try { _session.Dispose(); } catch { }
                _session = null;
            }
            _appliedNativeIntervalFps = 0;
            _sessionLacksMinInterval5 = false;
        }
    }

    /// <summary>
    /// 毫秒级重建 GraphicsCaptureSession 恢复抓帧；若旧 CaptureItem 已失效则自动重绑当前 HWND。
    /// </summary>
    public bool ResumeCapture(IntPtr fallbackHwnd = default)
    {
        lock (_d3dLock)
        {
            if (_disposed) return false;
            if (!_isPaused && _session is not null) return true;

            EnsureD3D11InitializedLocked();
            var targetHwnd = fallbackHwnd != IntPtr.Zero ? fallbackHwnd : _currentHwnd;

            if (_captureItem is not null && _framePool is not null
                && targetHwnd == _currentHwnd
                && targetHwnd != IntPtr.Zero
                && NativeInterop.IsWindow(targetHwnd))
            {
                try
                {
                    _session?.Dispose();
                    _session = null;
                    _appliedNativeIntervalFps = 0;
                    _sessionLacksMinInterval5 = false;
                    _session = _framePool.CreateCaptureSession(_captureItem);
                    _borderDisabled = TryDisableCursorAndBorder(_session);
                    ApplyPendingMinUpdateIntervalLocked();
                    _session.StartCapture();
                    Interlocked.Exchange(ref _lastCaptureTimestamp, 0);
                    Interlocked.Exchange(ref _lastFrameTick, Environment.TickCount64);
                    _isPaused = false;
                    return true;
                }
                catch
                {
                    // 旧 Item/Pool 失效时自动回落重建
                }
            }

            if (targetHwnd == IntPtr.Zero || !NativeInterop.IsWindow(targetHwnd))
            {
                return false;
            }

            TeardownCaptureObjectsLocked();
            Interlocked.Exchange(ref _lastCaptureTimestamp, 0);
            BindCaptureTargetLocked(targetHwnd, maxAttempts: 8, retryDelayMs: 100);
            Interlocked.Exchange(ref _lastFrameTick, Environment.TickCount64);
            _isPaused = false;
            return true;
        }
    }

    public bool TryCopyLatestFrame(byte[] destination)
    {
        if (destination is null || destination.Length < _latestFrame.Length) return false;
        var currentSeq = Interlocked.Read(ref _frameCounter);
        lock (_frameLock)
        {
            if (_hasRealFrame && _cpuCacheFrameSeq == currentSeq)
            {
                Buffer.BlockCopy(_latestFrame, 0, destination, 0, _latestFrame.Length);
                return true;
            }
            if (!_hasGpuFrame) return false;
        }

        lock (_d3dLock)
        {
            if (_disposed || _isPaused || !_hasGpuFrame || _d3dContext == IntPtr.Zero || _stagingTexture == IntPtr.Zero || _latestGpuTexture == IntPtr.Zero)
            {
                return false;
            }
            ApplyPendingMinUpdateIntervalLocked();
            NativeInterop.CopyResource(_d3dContext, _stagingTexture, _latestGpuTexture);
            if (NativeInterop.MapResource(_d3dContext, _stagingTexture, NativeInterop.D3D11_MAP_READ, out var mapped) != 0)
            {
                return false;
            }
            try
            {
                var rowBytes = (long)_width * 4;
                var srcStride = (long)mapped.RowPitch;
                var latestSeq = Interlocked.Read(ref _frameCounter);
                lock (_frameLock)
                {
                    fixed (byte* dstBase = _latestFrame)
                    {
                        var srcBase = (byte*)mapped.pData;
                        if (srcStride == rowBytes)
                        {
                            Buffer.MemoryCopy(srcBase, dstBase, _latestFrame.Length, _latestFrame.Length);
                        }
                        else
                        {
                            for (var y = 0; y < _height; y++)
                            {
                                Buffer.MemoryCopy(srcBase + y * srcStride, dstBase + y * rowBytes, rowBytes, rowBytes);
                            }
                        }
                    }
                    _hasRealFrame = true;
                    _cpuCacheFrameSeq = latestSeq;
                    Buffer.BlockCopy(_latestFrame, 0, destination, 0, _latestFrame.Length);
                    return true;
                }
            }
            finally
            {
                NativeInterop.UnmapResource(_d3dContext, _stagingTexture);
            }
        }
    }

    public bool TryCopyLatestGpuTexture(IntPtr dstBgraTexture, out long frameSeq)
    {
        frameSeq = 0;
        if (dstBgraTexture == IntPtr.Zero) return false;
        lock (_d3dLock)
        {
            if (_disposed || _isPaused || !_hasGpuFrame || _latestGpuTexture == IntPtr.Zero || _d3dContext == IntPtr.Zero) return false;
            ApplyPendingMinUpdateIntervalLocked();
            NativeInterop.CopyResource(_d3dContext, dstBgraTexture, _latestGpuTexture);
            frameSeq = Interlocked.Read(ref _frameCounter);
            return frameSeq > 0;
        }
    }

    private void EnsureD3D11InitializedLocked()
    {
        if (_d3dDevice == IntPtr.Zero || _d3dContext == IntPtr.Zero || _winrtDevice is null)
        {
            CreateD3D11Device();
        }
        if (_stagingTexture == IntPtr.Zero)
        {
            CreateStagingTexture();
        }
        if (_latestGpuTexture == IntPtr.Zero)
        {
            CreateLatestGpuTexture();
        }
    }

    private void TeardownCaptureObjectsLocked()
    {
        _suppressClosedEvent = true;
        try
        {
            if (_captureItem is not null)
            {
                try { _captureItem.Closed -= OnCaptureItemClosed; } catch { }
                _captureItem = null;
            }
            if (_framePool is not null)
            {
                try { _framePool.FrameArrived -= OnFrameArrived; } catch { }
            }
            try { _session?.Dispose(); } catch { }
            _session = null;
            _appliedNativeIntervalFps = 0;
            _sessionLacksMinInterval5 = false;
            try { _framePool?.Dispose(); } catch { }
            _framePool = null;
        }
        finally
        {
            _suppressClosedEvent = false;
        }
    }

    private void BindCaptureTargetLocked(IntPtr hwnd, int maxAttempts, int retryDelayMs)
    {
        // 目标窗口全程保留 WS_EX_TOOLWINDOW/NOACTIVATE/TRANSPARENT，直接 CreateForWindow 即可稳定获取合成面；
        // 若极罕见环境仍返回 0x0，外层 CaptureSourceRouter 的 auto 模式会平滑切到 PrintWindowCapturer。
        GraphicsCaptureItem? item = null;
        for (var attempt = 0; attempt < maxAttempts; attempt++)
        {
            try
            {
                item = CreateCaptureItemForWindow(hwnd);
                if (item.Size.Width > 0 && item.Size.Height > 0) break;
                item = null;
            }
            catch
            {
                item = null;
            }
            if (attempt < maxAttempts - 1) Thread.Sleep(retryDelayMs);
        }

        if (item is null)
        {
            throw new InvalidOperationException(
                "WGC CreateForWindow returned empty item (0x0); target window may be cloaked, minimized, or on a non-composited desktop.");
        }

        _currentHwnd = hwnd;
        _captureItem = item;
        _captureItem.Closed += OnCaptureItemClosed;
        Interlocked.Exchange(ref _loggedFirstFrame, 0);
        NativeInterop.GetClientRect(hwnd, out var rc);
        var st = NativeInterop.GetWindowLongPtr(hwnd, NativeInterop.GWL_STYLE).ToInt64();
        var ex = NativeInterop.GetWindowLongPtr(hwnd, NativeInterop.GWL_EXSTYLE).ToInt64();
        Console.Error.WriteLine($"[wgc-diag] bound hwnd=0x{hwnd.ToInt64():X8} vis={NativeInterop.IsWindowVisible(hwnd)} iconic={NativeInterop.IsIconic(hwnd)} client=({rc.Right - rc.Left}x{rc.Bottom - rc.Top}) item=({item.Size.Width}x{item.Size.Height}) style=0x{st:X} ex=0x{ex:X}");

        _framePool = Direct3D11CaptureFramePool.CreateFreeThreaded(
            _winrtDevice!,
            DirectXPixelFormat.B8G8R8A8UIntNormalized,
            2,
            new SizeInt32(_width, _height));
        _framePool.FrameArrived += OnFrameArrived;

        _appliedNativeIntervalFps = 0;
        _sessionLacksMinInterval5 = false;
        _session = _framePool.CreateCaptureSession(_captureItem);
        _borderDisabled = TryDisableCursorAndBorder(_session);
        ApplyPendingMinUpdateIntervalLocked();
        _session.StartCapture();
    }

    private void CreateD3D11Device()
    {
        var hr = NativeInterop.D3D11CreateDevice(
            IntPtr.Zero,
            NativeInterop.D3D_DRIVER_TYPE_HARDWARE,
            IntPtr.Zero,
            NativeInterop.D3D11_CREATE_DEVICE_BGRA_SUPPORT | NativeInterop.D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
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
                NativeInterop.D3D11_CREATE_DEVICE_BGRA_SUPPORT | NativeInterop.D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                IntPtr.Zero,
                0,
                NativeInterop.D3D11_SDK_VERSION,
                out _d3dDevice,
                out _,
                out _d3dContext);
        }
        Marshal.ThrowExceptionForHR(hr);
        NativeInterop.TryEnableMultithreadProtection(_d3dDevice);

        var dxgiIid = NativeInterop.IID_IDXGIDevice;
        hr = Marshal.QueryInterface(_d3dDevice, ref dxgiIid, out var dxgiPtr);
        Marshal.ThrowExceptionForHR(hr);
        try
        {
            hr = NativeInterop.CreateDirect3D11DeviceFromDXGIDevice(dxgiPtr, out var winrtPtr);
            Marshal.ThrowExceptionForHR(hr);
            try
            {
                _winrtDevice = MarshalInterface<IDirect3DDevice>.FromAbi(winrtPtr);
            }
            finally
            {
                NativeInterop.SafeRelease(ref winrtPtr);
            }
        }
        finally
        {
            NativeInterop.SafeRelease(ref dxgiPtr);
        }
    }

    private void CreateStagingTexture()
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
            Usage = NativeInterop.D3D11_USAGE_STAGING,
            BindFlags = 0,
            CPUAccessFlags = NativeInterop.D3D11_CPU_ACCESS_READ,
            MiscFlags = 0
        };
        var hr = NativeInterop.CreateTexture2D(_d3dDevice, ref desc, out _stagingTexture);
        Marshal.ThrowExceptionForHR(hr);
    }

    private void CreateLatestGpuTexture()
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
        var hr = NativeInterop.CreateTexture2D(_d3dDevice, ref desc, out _latestGpuTexture);
        Marshal.ThrowExceptionForHR(hr);
    }

    private static GraphicsCaptureItem CreateCaptureItemForWindow(IntPtr hwnd)
    {
        const string className = "Windows.Graphics.Capture.GraphicsCaptureItem";
        var hr = NativeInterop.WindowsCreateString(className, (uint)className.Length, out var hstring);
        Marshal.ThrowExceptionForHR(hr);
        IntPtr interopPtr = IntPtr.Zero;
        IntPtr itemPtr = IntPtr.Zero;
        try
        {
            var interopIid = NativeInterop.IID_IGraphicsCaptureItemInterop;
            hr = NativeInterop.RoGetActivationFactory(hstring, ref interopIid, out interopPtr);
            Marshal.ThrowExceptionForHR(hr);

            var itemIid = NativeInterop.IID_IGraphicsCaptureItem;
            hr = NativeInterop.CaptureItemInteropCreateForWindow(interopPtr, hwnd, ref itemIid, out itemPtr);
            Marshal.ThrowExceptionForHR(hr);

            return MarshalInterface<GraphicsCaptureItem>.FromAbi(itemPtr);
        }
        finally
        {
            NativeInterop.SafeRelease(ref itemPtr);
            NativeInterop.SafeRelease(ref interopPtr);
            if (hstring != IntPtr.Zero) NativeInterop.WindowsDeleteString(hstring);
        }
    }

    private static void TryRequestBorderlessAccess()
    {
        if (Interlocked.Exchange(ref _borderlessAccessRequested, 1) != 0) return;
        var allowed = NativeInterop.TryRequestBorderlessAccess(out var accessStatus, out var hresult);
        Volatile.Write(ref _borderlessAccessAllowed, allowed ? 1 : 0);
        Console.Error.WriteLine($"[wgc-diag] borderless_access allowed={allowed} status={accessStatus} hr=0x{hresult:X8}");
    }

    private static bool TryDisableCursorAndBorder(GraphicsCaptureSession session)
    {
        var borderDisabled = false;
        try
        {
            session.IsCursorCaptureEnabled = false;
        }
        catch
        {
            // Win10 早期版本不支持时静默跳过
        }

        try
        {
            var sessionObj = (IWinRTObject)session;
            var abiPtr = sessionObj.NativeObject.ThisPtr;
            var iid3 = NativeInterop.IID_IGraphicsCaptureSession3;
            var qiHr = Marshal.QueryInterface(abiPtr, ref iid3, out var session3Ptr);
            if (qiHr == 0 && session3Ptr != IntPtr.Zero)
            {
                try
                {
                    var putHr = NativeInterop.CaptureSession3PutIsBorderRequired(session3Ptr, false);
                    var getHr = NativeInterop.CaptureSession3GetIsBorderRequired(session3Ptr, out var stillRequired);
                    borderDisabled = putHr >= 0 && (getHr < 0 || !stillRequired);
                    Console.Error.WriteLine($"[wgc-diag] is_border_required putHr=0x{putHr:X8} getHr=0x{getHr:X8} stillRequired={stillRequired} borderDisabled={borderDisabled}");
                }
                finally
                {
                    NativeInterop.SafeRelease(ref session3Ptr);
                }
            }
            else
            {
                Console.Error.WriteLine($"[wgc-diag] session3_qi_failed hr=0x{qiHr:X8}");
            }
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[wgc-diag] is_border_required_exception {ex.GetType().Name}: {ex.Message}");
        }
        return borderDisabled;
    }

    private void ApplyPendingMinUpdateIntervalLocked()
    {
        if (_disposed || _session is null || _sessionLacksMinInterval5) return;
        var desired = Volatile.Read(ref _desiredTargetFps);
        if (desired <= 0 || _appliedNativeIntervalFps == desired) return;
        TrySetMinUpdateIntervalLocked(_session, desired);
    }

    private void TrySetMinUpdateIntervalLocked(GraphicsCaptureSession session, int fps)
    {
        if (fps <= 0) return;
        try
        {
            var sessionObj = (IWinRTObject)session;
            var abiPtr = sessionObj.NativeObject.ThisPtr;
            var iid5 = NativeInterop.IID_IGraphicsCaptureSession5;
            var qiHr = Marshal.QueryInterface(abiPtr, ref iid5, out var session5Ptr);
            if (qiHr == 0 && session5Ptr != IntPtr.Zero)
            {
                try
                {
                    var interval100ns = fps >= 60 ? 0L : Math.Max(0L, (long)Math.Round(10_000_000.0 / fps) - 40_000L);
                    var putHr = NativeInterop.CaptureSession5PutMinUpdateInterval(session5Ptr, interval100ns);
                    if (putHr == 0)
                    {
                        _appliedNativeIntervalFps = fps;
                    }
                    else if (putHr == E_NOINTERFACE)
                    {
                        _sessionLacksMinInterval5 = true;
                    }
                }
                finally
                {
                    NativeInterop.SafeRelease(ref session5Ptr);
                }
            }
            else if (qiHr == E_NOINTERFACE)
            {
                _sessionLacksMinInterval5 = true;
            }
        }
        catch (COMException ex) when (ex.HResult == E_NOINTERFACE)
        {
            _sessionLacksMinInterval5 = true;
        }
        catch (InvalidCastException)
        {
            _sessionLacksMinInterval5 = true;
        }
        catch
        {
            // 瞬态失败保留下次 _d3dLock 时重试
        }
    }

    private void OnFrameArrived(Direct3D11CaptureFramePool sender, object args)
    {
        var preFps = Volatile.Read(ref _desiredTargetFps);
        if (_disposed || _isPaused || preFps <= 0)
        {
            try { sender.TryGetNextFrame()?.Dispose(); } catch { }
            return;
        }

        Direct3D11CaptureFrame? frame;
        try
        {
            frame = sender.TryGetNextFrame();
        }
        catch
        {
            // 热重绑或销毁期间旧 FramePool 的迟到回调可触发已释放异常，安全丢弃
            return;
        }
        if (frame is null) return;
        using var frameGuard = frame;

        long frameSeq = 0;
        lock (_d3dLock)
        {
            var curFps = Volatile.Read(ref _desiredTargetFps);
            if (_disposed || _isPaused || curFps <= 0 || !ReferenceEquals(sender, _framePool) || _d3dContext == IntPtr.Zero || _latestGpuTexture == IntPtr.Zero) return;
            ApplyPendingMinUpdateIntervalLocked();

            var nowTs = Stopwatch.GetTimestamp();
            var prevTs = Interlocked.Read(ref _lastCaptureTimestamp);
            var intervalMs = 1000.0 / curFps;
            var minIntervalMs = Math.Max(1.0, intervalMs - 4.0);
            if (prevTs != 0 && (nowTs - prevTs) * 1000.0 / Stopwatch.Frequency < minIntervalMs)
            {
                return;
            }

            var surfaceObj = (IWinRTObject)frame.Surface;
            var accessIid = NativeInterop.IID_IDirect3DDxgiInterfaceAccess;
            if (Marshal.QueryInterface(surfaceObj.NativeObject.ThisPtr, ref accessIid, out var accessPtr) != 0)
            {
                return;
            }

            IntPtr srcTex = IntPtr.Zero;
            try
            {
                var texIid = NativeInterop.IID_ID3D11Texture2D;
                if (NativeInterop.DxgiAccessGetInterface(accessPtr, ref texIid, out srcTex) != 0 || srcTex == IntPtr.Zero)
                {
                    return;
                }

                NativeInterop.GetTexture2DDesc(srcTex, out var srcDesc);
                var copyW = (uint)Math.Min((int)srcDesc.Width, _width);
                var copyH = (uint)Math.Min((int)srcDesc.Height, _height);
                if (copyW == 0 || copyH == 0)
                {
                    if (Interlocked.Exchange(ref _loggedFirstFrame, 1) == 0) Console.Error.WriteLine($"[wgc-diag] zero_copy_rect src=({srcDesc.Width}x{srcDesc.Height})");
                    return;
                }

                var box = new NativeInterop.D3D11_BOX
                {
                    Left = 0,
                    Top = 0,
                    Front = 0,
                    Right = copyW,
                    Bottom = copyH,
                    Back = 1
                };
                NativeInterop.CopySubresourceRegion(_d3dContext, _latestGpuTexture, 0, 0, srcTex, &box);

                var elapsedMs = prevTs != 0 ? (nowTs - prevTs) * 1000.0 / Stopwatch.Frequency : double.MaxValue;
                var nextTs = (prevTs != 0 && elapsedMs < intervalMs * 1.5)
                    ? Math.Min(nowTs, prevTs + (long)Math.Round(intervalMs * Stopwatch.Frequency / 1000.0))
                    : nowTs;
                Interlocked.Exchange(ref _lastCaptureTimestamp, nextTs);

                lock (_frameLock)
                {
                    _hasGpuFrame = true;
                }
                frameSeq = Interlocked.Increment(ref _frameCounter);
                if (Interlocked.Exchange(ref _loggedFirstFrame, 1) == 0)
                {
                    Console.Error.WriteLine($"[wgc-diag] first_frame_gpu src=({srcDesc.Width}x{srcDesc.Height}) copy=({copyW}x{copyH})");
                }
            }
            finally
            {
                NativeInterop.SafeRelease(ref srcTex);
                NativeInterop.SafeRelease(ref accessPtr);
            }
        }

        if (frameSeq > 0)
        {
            Interlocked.Exchange(ref _lastFrameTick, Environment.TickCount64);
            FrameReady?.Invoke(frameSeq);
        }
    }

    private void OnCaptureItemClosed(GraphicsCaptureItem sender, object args)
    {
        if (_suppressClosedEvent || _disposed) return;
        if (!ReferenceEquals(sender, _captureItem)) return;
        TargetClosed?.Invoke();
    }

    public void Dispose()
    {
        lock (_d3dLock)
        {
            if (_disposed) return;
            _disposed = true;
            TeardownCaptureObjectsLocked();
            _winrtDevice?.Dispose();
            _winrtDevice = null;

            NativeInterop.SafeRelease(ref _stagingTexture);
            NativeInterop.SafeRelease(ref _latestGpuTexture);
            NativeInterop.SafeRelease(ref _d3dContext);
            NativeInterop.SafeRelease(ref _d3dDevice);
        }
    }
}
