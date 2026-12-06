using System;
using System.Runtime.InteropServices;

namespace ObsidianPrism.WgcBridge;

internal static unsafe class MediaFoundationInterop
{
    public const uint MF_VERSION = 0x00020070;
    public const uint MFT_ENUM_FLAG_SYNCMFT = 0x00000001;
    public const uint MFT_ENUM_FLAG_ASYNCMFT = 0x00000002;
    public const uint MFT_ENUM_FLAG_HARDWARE = 0x00000004;
    public const uint MFT_ENUM_FLAG_SORTANDFILTER = 0x00000040;
    public const uint MFT_MESSAGE_COMMAND_FLUSH = 0x00000000;
    public const uint MFT_MESSAGE_COMMAND_DRAIN = 0x00000001;
    public const uint MFT_MESSAGE_SET_D3D_MANAGER = 0x00000002;
    public const uint MFT_MESSAGE_NOTIFY_BEGIN_STREAMING = 0x10000000;
    public const uint MFT_MESSAGE_NOTIFY_END_STREAMING = 0x10000001;
    public const uint MFT_MESSAGE_NOTIFY_END_OF_STREAM = 0x10000002;
    public const uint MFT_MESSAGE_NOTIFY_START_OF_STREAM = 0x10000003;
    public const uint MFT_OUTPUT_STREAM_PROVIDES_SAMPLES = 0x00000100;
    public const uint MF_EVENT_FLAG_NO_WAIT = 0x00000001;
    public const uint MEError = 2;
    public const uint METransformNeedInput = 601;
    public const uint METransformHaveOutput = 602;
    public const uint METransformDrainComplete = 603;

    public const int MF_E_TRANSFORM_NEED_MORE_INPUT = unchecked((int)0xC00D6D72);
    public const int MF_E_TRANSFORM_STREAM_CHANGE = unchecked((int)0xC00D6D61);
    public const int MF_E_NOTACCEPTING = unchecked((int)0xC00D36B5);
    public const int MF_E_NO_EVENTS_AVAILABLE = unchecked((int)0xC00D3E80);

    public static readonly Guid MFT_CATEGORY_VIDEO_ENCODER = new("F79EAC7D-E545-4387-BDEE-D647D7BDE42A");
    public static readonly Guid CLSID_VideoProcessorMFT = new("88753B26-5B24-49BD-B2E7-0C445C78C982");
    public static readonly Guid MFMediaType_Video = new("73646976-0000-0010-8000-00AA00389B71");
    public static readonly Guid MFVideoFormat_H264 = new("34363248-0000-0010-8000-00AA00389B71");
    public static readonly Guid MFVideoFormat_NV12 = new("3231564E-0000-0010-8000-00AA00389B71");
    public static readonly Guid MFVideoFormat_ARGB32 = new("00000015-0000-0010-8000-00AA00389B71");
    public static readonly Guid MFT_FRIENDLY_NAME_Attribute = new("314FFBAE-5B41-4C95-9C19-4E7D586FACE3");
    public static readonly Guid MF_MT_MAJOR_TYPE = new("48EBA18E-F8C9-4687-BF11-0A74C9F96A8F");
    public static readonly Guid MF_MT_SUBTYPE = new("F7E34C9A-42E8-4714-B74B-CB29D72C35E5");
    public static readonly Guid MF_MT_AVG_BITRATE = new("20332624-FB0D-4D9E-BD0D-CBF6786C102E");
    public static readonly Guid MF_MT_INTERLACE_MODE = new("E2724BB8-E676-4806-B4B2-A8D6EFB44CCD");
    public static readonly Guid MF_MT_FRAME_SIZE = new("1652C33D-D6B2-4012-B834-72030849A37D");
    public static readonly Guid MF_MT_FRAME_RATE = new("C459A2E8-3D2C-4E44-B132-FEE5156C7BB0");
    public static readonly Guid MF_MT_MPEG2_PROFILE = new("AD76A80B-2D5C-4E0B-B375-64E520137036");
    public static readonly Guid MF_TRANSFORM_ASYNC = new("F81A699A-649A-497D-8C73-29F8FED6AD7A");
    public static readonly Guid MF_TRANSFORM_ASYNC_UNLOCK = new("E5666D6B-3422-4EB6-A421-DA7DB1F8E207");
    public static readonly Guid MF_SA_D3D11_AWARE = new("206B4FC8-FCF9-4C51-AFE3-9764369E33A0");

    public static readonly Guid CODECAPI_AVLowLatencyMode = new("9C27891A-ED7A-40E1-88E8-B22727A024EE");
    public static readonly Guid CODECAPI_AVEncCommonRateControlMode = new("1C0608E9-370C-4710-8A58-CB6181C42423");
    public static readonly Guid CODECAPI_AVEncCommonMeanBitRate = new("F7222374-2144-4815-B550-A37F8E12EE52");
    public static readonly Guid CODECAPI_AVEncMPVDefaultBPictureCount = new("8D390AAC-DC5C-4200-B57F-814D04BABAB2");
    public static readonly Guid CODECAPI_AVEncMPVGOPSize = new("95F31B26-95A4-41AA-9303-246A7FC6EEF1");
    public static readonly Guid CODECAPI_AVEncVideoForceKeyFrame = new("398C1B98-8353-475A-9EF2-8F265D260345");

    public static readonly Guid IID_IMFTransform = new("BF94C121-5B05-4E6F-8000-BA598961414D");
    public static readonly Guid IID_ICodecAPI = new("901DB4C7-31CE-41A2-85DC-8FA0BF41B8DA");
    public static readonly Guid IID_IMFMediaEventGenerator = new("2CD0BD52-BCD5-4B89-B62C-EADC0C031E7D");

    [StructLayout(LayoutKind.Sequential)]
    public struct MFT_REGISTER_TYPE_INFO
    {
        public Guid guidMajorType;
        public Guid guidSubtype;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MFT_OUTPUT_STREAM_INFO
    {
        public uint dwFlags;
        public uint cbSize;
        public uint cbAlignment;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MFT_OUTPUT_DATA_BUFFER
    {
        public uint dwStreamID;
        public IntPtr pSample;
        public uint dwStatus;
        public IntPtr pEvents;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct VARIANT
    {
        public ushort vt;
        public ushort wReserved1;
        public ushort wReserved2;
        public ushort wReserved3;
        public long data1;
        public long data2;
    }

    [DllImport("mfplat.dll", CallingConvention = CallingConvention.StdCall)]
    public static extern int MFStartup(uint version, uint flags = 0);

    [DllImport("mfplat.dll", CallingConvention = CallingConvention.StdCall)]
    public static extern int MFShutdown();

    [DllImport("mfplat.dll", CallingConvention = CallingConvention.StdCall)]
    public static extern int MFCreateDXGIDeviceManager(out uint resetToken, out IntPtr manager);

    [DllImport("mfplat.dll", CallingConvention = CallingConvention.StdCall)]
    public static extern int MFCreateSample(out IntPtr sample);

    [DllImport("mfplat.dll", CallingConvention = CallingConvention.StdCall)]
    public static extern int MFCreateMemoryBuffer(int maxLength, out IntPtr buffer);

    [DllImport("mfplat.dll", CallingConvention = CallingConvention.StdCall)]
    public static extern int MFCreateMediaType(out IntPtr mediaType);

    [DllImport("mfplat.dll", CallingConvention = CallingConvention.StdCall)]
    public static extern int MFCreateDXGISurfaceBuffer(ref Guid riid, IntPtr surface, uint subresource, [MarshalAs(UnmanagedType.Bool)] bool bottomUp, out IntPtr buffer);

    [DllImport("mfplat.dll", CallingConvention = CallingConvention.StdCall)]
    public static extern int MFTEnumEx(
        Guid guidCategory,
        uint flags,
        MFT_REGISTER_TYPE_INFO* pInputType,
        MFT_REGISTER_TYPE_INFO* pOutputType,
        out IntPtr* pppMFTActivate,
        out uint pnumMFTActivate);

    public static int GetUInt32(IntPtr attributes, Guid key, out uint value)
    {
        var vtable = *(IntPtr**)attributes;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, Guid*, uint*, int>)vtable[7];
        uint tmp = 0;
        var hr = fn(attributes, &key, &tmp);
        value = tmp;
        return hr;
    }

    public static string GetAllocatedString(IntPtr attributes, Guid key)
    {
        var vtable = *(IntPtr**)attributes;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, Guid*, IntPtr*, uint*, int>)vtable[13];
        IntPtr pStr = IntPtr.Zero;
        uint cch = 0;
        if (fn(attributes, &key, &pStr, &cch) >= 0 && pStr != IntPtr.Zero)
        {
            try { return Marshal.PtrToStringUni(pStr) ?? string.Empty; }
            finally { Marshal.FreeCoTaskMem(pStr); }
        }
        return string.Empty;
    }

    public static int SetUInt32(IntPtr attributes, Guid key, uint value)
    {
        var vtable = *(IntPtr**)attributes;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, Guid*, uint, int>)vtable[21];
        return fn(attributes, &key, value);
    }

    public static int SetUInt64(IntPtr attributes, Guid key, ulong value)
    {
        var vtable = *(IntPtr**)attributes;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, Guid*, ulong, int>)vtable[22];
        return fn(attributes, &key, value);
    }

    public static int SetGuid(IntPtr attributes, Guid key, Guid value)
    {
        var vtable = *(IntPtr**)attributes;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, Guid*, Guid*, int>)vtable[24];
        return fn(attributes, &key, &value);
    }

    public static int ActivateObject(IntPtr activate, Guid iid, out IntPtr transform)
    {
        var vtable = *(IntPtr**)activate;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, Guid*, IntPtr*, int>)vtable[33];
        IntPtr obj = IntPtr.Zero;
        var hr = fn(activate, &iid, &obj);
        transform = obj;
        return hr;
    }

    public static int GetOutputStreamInfo(IntPtr transform, uint streamId, out MFT_OUTPUT_STREAM_INFO info)
    {
        var vtable = *(IntPtr**)transform;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, uint, MFT_OUTPUT_STREAM_INFO*, int>)vtable[7];
        MFT_OUTPUT_STREAM_INFO tmp = default;
        var hr = fn(transform, streamId, &tmp);
        info = tmp;
        return hr;
    }

    public static int GetTransformAttributes(IntPtr transform, out IntPtr attributes)
    {
        var vtable = *(IntPtr**)transform;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr*, int>)vtable[8];
        IntPtr attrs = IntPtr.Zero;
        var hr = fn(transform, &attrs);
        attributes = attrs;
        return hr;
    }

    public static int SetInputType(IntPtr transform, uint streamId, IntPtr mediaType)
    {
        var vtable = *(IntPtr**)transform;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, uint, IntPtr, uint, int>)vtable[15];
        return fn(transform, streamId, mediaType, 0);
    }

    public static int SetOutputType(IntPtr transform, uint streamId, IntPtr mediaType)
    {
        var vtable = *(IntPtr**)transform;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, uint, IntPtr, uint, int>)vtable[16];
        return fn(transform, streamId, mediaType, 0);
    }

    public static int ProcessMessage(IntPtr transform, uint message, IntPtr param)
    {
        var vtable = *(IntPtr**)transform;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, uint, IntPtr, int>)vtable[23];
        return fn(transform, message, param);
    }

    public static int ProcessInput(IntPtr transform, IntPtr sample)
    {
        var vtable = *(IntPtr**)transform;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, uint, IntPtr, uint, int>)vtable[24];
        return fn(transform, 0, sample, 0);
    }

    public static int ProcessOutput(IntPtr transform, ref MFT_OUTPUT_DATA_BUFFER output, out uint status)
    {
        var vtable = *(IntPtr**)transform;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, uint, uint, MFT_OUTPUT_DATA_BUFFER*, uint*, int>)vtable[25];
        uint st = 0;
        fixed (MFT_OUTPUT_DATA_BUFFER* pOutput = &output)
        {
            var hr = fn(transform, 0, 1, pOutput, &st);
            status = st;
            return hr;
        }
    }

    public static int ResetDevice(IntPtr manager, IntPtr device, uint token)
    {
        var vtable = *(IntPtr**)manager;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr, uint, int>)vtable[7];
        return fn(manager, device, token);
    }

    public static int SetCodecApiBool(IntPtr codecApi, Guid key, bool value)
    {
        var vtable = *(IntPtr**)codecApi;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, Guid*, VARIANT*, int>)vtable[9];
        var v = new VARIANT { vt = 11 /* VT_BOOL */, data1 = value ? -1L : 0L };
        return fn(codecApi, &key, &v);
    }

    public static int SetCodecApiUInt32(IntPtr codecApi, Guid key, uint value)
    {
        var vtable = *(IntPtr**)codecApi;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, Guid*, VARIANT*, int>)vtable[9];
        var v = new VARIANT { vt = 19 /* VT_UI4 */, data1 = value };
        return fn(codecApi, &key, &v);
    }

    public static int GetEvent(IntPtr eventGenerator, uint flags, out IntPtr mediaEvent)
    {
        var vtable = *(IntPtr**)eventGenerator;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, uint, IntPtr*, int>)vtable[3];
        IntPtr ev = IntPtr.Zero;
        var hr = fn(eventGenerator, flags, &ev);
        mediaEvent = ev;
        return hr;
    }

    public static int GetEventType(IntPtr mediaEvent, out uint eventType)
    {
        var vtable = *(IntPtr**)mediaEvent;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, uint*, int>)vtable[33];
        uint tp = 0;
        var hr = fn(mediaEvent, &tp);
        eventType = tp;
        return hr;
    }

    public static int GetEventStatus(IntPtr mediaEvent, out int status)
    {
        var vtable = *(IntPtr**)mediaEvent;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, int*, int>)vtable[35];
        int st = 0;
        var hr = fn(mediaEvent, &st);
        status = st;
        return hr;
    }

    public static int LockBuffer(IntPtr buffer, out IntPtr data, out uint maxLength, out uint currentLength)
    {
        var vtable = *(IntPtr**)buffer;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr*, uint*, uint*, int>)vtable[3];
        IntPtr p = IntPtr.Zero;
        uint maxL = 0, curL = 0;
        var hr = fn(buffer, &p, &maxL, &curL);
        data = p;
        maxLength = maxL;
        currentLength = curL;
        return hr;
    }

    public static int UnlockBuffer(IntPtr buffer)
    {
        var vtable = *(IntPtr**)buffer;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, int>)vtable[4];
        return fn(buffer);
    }

    public static int SetSampleTime(IntPtr sample, long time)
    {
        var vtable = *(IntPtr**)sample;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, long, int>)vtable[36];
        return fn(sample, time);
    }

    public static int SetSampleDuration(IntPtr sample, long duration)
    {
        var vtable = *(IntPtr**)sample;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, long, int>)vtable[38];
        return fn(sample, duration);
    }

    public static int GetBufferCount(IntPtr sample, out uint count)
    {
        var vtable = *(IntPtr**)sample;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, uint*, int>)vtable[39];
        uint cnt = 0;
        var hr = fn(sample, &cnt);
        count = cnt;
        return hr;
    }

    public static int GetBufferByIndex(IntPtr sample, uint index, out IntPtr buffer)
    {
        var vtable = *(IntPtr**)sample;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, uint, IntPtr*, int>)vtable[40];
        IntPtr buf = IntPtr.Zero;
        var hr = fn(sample, index, &buf);
        buffer = buf;
        return hr;
    }

    public static int AddBufferToSample(IntPtr sample, IntPtr buffer)
    {
        var vtable = *(IntPtr**)sample;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr, int>)vtable[42];
        return fn(sample, buffer);
    }

    public static void Release(ref IntPtr value)
    {
        if (value != IntPtr.Zero)
        {
            Marshal.Release(value);
            value = IntPtr.Zero;
        }
    }
}
