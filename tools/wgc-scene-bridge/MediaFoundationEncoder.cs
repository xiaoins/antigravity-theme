using System;
using System.Buffers.Binary;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

namespace ObsidianPrism.WgcBridge;

/// <summary>
/// 路线 B 原生 Media Foundation 硬件 H.264 编码器（NVIDIA/Intel/AMD 全平台硬件 MFT + GPU 显存零回读 + 低延迟单帧直吐），
/// 若本机无可用硬件 MFT 或首帧失败则无缝回退至路线 A H264StreamEncoder（ffmpeg-ull）。
/// </summary>
internal sealed unsafe class MediaFoundationEncoder : IVideoStreamEncoder
{
    private readonly ICaptureSource _captureSource;
    private readonly string _ffmpegPath;
    private readonly string _preferredEncoder;
    private readonly int _width;
    private readonly int _height;
    private int _targetFps;
    private uint _currentGopFrames;
    private bool _dynamicGopUnsupported, _forceKeyFrameUnsupported, _forceKeyFramePending;
    private long _lastKeyframeEmitTickMs, _lastForceKeyFrameTickMs;
    private long _nextSampleTime100ns;
    private readonly Stopwatch _clock = Stopwatch.StartNew();
    private readonly object _sync = new();
    private readonly object _cacheLock = new();
    private readonly AutoResetEvent _wakeSignal = new(false);
    private readonly H264StreamEncoder _fallback;

    private IntPtr _transform;
    private IntPtr _transformAttributes;
    private IntPtr _eventGenerator;
    private IntPtr _dxgiManager;
    private D3D11VideoConverter? _converter;
    private uint _dxgiResetToken;
    private bool _mfStarted;
    private bool _isAsyncMft;
    private bool _providesSamples;
    private uint _outputBufferSize;
    private bool _initialized;
    private bool _useFallback;
    private bool _disposed;
    private int _needInputCount;
    private IntPtr _pendingSample;
    private long _pendingFrameSeq;
    private long _accessUnitsEmitted;
    private long _encodeSeq;
    private long _lastSubmittedSourceSeq = -1;
    private long _firstSubmitTickMs;
    private long _activeFeedWindowStartMs;
    private long _activeFeedAuBaseline;
    private long _lastFeedTickMs;
    private IntPtr _boundD3dDevice;
    private long _boundDeviceGeneration;
    private int _syncOutErrors;
    private int _mfCleaned;
    private CancellationToken _parentCt;
    private CancellationTokenSource? _loopCts;
    private Thread? _eventThread;

    private byte[]? _lastSps;
    private byte[]? _lastPps;
    private byte[]? _latestKeyframePacket;

    public string ActiveEncoder { get; private set; } = "h264_mf_hw";
    public string EncoderBackend => _useFallback ? _fallback.EncoderBackend : "mf-hw-mft";
    public event Action<byte[], bool>? AccessUnitReady;
    public event Action<string>? EncoderFailed;

    public MediaFoundationEncoder(ICaptureSource captureSource, string ffmpegPath, string preferredEncoder, int width, int height, int fps)
    {
        _captureSource = captureSource;
        _ffmpegPath = ffmpegPath;
        _preferredEncoder = preferredEncoder;
        _width = width;
        _height = height;
        _targetFps = Math.Clamp(fps, 1, 120);
        _fallback = new H264StreamEncoder(ffmpegPath, preferredEncoder, width, height, _targetFps);
        _fallback.AccessUnitReady += (packet, isKey) => AccessUnitReady?.Invoke(packet, isKey);
        _fallback.EncoderFailed += err => EncoderFailed?.Invoke(err);
    }

    public void Start(CancellationToken parentCt)
    {
        lock (_sync)
        {
            if (_disposed || _initialized) return;
            _initialized = true;
            _parentCt = parentCt;
            if (!TryInitializeHardwareMft()) { CleanupMfResources(); ActivateFallbackLocked("init_failed", parentCt); return; }
            _boundD3dDevice = _captureSource.D3D11Device;
            _boundDeviceGeneration = _captureSource.DeviceGeneration;
            if (_isAsyncMft)
            {
                _loopCts = CancellationTokenSource.CreateLinkedTokenSource(parentCt);
                _eventThread = new Thread(() => RunAsyncEventLoop(_loopCts.Token)) { IsBackground = true, Name = "MfHwEncoderLoop", Priority = ThreadPriority.AboveNormal };
                _eventThread.Start();
            }
        }
    }

    private static int ComputeGopFrames(int fps) => Math.Clamp(fps, 12, 30);

    public void UpdateTargetFps(int fps)
    {
        if (fps <= 0) return;
        var nextFps = Math.Clamp(fps, 1, 120);
        _fallback.UpdateTargetFps(nextFps);
        lock (_sync)
        {
            if (_disposed) return;
            Volatile.Write(ref _targetFps, nextFps);
            if (_useFallback || _transform == IntPtr.Zero) return;
            var nextGop = (uint)ComputeGopFrames(nextFps);
            if (nextGop == _currentGopFrames && !_dynamicGopUnsupported) return;
            if (!_dynamicGopUnsupported && TrySetCodecApiUInt32(_transform, MediaFoundationInterop.CODECAPI_AVEncMPVGOPSize, nextGop))
            {
                _currentGopFrames = nextGop;
                _forceKeyFramePending = false;
                return;
            }
            _dynamicGopUnsupported = true;
            if (_currentGopFrames == 0 || nextGop < _currentGopFrames) _forceKeyFramePending = true;
        }
    }

    private static bool TrySetCodecApiUInt32(IntPtr transform, Guid key, uint value)
    {
        var iid = MediaFoundationInterop.IID_ICodecAPI;
        if (Marshal.QueryInterface(transform, ref iid, out var codecApi) != 0 || codecApi == IntPtr.Zero) return false;
        try { return MediaFoundationInterop.SetCodecApiUInt32(codecApi, key, value) >= 0; }
        finally { MediaFoundationInterop.Release(ref codecApi); }
    }

    private void MaybeForceKeyFrameLocked(int curFps)
    {
        if (_forceKeyFrameUnsupported || _transform == IntPtr.Zero) return;
        var desiredGop = (uint)ComputeGopFrames(curFps);
        var now = Environment.TickCount64;
        var lastKey = Volatile.Read(ref _lastKeyframeEmitTickMs);
        var longGopRisk = _dynamicGopUnsupported && (_currentGopFrames == 0 || _currentGopFrames > desiredGop) && lastKey > 0 && now - lastKey >= 1000;
        if (!_forceKeyFramePending && (!longGopRisk || now - _lastForceKeyFrameTickMs < 950)) return;
        _forceKeyFramePending = false;
        _lastForceKeyFrameTickMs = now;
        if (!TrySetCodecApiUInt32(_transform, MediaFoundationInterop.CODECAPI_AVEncVideoForceKeyFrame, 1))
        {
            _forceKeyFrameUnsupported = true;
        }
    }

    public byte[]? GetLatestKeyframePacket()
    {
        lock (_cacheLock)
        {
            return _latestKeyframePacket ?? _fallback.GetLatestKeyframePacket();
        }
    }

    public bool TryWriteFrame(byte[] bgraFrame)
    {
        lock (_sync)
        {
            if (_disposed) return false;
            if (_useFallback) return _fallback.TryWriteFrame(bgraFrame);
            if (CheckRuntimeStallLocked()) return _fallback.TryWriteFrame(bgraFrame);
            if (_converter is null || _captureSource.D3D11Context == IntPtr.Zero || bgraFrame.Length < _width * _height * 4)
            {
                return false;
            }
            fixed (byte* pData = bgraFrame)
            {
                NativeInterop.UpdateSubresource(_captureSource.D3D11Context, _converter.BgraInputTexture, (IntPtr)pData, (uint)(_width * 4));
            }
            var seq = Interlocked.Increment(ref _encodeSeq);
            return SubmitConverterBgraLocked(seq);
        }
    }

    public bool TryEncodeFromSource(ICaptureSource source, long frameSeq)
    {
        lock (_sync)
        {
            if (_disposed || _useFallback || _converter is null) return false;
            if (source.D3D11Device != _boundD3dDevice || source.DeviceGeneration != _boundDeviceGeneration)
            {
                if (!RebindDeviceLocked(source)) return false;
            }
            if (!source.TryCopyLatestGpuTexture(_converter.BgraInputTexture, out var seq)) return false;
            if (seq > 0 && seq == _lastSubmittedSourceSeq) return false;
            if (CheckRuntimeStallLocked()) return false;
            var ok = SubmitConverterBgraLocked(seq > 0 ? seq : Interlocked.Increment(ref _encodeSeq));
            if (ok && seq > 0) _lastSubmittedSourceSeq = seq;
            return ok;
        }
    }

    private bool CheckRuntimeStallLocked()
    {
        var now = Environment.TickCount64;
        var curAu = Interlocked.Read(ref _accessUnitsEmitted);
        var prevFeed = Volatile.Read(ref _lastFeedTickMs);
        if (prevFeed == 0 || now - prevFeed > 500 || curAu != Volatile.Read(ref _activeFeedAuBaseline))
        {
            Volatile.Write(ref _activeFeedWindowStartMs, now);
            Volatile.Write(ref _activeFeedAuBaseline, curAu);
        }
        Volatile.Write(ref _lastFeedTickMs, now);
        var winStart = Volatile.Read(ref _activeFeedWindowStartMs);
        if (winStart > 0 && now - winStart >= 3000)
        {
            ActivateFallbackLocked($"runtime_au_stall_{now - winStart}ms_au{curAu}", _parentCt);
            return true;
        }
        return false;
    }

    private bool RebindDeviceLocked(ICaptureSource source)
    {
        var newDev = source.D3D11Device;
        var newCtx = source.D3D11Context;
        if (newDev == IntPtr.Zero || newCtx == IntPtr.Zero || _dxgiManager == IntPtr.Zero || _transform == IntPtr.Zero)
        {
            ActivateFallbackLocked("device_lost", _parentCt);
            return false;
        }
        var oldPend = Interlocked.Exchange(ref _pendingSample, IntPtr.Zero);
        if (oldPend != IntPtr.Zero) MediaFoundationInterop.Release(ref oldPend);
        _converter?.Dispose();
        _converter = null;
        if (MediaFoundationInterop.ResetDevice(_dxgiManager, newDev, _dxgiResetToken) < 0
            || MediaFoundationInterop.ProcessMessage(_transform, MediaFoundationInterop.MFT_MESSAGE_SET_D3D_MANAGER, _dxgiManager) < 0)
        {
            ActivateFallbackLocked("device_reset_failed", _parentCt);
            return false;
        }
        _converter = new D3D11VideoConverter(newDev, newCtx, _dxgiManager, _width, _height, Math.Max(1, Volatile.Read(ref _targetFps)));
        if (!_converter.TryInitialize())
        {
            ActivateFallbackLocked("device_converter_reinit_failed", _parentCt);
            return false;
        }
        _boundD3dDevice = newDev;
        _boundDeviceGeneration = source.DeviceGeneration;
        _lastSubmittedSourceSeq = -1;
        return true;
    }

    private bool SubmitConverterBgraLocked(long frameSeq)
    {
        if (_converter is null) return false;
        if (_firstSubmitTickMs == 0) _firstSubmitTickMs = Environment.TickCount64;
        else if (Interlocked.Read(ref _accessUnitsEmitted) == 0 && Environment.TickCount64 - _firstSubmitTickMs > 2500)
        {
            ActivateFallbackLocked("first_keyframe_deadline", _parentCt);
            return false;
        }
        var curFps = Math.Max(1, Volatile.Read(ref _targetFps));
        MaybeForceKeyFrameLocked(curFps);
        var dur100ns = 10_000_000L / curFps;
        var ts100ns = _nextSampleTime100ns;
        _nextSampleTime100ns += dur100ns;
        if (!_converter.TryConvertToNv12Sample(ts100ns, dur100ns, out var nv12Sample) || nv12Sample == IntPtr.Zero)
        {
            return false;
        }

        if (_isAsyncMft)
        {
            var prev = Interlocked.Exchange(ref _pendingSample, nv12Sample);
            if (prev != IntPtr.Zero) MediaFoundationInterop.Release(ref prev);
            Volatile.Write(ref _pendingFrameSeq, frameSeq);
            _wakeSignal.Set();
            return true;
        }

        try
        {
            var hr = MediaFoundationInterop.ProcessInput(_transform, nv12Sample);
            if (hr < 0 && hr != MediaFoundationInterop.MF_E_NOTACCEPTING)
            {
                ActivateFallbackLocked($"sync_process_input_0x{hr:X8}", _parentCt);
                return false;
            }
            return DrainSyncOutputLocked();
        }
        finally
        {
            MediaFoundationInterop.Release(ref nv12Sample);
        }
    }

    private bool TryInitializeHardwareMft()
    {
        if (_captureSource.D3D11Device == IntPtr.Zero || _captureSource.D3D11Context == IntPtr.Zero)
        {
            Console.Error.WriteLine("[wgc-diag] mf_hw_mft skipped: no_d3d11_device");
            return false;
        }

        if (MediaFoundationInterop.MFStartup(MediaFoundationInterop.MF_VERSION) < 0) return false;
        _mfStarted = true;

        IntPtr* pActivates = null;
        uint count = 0;
        try
        {
            var outInfo = new MediaFoundationInterop.MFT_REGISTER_TYPE_INFO
            {
                guidMajorType = MediaFoundationInterop.MFMediaType_Video,
                guidSubtype = MediaFoundationInterop.MFVideoFormat_H264
            };
            var flags = MediaFoundationInterop.MFT_ENUM_FLAG_HARDWARE | MediaFoundationInterop.MFT_ENUM_FLAG_SORTANDFILTER;
            var hr = MediaFoundationInterop.MFTEnumEx(MediaFoundationInterop.MFT_CATEGORY_VIDEO_ENCODER, flags, null, &outInfo, out pActivates, out count);
            if (hr < 0 || pActivates == null || count == 0)
            {
                Console.Error.WriteLine($"[wgc-diag] mf_hw_mft none_found hr=0x{hr:X8}");
                return false;
            }

            var selectedIdx = SelectPreferredActivateIndex(pActivates, count, out var friendlyName);
            hr = MediaFoundationInterop.ActivateObject(pActivates[selectedIdx], MediaFoundationInterop.IID_IMFTransform, out _transform);
            if (hr < 0 || _transform == IntPtr.Zero) return false;

            if (MediaFoundationInterop.GetTransformAttributes(_transform, out _transformAttributes) >= 0 && _transformAttributes != IntPtr.Zero)
            {
                if (MediaFoundationInterop.GetUInt32(_transformAttributes, MediaFoundationInterop.MF_TRANSFORM_ASYNC, out var asyncFlag) >= 0 && asyncFlag != 0)
                {
                    _isAsyncMft = true;
                    MediaFoundationInterop.SetUInt32(_transformAttributes, MediaFoundationInterop.MF_TRANSFORM_ASYNC_UNLOCK, 1);
                }
            }

            if (MediaFoundationInterop.MFCreateDXGIDeviceManager(out _dxgiResetToken, out _dxgiManager) < 0) return false;
            if (MediaFoundationInterop.ResetDevice(_dxgiManager, _captureSource.D3D11Device, _dxgiResetToken) < 0) return false;
            if (MediaFoundationInterop.ProcessMessage(_transform, MediaFoundationInterop.MFT_MESSAGE_SET_D3D_MANAGER, _dxgiManager) < 0) return false;

            ConfigureCodecApi(_transform);
            if (!ConfigureMediaTypes(_transform)) return false;

            if (MediaFoundationInterop.GetOutputStreamInfo(_transform, 0, out var osi) >= 0)
            {
                _providesSamples = (osi.dwFlags & MediaFoundationInterop.MFT_OUTPUT_STREAM_PROVIDES_SAMPLES) != 0;
                _outputBufferSize = Math.Max(1_048_576u, osi.cbSize);
            }

            if (_isAsyncMft)
            {
                var egIid = MediaFoundationInterop.IID_IMFMediaEventGenerator;
                if (Marshal.QueryInterface(_transform, ref egIid, out _eventGenerator) != 0 || _eventGenerator == IntPtr.Zero)
                {
                    return false;
                }
            }

            _converter = new D3D11VideoConverter(_captureSource.D3D11Device, _captureSource.D3D11Context, _dxgiManager, _width, _height, Math.Max(1, Volatile.Read(ref _targetFps)));
            if (!_converter.TryInitialize())
            {
                Console.Error.WriteLine("[wgc-diag] mf_hw_mft converter_init_failed");
                return false;
            }

            if (MediaFoundationInterop.ProcessMessage(_transform, MediaFoundationInterop.MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, IntPtr.Zero) < 0
                || MediaFoundationInterop.ProcessMessage(_transform, MediaFoundationInterop.MFT_MESSAGE_NOTIFY_START_OF_STREAM, IntPtr.Zero) < 0)
            {
                return false;
            }

            ActiveEncoder = friendlyName;
            Console.Error.WriteLine($"[wgc-diag] mf_hw_mft active=\"{friendlyName}\" async={_isAsyncMft} providesSamples={_providesSamples}");
            return true;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[wgc-diag] mf_hw_mft init_err={ex.Message}");
            return false;
        }
        finally
        {
            if (pActivates != null)
            {
                for (var i = 0u; i < count; i++)
                {
                    var act = pActivates[i];
                    if (act != IntPtr.Zero) Marshal.Release(act);
                }
                Marshal.FreeCoTaskMem((IntPtr)pActivates);
            }
        }
    }

    private int SelectPreferredActivateIndex(IntPtr* pActivates, uint count, out string friendlyName)
    {
        var chosen = 0;
        friendlyName = MediaFoundationInterop.GetAllocatedString(pActivates[0], MediaFoundationInterop.MFT_FRIENDLY_NAME_Attribute);
        if (_preferredEncoder == "h264_nvenc")
        {
            for (var i = 0u; i < count; i++)
            {
                var name = MediaFoundationInterop.GetAllocatedString(pActivates[i], MediaFoundationInterop.MFT_FRIENDLY_NAME_Attribute);
                if (name.Contains("NVIDIA", StringComparison.OrdinalIgnoreCase))
                {
                    chosen = (int)i;
                    friendlyName = name;
                    break;
                }
            }
        }
        if (string.IsNullOrWhiteSpace(friendlyName)) friendlyName = "hw_h264_mft";
        return chosen;
    }

    private void ConfigureCodecApi(IntPtr transform)
    {
        var iid = MediaFoundationInterop.IID_ICodecAPI;
        if (Marshal.QueryInterface(transform, ref iid, out var codecApi) != 0 || codecApi == IntPtr.Zero) return;
        try
        {
            MediaFoundationInterop.SetCodecApiBool(codecApi, MediaFoundationInterop.CODECAPI_AVLowLatencyMode, true);
            MediaFoundationInterop.SetCodecApiUInt32(codecApi, MediaFoundationInterop.CODECAPI_AVEncCommonRateControlMode, 0); // CBR
            MediaFoundationInterop.SetCodecApiUInt32(codecApi, MediaFoundationInterop.CODECAPI_AVEncCommonMeanBitRate, 10_000_000);
            MediaFoundationInterop.SetCodecApiUInt32(codecApi, MediaFoundationInterop.CODECAPI_AVEncMPVDefaultBPictureCount, 0);
            var initialGop = (uint)ComputeGopFrames(Volatile.Read(ref _targetFps));
            if (MediaFoundationInterop.SetCodecApiUInt32(codecApi, MediaFoundationInterop.CODECAPI_AVEncMPVGOPSize, initialGop) >= 0)
            {
                _currentGopFrames = initialGop;
            }
        }
        finally
        {
            MediaFoundationInterop.Release(ref codecApi);
        }
    }

    private bool ConfigureMediaTypes(IntPtr transform)
    {
        IntPtr outType = IntPtr.Zero;
        IntPtr inType = IntPtr.Zero;
        try
        {
            if (MediaFoundationInterop.MFCreateMediaType(out outType) < 0) return false;
            SetVideoType(outType, MediaFoundationInterop.MFVideoFormat_H264);
            MediaFoundationInterop.SetUInt32(outType, MediaFoundationInterop.MF_MT_AVG_BITRATE, 10_000_000);
            MediaFoundationInterop.SetUInt32(outType, MediaFoundationInterop.MF_MT_MPEG2_PROFILE, 66); // Baseline
            if (MediaFoundationInterop.SetOutputType(transform, 0, outType) < 0) return false;

            if (MediaFoundationInterop.MFCreateMediaType(out inType) < 0) return false;
            SetVideoType(inType, MediaFoundationInterop.MFVideoFormat_NV12);
            return MediaFoundationInterop.SetInputType(transform, 0, inType) >= 0;
        }
        finally
        {
            MediaFoundationInterop.Release(ref outType);
            MediaFoundationInterop.Release(ref inType);
        }
    }

    private void SetVideoType(IntPtr mediaType, Guid subtype)
    {
        MediaFoundationInterop.SetGuid(mediaType, MediaFoundationInterop.MF_MT_MAJOR_TYPE, MediaFoundationInterop.MFMediaType_Video);
        MediaFoundationInterop.SetGuid(mediaType, MediaFoundationInterop.MF_MT_SUBTYPE, subtype);
        MediaFoundationInterop.SetUInt64(mediaType, MediaFoundationInterop.MF_MT_FRAME_SIZE, ((ulong)(uint)_width << 32) | (uint)_height);
        var curFps = (uint)Math.Max(1, Volatile.Read(ref _targetFps));
        MediaFoundationInterop.SetUInt64(mediaType, MediaFoundationInterop.MF_MT_FRAME_RATE, ((ulong)curFps << 32) | 1u);
        MediaFoundationInterop.SetUInt32(mediaType, MediaFoundationInterop.MF_MT_INTERLACE_MODE, 2);
    }

    private void RunAsyncEventLoop(CancellationToken ct)
    {
        var outputErrors = 0;
        try
        {
            while (!ct.IsCancellationRequested && !_disposed && !_useFallback)
            {
                var progressed = false;

                while (!ct.IsCancellationRequested && !_disposed && !_useFallback)
                {
                    var hr = MediaFoundationInterop.GetEvent(_eventGenerator, MediaFoundationInterop.MF_EVENT_FLAG_NO_WAIT, out var ev);
                    if (hr < 0 || ev == IntPtr.Zero) break;
                    progressed = true;
                    uint evType = 0;
                    int evStatus = 0;
                    MediaFoundationInterop.GetEventType(ev, out evType);
                    MediaFoundationInterop.GetEventStatus(ev, out evStatus);
                    MediaFoundationInterop.Release(ref ev);

                    if (evStatus < 0 || evType == MediaFoundationInterop.MEError)
                    {
                        lock (_sync) ActivateFallbackLocked($"async_event_err_0x{evStatus:X8}_t{evType}", _parentCt);
                        return;
                    }
                    if (evType == MediaFoundationInterop.METransformNeedInput)
                    {
                        _needInputCount++;
                    }
                    else if (evType == MediaFoundationInterop.METransformHaveOutput)
                    {
                        var st = PullOneOutput();
                        if (st == -2)
                        {
                            lock (_sync) ActivateFallbackLocked("async_stream_change", _parentCt);
                            return;
                        }
                        if (st < 0)
                        {
                            if (++outputErrors >= 3)
                            {
                                lock (_sync) ActivateFallbackLocked("async_output_failed", _parentCt);
                                return;
                            }
                        }
                        else if (st > 0)
                        {
                            outputErrors = 0;
                        }
                    }
                }

                if (_firstSubmitTickMs > 0 && Interlocked.Read(ref _accessUnitsEmitted) == 0 && Environment.TickCount64 - _firstSubmitTickMs > 2500)
                {
                    lock (_sync) ActivateFallbackLocked("async_first_keyframe_deadline", _parentCt);
                    return;
                }
                var nowTick = Environment.TickCount64;
                var winStart = Volatile.Read(ref _activeFeedWindowStartMs);
                var lastFeed = Volatile.Read(ref _lastFeedTickMs);
                if (winStart > 0 && lastFeed > 0 && nowTick - lastFeed <= 500
                    && nowTick - winStart >= 3000
                    && Interlocked.Read(ref _accessUnitsEmitted) == Volatile.Read(ref _activeFeedAuBaseline))
                {
                    lock (_sync) ActivateFallbackLocked("async_runtime_au_stall_3s", _parentCt);
                    return;
                }

                if (_needInputCount > 0 && !_useFallback)
                {
                    var smp = Interlocked.Exchange(ref _pendingSample, IntPtr.Zero);
                    if (smp != IntPtr.Zero)
                    {
                        progressed = true;
                        try
                        {
                            var hr = MediaFoundationInterop.ProcessInput(_transform, smp);
                            if (hr >= 0)
                            {
                                _needInputCount--;
                            }
                            else if (hr != MediaFoundationInterop.MF_E_NOTACCEPTING)
                            {
                                lock (_sync) ActivateFallbackLocked($"async_process_input_0x{hr:X8}", _parentCt);
                                return;
                            }
                        }
                        finally
                        {
                            MediaFoundationInterop.Release(ref smp);
                        }
                    }
                }

                if (!progressed && !_useFallback)
                {
                    _wakeSignal.WaitOne(1);
                }
            }
        }
        finally
        {
            CleanupMfResources();
        }
    }

    private bool DrainSyncOutputLocked()
    {
        for (var i = 0; i < 4; i++)
        {
            var status = PullOneOutput();
            if (status == -2) { ActivateFallbackLocked("sync_stream_change", _parentCt); return false; }
            if (status < 0)
            {
                if (++_syncOutErrors >= 3) ActivateFallbackLocked("sync_output_failed", _parentCt);
                return false;
            }
            if (status == 0) { _syncOutErrors = 0; return true; }
            _syncOutErrors = 0;
        }
        return true;
    }

    private int PullOneOutput()
    {
        var odb = new MediaFoundationInterop.MFT_OUTPUT_DATA_BUFFER();
        IntPtr callerSample = IntPtr.Zero;
        IntPtr callerBuffer = IntPtr.Zero;
        try
        {
            if (!_providesSamples)
            {
                if (MediaFoundationInterop.MFCreateSample(out callerSample) < 0) return -1;
                if (MediaFoundationInterop.MFCreateMemoryBuffer((int)_outputBufferSize, out callerBuffer) < 0) return -1;
                if (MediaFoundationInterop.AddBufferToSample(callerSample, callerBuffer) < 0) return -1;
                odb.pSample = callerSample;
            }

            var hr = MediaFoundationInterop.ProcessOutput(_transform, ref odb, out _);
            if (odb.pEvents != IntPtr.Zero) Marshal.Release(odb.pEvents);
            if (hr == MediaFoundationInterop.MF_E_TRANSFORM_NEED_MORE_INPUT) return 0;
            if (hr == MediaFoundationInterop.MF_E_TRANSFORM_STREAM_CHANGE) return -2;
            if (hr < 0 || odb.pSample == IntPtr.Zero) return -1;

            try
            {
                EmitOutputSample(odb.pSample);
            }
            finally
            {
                if (odb.pSample != callerSample)
                {
                    Marshal.Release(odb.pSample);
                }
            }
            return 1;
        }
        finally
        {
            MediaFoundationInterop.Release(ref callerBuffer);
            MediaFoundationInterop.Release(ref callerSample);
        }
    }

    private void EmitOutputSample(IntPtr sample)
    {
        uint bufCount = 1;
        if (MediaFoundationInterop.GetBufferCount(sample, out var cnt) >= 0 && cnt > 0) bufCount = cnt;
        if (bufCount == 1)
        {
            if (MediaFoundationInterop.GetBufferByIndex(sample, 0, out var buffer) < 0 || buffer == IntPtr.Zero) return;
            try
            {
                if (MediaFoundationInterop.LockBuffer(buffer, out var dataPtr, out _, out var length) < 0) return;
                try
                {
                    if (length == 0) return;
                    var auBytes = new byte[length];
                    Marshal.Copy(dataPtr, auBytes, 0, (int)length);
                    PublishAnnexBAccessUnit(auBytes);
                }
                finally { MediaFoundationInterop.UnlockBuffer(buffer); }
            }
            finally { MediaFoundationInterop.Release(ref buffer); }
            return;
        }

        using var ms = new System.IO.MemoryStream();
        for (uint i = 0; i < bufCount; i++)
        {
            if (MediaFoundationInterop.GetBufferByIndex(sample, i, out var buffer) < 0 || buffer == IntPtr.Zero) continue;
            try
            {
                if (MediaFoundationInterop.LockBuffer(buffer, out var dataPtr, out _, out var length) < 0) continue;
                try
                {
                    if (length > 0) ms.Write(new ReadOnlySpan<byte>((void*)dataPtr, (int)length));
                }
                finally { MediaFoundationInterop.UnlockBuffer(buffer); }
            }
            finally { MediaFoundationInterop.Release(ref buffer); }
        }
        if (ms.Length > 0) PublishAnnexBAccessUnit(ms.ToArray());
    }

    private void PublishAnnexBAccessUnit(byte[] auBytes)
    {
        ScanNalUnits(auBytes, out var isKey, out var hasSps, out var hasPps);
        var spsPrefix = (isKey && !hasSps) ? _lastSps : null;
        var ppsPrefix = (isKey && !hasPps) ? _lastPps : null;
        var prefixLen = (spsPrefix?.Length ?? 0) + (ppsPrefix?.Length ?? 0);

        var packet = new byte[10 + prefixLen + auBytes.Length];
        packet[0] = 0x01;
        packet[1] = (byte)(isKey ? 0x01 : 0x00);
        BinaryPrimitives.WriteUInt16LittleEndian(packet.AsSpan(2, 2), (ushort)_width);
        BinaryPrimitives.WriteUInt16LittleEndian(packet.AsSpan(4, 2), (ushort)_height);
        BinaryPrimitives.WriteUInt32LittleEndian(packet.AsSpan(6, 4), (uint)_clock.ElapsedMilliseconds);

        var offset = 10;
        if (spsPrefix is not null) { Buffer.BlockCopy(spsPrefix, 0, packet, offset, spsPrefix.Length); offset += spsPrefix.Length; }
        if (ppsPrefix is not null) { Buffer.BlockCopy(ppsPrefix, 0, packet, offset, ppsPrefix.Length); offset += ppsPrefix.Length; }
        Buffer.BlockCopy(auBytes, 0, packet, offset, auBytes.Length);

        if (isKey) Volatile.Write(ref _lastKeyframeEmitTickMs, Environment.TickCount64);
        if (isKey && _lastSps is not null && _lastPps is not null)
        {
            lock (_cacheLock) _latestKeyframePacket = packet;
        }
        var auIdx = Interlocked.Increment(ref _accessUnitsEmitted);
        if (auIdx == 1) Console.Error.WriteLine($"[wgc-diag] first_au enc=mf-hw-mft ({ActiveEncoder}) key={isKey} bytes={packet.Length}");
        AccessUnitReady?.Invoke(packet, isKey);
    }

    private void ScanNalUnits(byte[] buf, out bool isKey, out bool hasSps, out bool hasPps)
    {
        isKey = false; hasSps = false; hasPps = false;
        var pos = FindStartCode(buf, 0, buf.Length, out var scLen);
        while (pos >= 0)
        {
            var next = FindStartCode(buf, pos + scLen, buf.Length, out var nextSc);
            var end = next >= 0 ? next : buf.Length;
            if (pos + scLen < end)
            {
                var nalType = buf[pos + scLen] & 0x1F;
                if (nalType == 7) { _lastSps = buf.AsSpan(pos, end - pos).ToArray(); hasSps = true; }
                else if (nalType == 8) { _lastPps = buf.AsSpan(pos, end - pos).ToArray(); hasPps = true; }
                else if (nalType == 5) { isKey = true; }
            }
            pos = next;
            scLen = nextSc;
        }
    }

    private static int FindStartCode(byte[] buf, int start, int length, out int scLen)
    {
        for (var i = start; i <= length - 3; i++)
        {
            if (buf[i] == 0 && buf[i + 1] == 0)
            {
                if (buf[i + 2] == 1) { scLen = 3; return i; }
                if (i <= length - 4 && buf[i + 2] == 0 && buf[i + 3] == 1) { scLen = 4; return i; }
            }
        }
        scLen = 0;
        return -1;
    }

    private void ActivateFallbackLocked(string reason, CancellationToken ct)
    {
        if (_useFallback) return;
        _useFallback = true;
        ActiveEncoder = _preferredEncoder;
        Console.Error.WriteLine($"[wgc-diag] mf_hw_mft fallback=ffmpeg-ull reason={reason}");
        try { _fallback.Start(ct); } catch { }
    }

    private void CleanupMfResources()
    {
        if (Interlocked.Exchange(ref _mfCleaned, 1) != 0) return;
        var pend = Interlocked.Exchange(ref _pendingSample, IntPtr.Zero);
        if (pend != IntPtr.Zero) MediaFoundationInterop.Release(ref pend);

        _loopCts?.Dispose();
        _loopCts = null;
        _wakeSignal.Dispose();
        _converter?.Dispose();
        _converter = null;
        MediaFoundationInterop.Release(ref _eventGenerator);
        MediaFoundationInterop.Release(ref _transformAttributes);
        MediaFoundationInterop.Release(ref _transform);
        MediaFoundationInterop.Release(ref _dxgiManager);
        if (_mfStarted)
        {
            MediaFoundationInterop.MFShutdown();
            _mfStarted = false;
        }
    }

    public void Dispose()
    {
        Thread? thread;
        lock (_sync)
        {
            if (_disposed) return;
            _disposed = true;
            thread = _eventThread;
            try { _loopCts?.Cancel(); } catch { }
            try { _wakeSignal.Set(); } catch { }
        }
        if (thread is not null)
        {
            try { thread.Join(1500); } catch { }
        }
        else
        {
            CleanupMfResources();
        }
        _fallback.Dispose();
    }
}
