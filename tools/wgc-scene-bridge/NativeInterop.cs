using System;
using System.Runtime.InteropServices;
using System.Text;

namespace ObsidianPrism.WgcBridge;

/// <summary>
/// 纯公开 Win32 / D3D11 / WinRT WGC ABI 互操作声明（0 跨进程注入，0 OpenProcess）。
/// </summary>
internal static unsafe class NativeInterop
{
    public const int GWL_STYLE = -16;
    public const int GWL_EXSTYLE = -20;

    public const long WS_CAPTION = 0x00C00000L;
    public const long WS_THICKFRAME = 0x00040000L;
    public const long WS_MINIMIZEBOX = 0x00020000L;
    public const long WS_MAXIMIZEBOX = 0x00010000L;
    public const long WS_SYSMENU = 0x00080000L;
    public const long WS_POPUP = 0x80000000L;

    public const long WS_EX_TRANSPARENT = 0x00000020L;
    public const long WS_EX_TOOLWINDOW = 0x00000080L;
    public const long WS_EX_LAYERED = 0x00080000L;
    public const long WS_EX_APPWINDOW = 0x00040000L;
    public const long WS_EX_NOACTIVATE = 0x08000000L;
    public const uint LWA_ALPHA = 0x00000002;
    public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    public const int DWMWA_CLOAKED = 14;
    public const uint TH32CS_SNAPPROCESS = 0x00000002;
    public static readonly IntPtr INVALID_HANDLE_VALUE = new(-1);

    public const int SM_CXSCREEN = 0;
    public const int SM_CYSCREEN = 1;
    public const int SM_XVIRTUALSCREEN = 76;
    public const int SM_YVIRTUALSCREEN = 77;
    public const int SM_CXVIRTUALSCREEN = 78;
    public const int SM_CYVIRTUALSCREEN = 79;

    public const uint EVENT_SYSTEM_FOREGROUND = 0x0003;
    public const uint EVENT_SYSTEM_MINIMIZESTART = 0x0016;
    public const uint EVENT_SYSTEM_MINIMIZEEND = 0x0017;
    public const uint EVENT_SYSTEM_DESKTOPSWITCH = 0x0020;
    public const uint EVENT_OBJECT_CREATE = 0x8000;
    public const uint EVENT_OBJECT_SHOW = 0x8002;
    public const uint EVENT_OBJECT_REORDER = 0x8004;
    public const uint EVENT_OBJECT_LOCATIONCHANGE = 0x800B;
    public const uint EVENT_OBJECT_NAMECHANGE = 0x800C;
    public const uint WINEVENT_OUTOFCONTEXT = 0x0000;
    public const uint WINEVENT_SKIPOWNPROCESS = 0x0002;
    public const int OBJID_WINDOW = 0;

    public const uint GW_HWNDNEXT = 2;
    public const uint GW_HWNDPREV = 3;
    public const uint MONITOR_DEFAULTTOPRIMARY = 1;
    public const uint MONITOR_DEFAULTTONEAREST = 2;

    public const uint WM_CLOSE = 0x0010;
    public const uint WM_QUIT = 0x0012;
    public const uint PM_NOREMOVE = 0x0000;
    public const uint CLSCTX_INPROC_SERVER = 0x1;
    public const uint COINIT_APARTMENTTHREADED = 0x2;

    public static readonly IntPtr HWND_BOTTOM = new(1);

    public const uint SWP_NOSIZE = 0x0001;
    public const uint SWP_NOMOVE = 0x0002;
    public const uint SWP_NOZORDER = 0x0004;
    public const uint SWP_NOACTIVATE = 0x0010;
    public const uint SWP_FRAMECHANGED = 0x0020;
    public const uint SWP_SHOWWINDOW = 0x0040;
    public const uint SWP_NOOWNERZORDER = 0x0200;

    public const int SW_SHOWNOACTIVATE = 4;
    public const uint WM_MOUSEMOVE = 0x0200;

    public const uint D3D_DRIVER_TYPE_HARDWARE = 1;
    public const uint D3D_DRIVER_TYPE_WARP = 5;
    public const uint D3D11_CREATE_DEVICE_BGRA_SUPPORT = 0x20;
    public const uint D3D11_CREATE_DEVICE_VIDEO_SUPPORT = 0x800;
    public const uint D3D11_SDK_VERSION = 7;

    public const uint DXGI_FORMAT_B8G8R8A8_UNORM = 87;
    public const uint DXGI_FORMAT_NV12 = 103;
    public const uint D3D11_USAGE_DEFAULT = 0;
    public const uint D3D11_USAGE_STAGING = 3;
    public const uint D3D11_BIND_SHADER_RESOURCE = 0x8;
    public const uint D3D11_BIND_RENDER_TARGET = 0x20;
    public const uint D3D11_CPU_ACCESS_READ = 0x20000;
    public const uint D3D11_MAP_READ = 1;

    public static readonly Guid IID_IDXGIDevice = new("54EC77FA-1377-44E6-8C32-88FD5F44C84C");
    public static readonly Guid IID_ID3D10Multithread = new("9B7E4E00-342C-4106-A19F-4F2704F689F0");
    public static readonly Guid IID_ID3D11Texture2D = new("6F15AAF2-D208-4E89-9AB4-489535D34F9C");
    public static readonly Guid IID_IDirect3DDxgiInterfaceAccess = new("A9B3D012-3DF2-4EE3-B8D1-8695F457D3C1");
    public static readonly Guid IID_IGraphicsCaptureItemInterop = new("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356");
    public static readonly Guid IID_IGraphicsCaptureItem = new("79C3F95B-31F7-4EC2-A464-632EF5D30760");
    public static readonly Guid IID_IGraphicsCaptureSession3 = new("F2CDD966-22AE-5EA1-9596-3A289344C3BE");
    public static readonly Guid IID_IGraphicsCaptureSession5 = new("67C0EA62-1F85-5061-925A-239BE0AC09CB");
    public static readonly Guid IID_IGraphicsCaptureAccessStatics = new("743ED370-06EC-5040-A58A-901F0F757095");
    public static readonly Guid IID_IAsyncInfo = new("00000036-0000-0000-C000-000000000046");
    public static readonly Guid CLSID_TaskbarList = new("56FDF344-FD6D-11d0-958A-006097C9A090");
    public static readonly Guid IID_ITaskbarList3 = new("EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF");

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    public delegate bool MonitorEnumDelegate(IntPtr hMonitor, IntPtr hdcMonitor, ref RECT lprcMonitor, IntPtr dwData);
    public delegate void WinEventDelegate(
        IntPtr hWinEventHook,
        uint eventType,
        IntPtr hwnd,
        int idObject,
        int idChild,
        uint dwEventThread,
        uint dwmsEventTime);

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public POINT pt;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MONITORINFO
    {
        public uint cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct WINDOWPLACEMENT
    {
        public uint length;
        public uint flags;
        public uint showCmd;
        public POINT ptMinPosition;
        public POINT ptMaxPosition;
        public RECT rcNormalPosition;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct PROCESSENTRY32W
    {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szExeFile;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct D3D11_TEXTURE2D_DESC
    {
        public uint Width;
        public uint Height;
        public uint MipLevels;
        public uint ArraySize;
        public uint Format;
        public uint SampleCount;
        public uint SampleQuality;
        public uint Usage;
        public uint BindFlags;
        public uint CPUAccessFlags;
        public uint MiscFlags;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct D3D11_BOX
    {
        public uint Left;
        public uint Top;
        public uint Front;
        public uint Right;
        public uint Bottom;
        public uint Back;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct D3D11_MAPPED_SUBRESOURCE
    {
        public IntPtr pData;
        public uint RowPitch;
        public uint DepthPitch;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct BITMAPINFOHEADER
    {
        public uint Size;
        public int Width;
        public int Height;
        public ushort Planes;
        public ushort BitCount;
        public uint Compression;
        public uint SizeImage;
        public int XPelsPerMeter;
        public int YPelsPerMeter;
        public uint ClrUsed;
        public uint ClrImportant;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct BITMAPINFO
    {
        public BITMAPINFOHEADER Header;
        public uint Colors;
    }

    public const uint DIB_RGB_COLORS = 0;
    public const uint BI_RGB = 0;
    public const uint PW_RENDERFULLCONTENT = 2;

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll", EntryPoint = "PrintWindow")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint flags);

    [DllImport("user32.dll")]
    public static extern IntPtr GetDC(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

    [DllImport("winmm.dll")]
    public static extern uint timeBeginPeriod(uint uPeriod);

    [DllImport("winmm.dll")]
    public static extern uint timeEndPeriod(uint uPeriod);

    [DllImport("gdi32.dll")]
    public static extern IntPtr CreateCompatibleDC(IntPtr hdc);

    [DllImport("gdi32.dll")]
    public static extern bool DeleteDC(IntPtr hdc);

    [DllImport("gdi32.dll")]
    public static extern IntPtr SelectObject(IntPtr hdc, IntPtr hgdiobj);

    [DllImport("gdi32.dll")]
    public static extern bool DeleteObject(IntPtr hObject);

    [DllImport("gdi32.dll")]
    public static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFO pbmi, uint usage, out IntPtr bits, IntPtr section, uint offset);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowTextLengthW(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW", SetLastError = true)]
    public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)]
    public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr lprcClip, MonitorEnumDelegate lpfnEnum, IntPtr dwData);

    [DllImport("user32.dll", EntryPoint = "GetMonitorInfoW", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetMonitorInfoW(IntPtr hMonitor, ref MONITORINFO lpmi);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetWindowPlacement(IntPtr hWnd, ref WINDOWPLACEMENT lpwndpl);

    [DllImport("user32.dll")]
    public static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetLayeredWindowAttributes(IntPtr hwnd, out uint pcrKey, out byte pbAlpha, out uint pdwFlags);

    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
    public static extern int DwmGetWindowAttributeUInt32(IntPtr hwnd, int dwAttribute, out uint pvAttribute, int cbAttribute);

    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
    public static extern int DwmGetWindowAttributeRect(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool PostMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern int GetSystemMetrics(int nIndex);

    [DllImport("user32.dll")]
    public static extern IntPtr SetWinEventHook(
        uint eventMin,
        uint eventMax,
        IntPtr hmodWinEventProc,
        WinEventDelegate lpfnWinEventProc,
        uint idProcess,
        uint idThread,
        uint dwFlags);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool UnhookWinEvent(IntPtr hWinEventHook);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetMessageW(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool PeekMessageW(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr DispatchMessageW(ref MSG lpMsg);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool PostThreadMessageW(uint idThread, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool Process32FirstW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool Process32NextW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool CloseHandle(IntPtr hObject);

    [DllImport("ole32.dll")]
    public static extern int CoInitializeEx(IntPtr pvReserved, uint dwCoInit);

    [DllImport("ole32.dll")]
    public static extern void CoUninitialize();

    [DllImport("ole32.dll")]
    public static extern int CoCreateInstance(
        ref Guid rclsid,
        IntPtr pUnkOuter,
        uint dwClsContext,
        ref Guid riid,
        out IntPtr ppv);

    [DllImport("d3d11.dll", CallingConvention = CallingConvention.StdCall, PreserveSig = true)]
    public static extern int D3D11CreateDevice(
        IntPtr pAdapter,
        uint driverType,
        IntPtr software,
        uint flags,
        IntPtr pFeatureLevels,
        uint featureLevels,
        uint sdkVersion,
        out IntPtr ppDevice,
        out uint pFeatureLevel,
        out IntPtr ppImmediateContext);

    [DllImport("d3d11.dll", CallingConvention = CallingConvention.StdCall, PreserveSig = true)]
    public static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgiDevice, out IntPtr graphicsDevice);

    [DllImport("combase.dll", CallingConvention = CallingConvention.StdCall, PreserveSig = true)]
    public static extern int WindowsCreateString([MarshalAs(UnmanagedType.LPWStr)] string sourceString, uint length, out IntPtr hstring);

    [DllImport("combase.dll", CallingConvention = CallingConvention.StdCall, PreserveSig = true)]
    public static extern int WindowsDeleteString(IntPtr hstring);

    [DllImport("combase.dll", CallingConvention = CallingConvention.StdCall, PreserveSig = true)]
    public static extern int RoGetActivationFactory(IntPtr activatableClassId, ref Guid iid, out IntPtr factory);

    public static void SafeRelease(ref IntPtr comPtr)
    {
        if (comPtr != IntPtr.Zero)
        {
            Marshal.Release(comPtr);
            comPtr = IntPtr.Zero;
        }
    }

    public static int CreateTexture2D(IntPtr d3dDevice, ref D3D11_TEXTURE2D_DESC desc, out IntPtr texture)
    {
        var vtable = *(IntPtr**)d3dDevice;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, D3D11_TEXTURE2D_DESC*, IntPtr, IntPtr*, int>)vtable[5];
        fixed (D3D11_TEXTURE2D_DESC* pDesc = &desc)
        fixed (IntPtr* pTex = &texture)
        {
            return fn(d3dDevice, pDesc, IntPtr.Zero, pTex);
        }
    }

    public static void GetTexture2DDesc(IntPtr texture, out D3D11_TEXTURE2D_DESC desc)
    {
        var vtable = *(IntPtr**)texture;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, D3D11_TEXTURE2D_DESC*, void>)vtable[10];
        fixed (D3D11_TEXTURE2D_DESC* pDesc = &desc)
        {
            fn(texture, pDesc);
        }
    }

    public static void CopySubresourceRegion(
        IntPtr context,
        IntPtr dstResource,
        uint dstX,
        uint dstY,
        IntPtr srcResource,
        D3D11_BOX* srcBox)
    {
        var vtable = *(IntPtr**)context;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr, uint, uint, uint, uint, IntPtr, uint, D3D11_BOX*, void>)vtable[46];
        fn(context, dstResource, 0, dstX, dstY, 0, srcResource, 0, srcBox);
    }

    public static int MapResource(IntPtr context, IntPtr resource, uint mapType, out D3D11_MAPPED_SUBRESOURCE mapped)
    {
        var vtable = *(IntPtr**)context;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr, uint, uint, uint, D3D11_MAPPED_SUBRESOURCE*, int>)vtable[14];
        fixed (D3D11_MAPPED_SUBRESOURCE* pMapped = &mapped)
        {
            return fn(context, resource, 0, mapType, 0, pMapped);
        }
    }

    public static void UnmapResource(IntPtr context, IntPtr resource)
    {
        var vtable = *(IntPtr**)context;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr, uint, void>)vtable[15];
        fn(context, resource, 0);
    }

    public static void CopyResource(IntPtr context, IntPtr destination, IntPtr source)
    {
        var vtable = *(IntPtr**)context;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr, IntPtr, void>)vtable[47];
        fn(context, destination, source);
    }

    public static void UpdateSubresource(IntPtr context, IntPtr dstResource, IntPtr srcData, uint srcRowPitch)
    {
        var vtable = *(IntPtr**)context;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr, uint, D3D11_BOX*, IntPtr, uint, uint, void>)vtable[48];
        fn(context, dstResource, 0, null, srcData, srcRowPitch, 0);
    }

    public static void ReplaceReference(ref IntPtr destination, IntPtr source)
    {
        if (source != IntPtr.Zero) Marshal.AddRef(source);
        SafeRelease(ref destination);
        destination = source;
    }

    public static bool TryEnableMultithreadProtection(IntPtr device)
    {
        if (device == IntPtr.Zero) return false;
        var iid = IID_ID3D10Multithread;
        if (Marshal.QueryInterface(device, ref iid, out var ptr) != 0 || ptr == IntPtr.Zero) return false;
        try
        {
            var vtable = *(IntPtr**)ptr;
            // ID3D10Multithread: 0..2 IUnknown, 3 Enter, 4 Leave, 5 SetMultithreadProtected, 6 GetMultithreadProtected
            var fn = (delegate* unmanaged[Stdcall]<IntPtr, int, int>)vtable[5];
            fn(ptr, 1);
            return true;
        }
        finally
        {
            SafeRelease(ref ptr);
        }
    }

    public static int DxgiAccessGetInterface(IntPtr dxgiAccess, ref Guid iid, out IntPtr iface)
    {
        var vtable = *(IntPtr**)dxgiAccess;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, Guid*, IntPtr*, int>)vtable[3];
        fixed (Guid* pIid = &iid)
        fixed (IntPtr* pOut = &iface)
        {
            return fn(dxgiAccess, pIid, pOut);
        }
    }

    public static int CaptureItemInteropCreateForWindow(IntPtr interop, IntPtr hwnd, ref Guid iid, out IntPtr item)
    {
        var vtable = *(IntPtr**)interop;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr, Guid*, IntPtr*, int>)vtable[3];
        fixed (Guid* pIid = &iid)
        fixed (IntPtr* pOut = &item)
        {
            return fn(interop, hwnd, pIid, pOut);
        }
    }

    public static int CaptureSession3GetIsBorderRequired(IntPtr session3, out bool required)
    {
        var vtable = *(IntPtr**)session3;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, byte*, int>)vtable[6];
        byte val = 1;
        var hr = fn(session3, &val);
        required = val != 0;
        return hr;
    }

    public static int CaptureSession3PutIsBorderRequired(IntPtr session3, bool required)
    {
        var vtable = *(IntPtr**)session3;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, byte, int>)vtable[7];
        return fn(session3, required ? (byte)1 : (byte)0);
    }

    public static int CaptureSession5PutMinUpdateInterval(IntPtr session5, long interval100ns)
    {
        var vtable = *(IntPtr**)session5;
        var fn = (delegate* unmanaged[Stdcall]<IntPtr, long, int>)vtable[7];
        return fn(session5, interval100ns);
    }

    public static bool IsWindowCloaked(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero) return false;
        try
        {
            return DwmGetWindowAttributeUInt32(hwnd, DWMWA_CLOAKED, out var cloaked, sizeof(uint)) == 0 && cloaked != 0;
        }
        catch
        {
            return false;
        }
    }

    public static bool TryGetExtendedFrameBounds(IntPtr hwnd, out RECT rect)
    {
        rect = default;
        if (hwnd == IntPtr.Zero) return false;
        try
        {
            if (DwmGetWindowAttributeRect(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out rect, sizeof(RECT)) == 0
                && rect.Right > rect.Left
                && rect.Bottom > rect.Top)
            {
                return true;
            }
        }
        catch { }
        return GetWindowRect(hwnd, out rect) && rect.Right > rect.Left && rect.Bottom > rect.Top;
    }

    public static bool TryRequestBorderlessAccess(out int accessStatus, out int hresult)
    {
        accessStatus = -1;
        hresult = 0;
        const string className = "Windows.Graphics.Capture.GraphicsCaptureAccess";
        hresult = WindowsCreateString(className, (uint)className.Length, out var hstring);
        if (hresult < 0 || hstring == IntPtr.Zero) return false;
        IntPtr staticsPtr = IntPtr.Zero;
        IntPtr asyncOpPtr = IntPtr.Zero;
        IntPtr asyncInfoPtr = IntPtr.Zero;
        try
        {
            var staticsIid = IID_IGraphicsCaptureAccessStatics;
            hresult = RoGetActivationFactory(hstring, ref staticsIid, out staticsPtr);
            if (hresult < 0 || staticsPtr == IntPtr.Zero) return false;

            var vt = *(IntPtr**)staticsPtr;
            var reqAsync = (delegate* unmanaged[Stdcall]<IntPtr, int, IntPtr*, int>)vt[6];
            IntPtr pOp = IntPtr.Zero;
            hresult = reqAsync(staticsPtr, 1 /* GraphicsCaptureAccessKind.Borderless */, &pOp);
            asyncOpPtr = pOp;
            if (hresult < 0 || asyncOpPtr == IntPtr.Zero) return false;

            var infoIid = IID_IAsyncInfo;
            if (Marshal.QueryInterface(asyncOpPtr, ref infoIid, out asyncInfoPtr) != 0 || asyncInfoPtr == IntPtr.Zero)
            {
                return false;
            }
            var infoVt = *(IntPtr**)asyncInfoPtr;
            var getStatus = (delegate* unmanaged[Stdcall]<IntPtr, int*, int>)infoVt[7];
            var status = 0;
            for (var i = 0; i < 150; i++)
            {
                if (getStatus(asyncInfoPtr, &status) < 0 || status != 0) break;
                System.Threading.Thread.Sleep(10);
            }
            if (status != 1) return false;

            var opVt = *(IntPtr**)asyncOpPtr;
            var getResults = (delegate* unmanaged[Stdcall]<IntPtr, int*, int>)opVt[8];
            int res = -1;
            hresult = getResults(asyncOpPtr, &res);
            if (hresult < 0) return false;
            accessStatus = res;
            return res == 4; // AppCapabilityAccessStatus.Allowed
        }
        catch
        {
            return false;
        }
        finally
        {
            SafeRelease(ref asyncInfoPtr);
            SafeRelease(ref asyncOpPtr);
            SafeRelease(ref staticsPtr);
            if (hstring != IntPtr.Zero) WindowsDeleteString(hstring);
        }
    }

    /// <summary>
    /// 通过标准 COM ITaskbarList3::DeleteTab(hwnd) 立即移除目标窗口任务栏按钮（HrInit slot 3 + DeleteTab slot 5）。
    /// </summary>
    public static bool TryDeleteTaskbarTab(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) return false;

        var coHr = CoInitializeEx(IntPtr.Zero, COINIT_APARTMENTTHREADED);
        var needUninit = coHr == 0 || coHr == 1;
        IntPtr taskbarPtr = IntPtr.Zero;
        try
        {
            var clsid = CLSID_TaskbarList;
            var iid = IID_ITaskbarList3;
            var hr = CoCreateInstance(ref clsid, IntPtr.Zero, CLSCTX_INPROC_SERVER, ref iid, out taskbarPtr);
            if (hr < 0 || taskbarPtr == IntPtr.Zero) return false;

            var vtable = *(IntPtr**)taskbarPtr;
            var hrInit = (delegate* unmanaged[Stdcall]<IntPtr, int>)vtable[3];
            if (hrInit(taskbarPtr) < 0) return false;

            var deleteTab = (delegate* unmanaged[Stdcall]<IntPtr, IntPtr, int>)vtable[5];
            return deleteTab(taskbarPtr, hwnd) >= 0;
        }
        catch
        {
            return false;
        }
        finally
        {
            SafeRelease(ref taskbarPtr);
            if (needUninit) CoUninitialize();
        }
    }
}
