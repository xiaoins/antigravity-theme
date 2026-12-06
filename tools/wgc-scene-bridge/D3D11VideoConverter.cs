using System;
using System.Runtime.InteropServices;

namespace ObsidianPrism.WgcBridge;

/// <summary>
/// 显存内 BGRA8 -> NV12 硬件转换器（基于 ID3D11VideoProcessor / CLSID_VideoProcessorMFT + IMFDXGIDeviceManager，0 CPU 像素回读）。
/// </summary>
internal sealed unsafe class D3D11VideoConverter : IDisposable
{
    private readonly int _width;
    private readonly int _height;
    private readonly int _fps;
    private readonly IntPtr _d3dDevice;
    private readonly IntPtr _d3dContext;
    private readonly IntPtr _dxgiManager;

    private IntPtr _vpMft;
    private IntPtr _bgraInputTexture;
    private readonly IntPtr[] _nv12Pool = new IntPtr[4];
    private int _poolCursor;
    private bool _providesSamples;
    private bool _disposed;

    public IntPtr BgraInputTexture => _bgraInputTexture;

    public D3D11VideoConverter(IntPtr d3dDevice, IntPtr d3dContext, IntPtr dxgiManager, int width, int height, int fps)
    {
        _d3dDevice = d3dDevice;
        _d3dContext = d3dContext;
        _dxgiManager = dxgiManager;
        _width = width;
        _height = height;
        _fps = fps;
    }

    public bool TryInitialize()
    {
        if (_d3dDevice == IntPtr.Zero || _d3dContext == IntPtr.Zero || _dxgiManager == IntPtr.Zero) return false;
        IntPtr inType = IntPtr.Zero;
        IntPtr outType = IntPtr.Zero;
        try
        {
            var bgraDesc = new NativeInterop.D3D11_TEXTURE2D_DESC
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
            if (NativeInterop.CreateTexture2D(_d3dDevice, ref bgraDesc, out _bgraInputTexture) < 0 || _bgraInputTexture == IntPtr.Zero)
            {
                return false;
            }

            var clsid = MediaFoundationInterop.CLSID_VideoProcessorMFT;
            var iid = MediaFoundationInterop.IID_IMFTransform;
            if (NativeInterop.CoCreateInstance(ref clsid, IntPtr.Zero, NativeInterop.CLSCTX_INPROC_SERVER, ref iid, out _vpMft) < 0 || _vpMft == IntPtr.Zero)
            {
                return false;
            }

            if (MediaFoundationInterop.ProcessMessage(_vpMft, MediaFoundationInterop.MFT_MESSAGE_SET_D3D_MANAGER, _dxgiManager) < 0)
            {
                return false;
            }

            if (MediaFoundationInterop.MFCreateMediaType(out inType) < 0) return false;
            ConfigureVideoType(inType, MediaFoundationInterop.MFVideoFormat_ARGB32);
            if (MediaFoundationInterop.SetInputType(_vpMft, 0, inType) < 0) return false;

            if (MediaFoundationInterop.MFCreateMediaType(out outType) < 0) return false;
            ConfigureVideoType(outType, MediaFoundationInterop.MFVideoFormat_NV12);
            if (MediaFoundationInterop.SetOutputType(_vpMft, 0, outType) < 0) return false;

            if (MediaFoundationInterop.GetOutputStreamInfo(_vpMft, 0, out var osi) >= 0)
            {
                _providesSamples = (osi.dwFlags & MediaFoundationInterop.MFT_OUTPUT_STREAM_PROVIDES_SAMPLES) != 0;
            }
            if (!_providesSamples)
            {
                var nv12Desc = new NativeInterop.D3D11_TEXTURE2D_DESC
                {
                    Width = (uint)_width,
                    Height = (uint)_height,
                    MipLevels = 1,
                    ArraySize = 1,
                    Format = NativeInterop.DXGI_FORMAT_NV12,
                    SampleCount = 1,
                    SampleQuality = 0,
                    Usage = NativeInterop.D3D11_USAGE_DEFAULT,
                    BindFlags = NativeInterop.D3D11_BIND_RENDER_TARGET,
                    CPUAccessFlags = 0,
                    MiscFlags = 0
                };
                for (var i = 0; i < _nv12Pool.Length; i++)
                {
                    if (NativeInterop.CreateTexture2D(_d3dDevice, ref nv12Desc, out _nv12Pool[i]) < 0 || _nv12Pool[i] == IntPtr.Zero)
                    {
                        return false;
                    }
                }
            }

            MediaFoundationInterop.ProcessMessage(_vpMft, MediaFoundationInterop.MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, IntPtr.Zero);
            MediaFoundationInterop.ProcessMessage(_vpMft, MediaFoundationInterop.MFT_MESSAGE_NOTIFY_START_OF_STREAM, IntPtr.Zero);
            return true;
        }
        catch
        {
            return false;
        }
        finally
        {
            MediaFoundationInterop.Release(ref inType);
            MediaFoundationInterop.Release(ref outType);
        }
    }

    public bool TryConvertToNv12Sample(long sampleTime100ns, long duration100ns, out IntPtr nv12Sample)
    {
        nv12Sample = IntPtr.Zero;
        if (_disposed || _vpMft == IntPtr.Zero || _bgraInputTexture == IntPtr.Zero) return false;

        IntPtr inSample = IntPtr.Zero;
        IntPtr inBuf = IntPtr.Zero;
        IntPtr callerOutSample = IntPtr.Zero;
        IntPtr callerOutBuf = IntPtr.Zero;
        try
        {
            if (MediaFoundationInterop.MFCreateSample(out inSample) < 0 || inSample == IntPtr.Zero) return false;
            var iidTex = NativeInterop.IID_ID3D11Texture2D;
            if (MediaFoundationInterop.MFCreateDXGISurfaceBuffer(ref iidTex, _bgraInputTexture, 0, false, out inBuf) < 0 || inBuf == IntPtr.Zero)
            {
                return false;
            }
            if (MediaFoundationInterop.AddBufferToSample(inSample, inBuf) < 0) return false;
            MediaFoundationInterop.SetSampleTime(inSample, sampleTime100ns);
            MediaFoundationInterop.SetSampleDuration(inSample, duration100ns);

            var hrIn = MediaFoundationInterop.ProcessInput(_vpMft, inSample);
            if (hrIn == MediaFoundationInterop.MF_E_NOTACCEPTING)
            {
                DrainProcessorOutputs(iidTex);
                hrIn = MediaFoundationInterop.ProcessInput(_vpMft, inSample);
            }
            if (hrIn < 0) return false;

            var odb = new MediaFoundationInterop.MFT_OUTPUT_DATA_BUFFER();
            if (!_providesSamples)
            {
                var outTex = RentFreeNv12Texture();
                if (outTex == IntPtr.Zero) return false;
                if (MediaFoundationInterop.MFCreateSample(out callerOutSample) < 0) return false;
                if (MediaFoundationInterop.MFCreateDXGISurfaceBuffer(ref iidTex, outTex, 0, false, out callerOutBuf) < 0) return false;
                if (MediaFoundationInterop.AddBufferToSample(callerOutSample, callerOutBuf) < 0) return false;
                odb.pSample = callerOutSample;
            }

            var hr = MediaFoundationInterop.ProcessOutput(_vpMft, ref odb, out _);
            if (hr < 0 || odb.pSample == IntPtr.Zero)
            {
                if (odb.pEvents != IntPtr.Zero) Marshal.Release(odb.pEvents);
                return false;
            }
            if (odb.pEvents != IntPtr.Zero) Marshal.Release(odb.pEvents);

            nv12Sample = odb.pSample;
            if (nv12Sample == callerOutSample)
            {
                callerOutSample = IntPtr.Zero; // caller owns returned sample
            }
            DrainProcessorOutputs(iidTex);
            MediaFoundationInterop.SetSampleTime(nv12Sample, sampleTime100ns);
            MediaFoundationInterop.SetSampleDuration(nv12Sample, duration100ns);
            return true;
        }
        catch
        {
            return false;
        }
        finally
        {
            MediaFoundationInterop.Release(ref callerOutBuf);
            MediaFoundationInterop.Release(ref callerOutSample);
            MediaFoundationInterop.Release(ref inBuf);
            MediaFoundationInterop.Release(ref inSample);
        }
    }

    private void ConfigureVideoType(IntPtr mediaType, Guid subtype)
    {
        MediaFoundationInterop.SetGuid(mediaType, MediaFoundationInterop.MF_MT_MAJOR_TYPE, MediaFoundationInterop.MFMediaType_Video);
        MediaFoundationInterop.SetGuid(mediaType, MediaFoundationInterop.MF_MT_SUBTYPE, subtype);
        MediaFoundationInterop.SetUInt64(mediaType, MediaFoundationInterop.MF_MT_FRAME_SIZE, ((ulong)(uint)_width << 32) | (uint)_height);
        MediaFoundationInterop.SetUInt64(mediaType, MediaFoundationInterop.MF_MT_FRAME_RATE, ((ulong)(uint)_fps << 32) | 1u);
        MediaFoundationInterop.SetUInt32(mediaType, MediaFoundationInterop.MF_MT_INTERLACE_MODE, 2);
    }

    private void DrainProcessorOutputs(Guid iidTex)
    {
        for (var i = 0; i < 4; i++)
        {
            var odb = new MediaFoundationInterop.MFT_OUTPUT_DATA_BUFFER();
            IntPtr tmpSample = IntPtr.Zero;
            IntPtr tmpBuf = IntPtr.Zero;
            try
            {
                if (!_providesSamples)
                {
                    var tex = RentFreeNv12Texture();
                    if (tex == IntPtr.Zero) break;
                    if (MediaFoundationInterop.MFCreateSample(out tmpSample) < 0) break;
                    if (MediaFoundationInterop.MFCreateDXGISurfaceBuffer(ref iidTex, tex, 0, false, out tmpBuf) < 0) break;
                    if (MediaFoundationInterop.AddBufferToSample(tmpSample, tmpBuf) < 0) break;
                    odb.pSample = tmpSample;
                }
                var hr = MediaFoundationInterop.ProcessOutput(_vpMft, ref odb, out _);
                if (odb.pEvents != IntPtr.Zero) Marshal.Release(odb.pEvents);
                if (odb.pSample != IntPtr.Zero && odb.pSample != tmpSample) Marshal.Release(odb.pSample);
                if (hr == MediaFoundationInterop.MF_E_TRANSFORM_NEED_MORE_INPUT || hr < 0) break;
            }
            finally
            {
                MediaFoundationInterop.Release(ref tmpBuf);
                MediaFoundationInterop.Release(ref tmpSample);
            }
        }
    }

    private IntPtr RentFreeNv12Texture()
    {
        for (var i = 0; i < _nv12Pool.Length; i++)
        {
            var idx = (_poolCursor + i) % _nv12Pool.Length;
            var tex = _nv12Pool[idx];
            if (tex == IntPtr.Zero) continue;
            Marshal.AddRef(tex);
            if (Marshal.Release(tex) == 1)
            {
                _poolCursor = (idx + 1) % _nv12Pool.Length;
                return tex;
            }
        }
        return IntPtr.Zero;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        MediaFoundationInterop.Release(ref _vpMft);
        for (var i = 0; i < _nv12Pool.Length; i++) NativeInterop.SafeRelease(ref _nv12Pool[i]);
        NativeInterop.SafeRelease(ref _bgraInputTexture);
    }
}
