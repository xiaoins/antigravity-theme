using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace ObsidianPrism.WgcBridge;

/// <summary>
/// 负责定位目标窗口、全生命周期零闪隐身锁（DeleteTab + WS_EX_TOOLWINDOW/NOACTIVATE/TRANSPARENT + 虚拟屏外缘 1px 交集或完全离屏），
/// 维护宿主前台窗口快照并在 Wallpaper Engine 抢焦点时秒还焦点，以及异步透传鼠标移动坐标。
/// </summary>
internal sealed class WindowManager
{
    public IntPtr MainHwnd { get; private set; }
    public int TargetPid { get; private set; }
    private IntPtr _renderHwnd;
    private readonly int _width;
    private readonly int _height;
    private long _lastKeepAliveTick;
    private long _lastChildResolveTick;
    private readonly HostForegroundTracker _foregroundTracker;
    private volatile bool _useOffscreenMode;

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ClientToScreen(IntPtr hWnd, ref NativeInterop.POINT lpPoint);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ScreenToClient(IntPtr hWnd, ref NativeInterop.POINT lpPoint);

    public WindowManager(int width, int height, string? hostProcessName = null, int parentPid = 0)
    {
        _width = width;
        _height = height;
        _foregroundTracker = new HostForegroundTracker(hostProcessName, parentPid);
    }

    /// <summary>
    /// 计算目标窗口坐标：
    /// 1) 离屏模式（PrintWindow 后端）：完全推到虚拟桌面外 (-w-128, -h-128)，0 像素覆盖任何显示器；
    /// 2) 常规模式（WGC 后端）：枚举全部显示器，选择“右侧与下方均无邻接显示器重叠”的最外侧角落屏幕，
    ///    返回 (Right - 1, Bottom - 1)，使窗口仅在该外缘角落保留 1×1 像素交集，绝不覆盖主屏 (0, 0)，也不会漏到右侧副屏。
    /// </summary>
    private (int EdgeX, int EdgeY) ComputeVirtualEdgePosition()
    {
        var monitors = new System.Collections.Generic.List<NativeInterop.RECT>(4);
        try
        {
            NativeInterop.EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero,
                (IntPtr hMonitor, IntPtr hdcMonitor, ref NativeInterop.RECT lprcMonitor, IntPtr dwData) =>
                {
                    var mi = new NativeInterop.MONITORINFO
                    {
                        cbSize = (uint)Marshal.SizeOf<NativeInterop.MONITORINFO>()
                    };
                    monitors.Add(NativeInterop.GetMonitorInfoW(hMonitor, ref mi) ? mi.rcMonitor : lprcMonitor);
                    return true;
                }, IntPtr.Zero);
        }
        catch
        {
            // 显示器枚举异常时回退主屏尺寸
        }

        if (_useOffscreenMode)
        {
            // 基于全部显示器最小 Left/Top 推向完全离屏，防止左侧/上方存在负坐标副屏时误落入可视区
            var minLeft = 0;
            var minTop = 0;
            foreach (var monitor in monitors)
            {
                if (monitor.Left < minLeft) minLeft = monitor.Left;
                if (monitor.Top < minTop) minTop = monitor.Top;
            }
            return (minLeft - _width - 128, minTop - _height - 128);
        }

        if (monitors.Count == 0)
        {
            return (NativeInterop.GetSystemMetrics(NativeInterop.SM_CXSCREEN) - 1,
                NativeInterop.GetSystemMetrics(NativeInterop.SM_CYSCREEN) - 1);
        }

        var best = default(NativeInterop.RECT);
        var bestScore = long.MinValue;
        foreach (var monitor in monitors)
        {
            var hasRightNeighbor = false;
            var hasBottomNeighbor = false;
            foreach (var other in monitors)
            {
                if (other.Equals(monitor)) continue;
                var verticalOverlap = Math.Min(monitor.Bottom, other.Bottom) - Math.Max(monitor.Top, other.Top);
                var horizontalOverlap = Math.Min(monitor.Right, other.Right) - Math.Max(monitor.Left, other.Left);
                if (other.Left >= monitor.Right && verticalOverlap > 0) hasRightNeighbor = true;
                if (other.Top >= monitor.Bottom && horizontalOverlap > 0) hasBottomNeighbor = true;
            }

            // 优先“右下角外缘无邻居”的屏幕，其次取最靠右下的屏幕
            var cornerCandidate = !hasRightNeighbor && !hasBottomNeighbor;
            var score = (cornerCandidate ? 1L << 62 : 0L) + monitor.Right + (long)monitor.Bottom;
            if (score > bestScore)
            {
                bestScore = score;
                best = monitor;
            }
        }

        return (best.Right - 1, best.Bottom - 1);
    }

    /// <summary>切换 PrintWindow 离屏后端时启用完全离屏坐标（-w-128, -h-128）。</summary>
    public void SetOffscreenMode(bool offscreen)
    {
        _useOffscreenMode = offscreen;
    }

    public void BindWindow(IntPtr hwnd)
    {
        MainHwnd = hwnd;
        _renderHwnd = hwnd != IntPtr.Zero ? ResolveRenderChildHwnd(hwnd) : IntPtr.Zero;
        _lastChildResolveTick = Environment.TickCount64;
        TargetPid = hwnd != IntPtr.Zero && NativeInterop.GetWindowThreadProcessId(hwnd, out var pid) != 0 ? (int)pid : 0;
    }

    public bool IsTargetProcessAlive()
    {
        if (TargetPid <= 0) return false;
        try
        {
            using var proc = Process.GetProcessById(TargetPid);
            return !proc.HasExited;
        }
        catch
        {
            return false;
        }
    }

    public void RefreshRenderChild()
    {
        if (MainHwnd != IntPtr.Zero && NativeInterop.IsWindow(MainHwnd))
        {
            _renderHwnd = ResolveRenderChildHwnd(MainHwnd);
            _lastChildResolveTick = Environment.TickCount64;
        }
    }

    public async Task<IntPtr> WaitForTargetWindowAsync(
        string targetTitle,
        int timeoutMs,
        CancellationToken ct,
        WinEventWatcher? watcher = null)
    {
        var sw = Stopwatch.StartNew();
        while (!ct.IsCancellationRequested)
        {
            // 优先精确标题枚举（防旧观测或宽泛类名抢占）
            var found = FindMatchingWindow(targetTitle);
            if (found != IntPtr.Zero && IsTrustedTargetWindow(found, targetTitle, requireTitleMatch: true) && IsReadyTargetWindow(found, MainHwnd))
            {
                BindWindow(found);
                return found;
            }

            var observed = watcher?.LastObservedHwnd ?? IntPtr.Zero;
            if (observed != IntPtr.Zero && IsTrustedTargetWindow(observed, targetTitle, requireTitleMatch: true) && IsReadyTargetWindow(observed, MainHwnd))
            {
                BindWindow(observed);
                return observed;
            }

            var remaining = timeoutMs - (int)sw.ElapsedMilliseconds;
            if (remaining <= 0)
            {
                return IntPtr.Zero;
            }

            var stepMs = Math.Min(40, remaining);
            if (watcher is not null)
            {
                await watcher.WaitForObservedWindowAsync(stepMs, ct).ConfigureAwait(false);
            }
            else
            {
                await Task.Delay(stepMs, ct).ConfigureAwait(false);
            }
        }
        return IntPtr.Zero;
    }

    public bool IsTargetValid()
    {
        return MainHwnd != IntPtr.Zero && NativeInterop.IsWindow(MainHwnd);
    }

    public void CaptureHostForegroundWindow() => _foregroundTracker.Capture(this);

    public void UpdateExternalForegroundWindow(IntPtr hwnd, string? expectedTitle = null, bool allowOverlappedDuringSwitch = false)
        => _foregroundTracker.UpdateExternalForeground(this, hwnd, expectedTitle, allowOverlappedDuringSwitch);

    public bool IsHostMinimized() => _foregroundTracker.IsHostMinimized();

    public void InvalidateHostVisibilityCache() => _foregroundTracker.InvalidateCache();

    public string LastHostHiddenReason => _foregroundTracker.LastHiddenReason;

    public bool EnsureReadyForCapture(IntPtr hwnd, string? expectedTitle = null)
    {
        if (hwnd == IntPtr.Zero || !NativeInterop.IsWindow(hwnd)) return false;
        var trusted = string.IsNullOrWhiteSpace(expectedTitle)
            ? IsWallpaperEngineProcess(hwnd)
            : IsTrustedTargetWindow(hwnd, expectedTitle, requireTitleMatch: true);
        if (!trusted) return false;

        if (NativeInterop.IsIconic(hwnd))
        {
            NativeInterop.ShowWindow(hwnd, NativeInterop.SW_SHOWNOACTIVATE);
            var sw = Stopwatch.StartNew();
            while (!IsNonIconicReadyTargetWindow(hwnd) && sw.ElapsedMilliseconds < 160)
            {
                Thread.Sleep(10);
            }
            ApplyPreCaptureStealth(hwnd, expectedTitle);
            RestoreHostForegroundIfNeeded(hwnd, expectedTitle, allowOverlappedDuringSwitch: false);
        }
        return IsNonIconicReadyTargetWindow(hwnd);
    }

    public void RestoreHostForegroundIfNeeded(IntPtr stolenHwnd = default, string? expectedTitle = null, bool allowOverlappedDuringSwitch = false)
        => _foregroundTracker.RestoreIfNeeded(this, stolenHwnd, expectedTitle, allowOverlappedDuringSwitch);

    /// <summary>
    /// 1.5s 静默守护：仅在活跃且未最小化时补齐隐身扩展样式并压底，绝不 ShowWindow/SWP_SHOWWINDOW 反最小化。
    /// </summary>
    public void EnsureBackgroundAlive(bool isPausedOrStandby = false, string? expectedTitle = null)
    {
        var now = Environment.TickCount64;
        if (now - _lastKeepAliveTick < 1500) return;
        _lastKeepAliveTick = now;

        // 暂停 / 待命 / 目标失效 / 自身或宿主最小化期间严禁任何“反最小化”动作
        if (isPausedOrStandby) return;
        if (!IsTargetValid()) return;
        if (NativeInterop.IsIconic(MainHwnd)) return;
        if (IsHostMinimized()) return;

        var exStyle = NativeInterop.GetWindowLongPtr(MainHwnd, NativeInterop.GWL_EXSTYLE).ToInt64();
        var nextExStyle = (exStyle & ~NativeInterop.WS_EX_APPWINDOW)
            | NativeInterop.WS_EX_TOOLWINDOW
            | NativeInterop.WS_EX_NOACTIVATE
            | NativeInterop.WS_EX_TRANSPARENT;
        if (nextExStyle != exStyle)
        {
            NativeInterop.SetWindowLongPtr(MainHwnd, NativeInterop.GWL_EXSTYLE, new IntPtr(nextExStyle));
        }

        PinToBottomNoMove(MainHwnd);

        RestoreHostForegroundIfNeeded(default, expectedTitle, allowOverlappedDuringSwitch: false);
    }

    /// <summary>
    /// 捕获前零闪隐身锁：DeleteTab 消任务栏图标 + 全程保留 WS_EX_TOOLWINDOW/NOACTIVATE/TRANSPARENT（不再暴露到 Alt+Tab）
    /// + WS_POPUP + 置底外缘 1px 交集坐标（或 PrintWindow 离屏坐标）。绝不 ShowWindow 反最小化。
    /// </summary>
    public void ApplyPreCaptureStealth(IntPtr hwnd = default, string? expectedTitle = null)
    {
        var target = hwnd != IntPtr.Zero ? hwnd : MainHwnd;
        if (!IsStealthEligible(target, expectedTitle)) return;

        ApplyStealthStyles(target);
        if (!NativeInterop.IsIconic(target))
        {
            PositionAtVirtualEdgeBottom(target);
        }
    }

    /// <summary>
    /// 捕获建立后继续维持同一套隐身样式与置底/离屏坐标（不做任何 ShowWindow 反最小化）。
    /// </summary>
    public void ApplyPostCaptureStealth(IntPtr hwnd = default, string? expectedTitle = null)
    {
        var target = hwnd != IntPtr.Zero ? hwnd : MainHwnd;
        if (!IsStealthEligible(target, expectedTitle)) return;

        ApplyStealthStyles(target);
        if (!NativeInterop.IsIconic(target))
        {
            PositionAtVirtualEdgeBottom(target);
        }
    }

    public void ApplyBackgroundWindowStyles()
    {
        ApplyPostCaptureStealth(MainHwnd);
    }

    public void CloseTargetWindowGracefully()
    {
        var target = MainHwnd;
        if (target == IntPtr.Zero || !NativeInterop.IsWindow(target)) return;
        try
        {
            // 全程保留 WS_EX_TOOLWINDOW，直接优雅关闭，不再临时剥离隐身样式
            NativeInterop.PostMessageW(target, NativeInterop.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
        }
        catch { }
    }

    public void ForwardMouseMove(double nx, double ny)
    {
        if (!IsTargetValid()) return;
        var now = Environment.TickCount64;
        if (_renderHwnd == IntPtr.Zero || !NativeInterop.IsWindow(_renderHwnd) || !NativeInterop.IsWindowVisible(_renderHwnd))
        {
            _renderHwnd = ResolveRenderChildHwnd(MainHwnd);
            _lastChildResolveTick = now;
        }
        else if (_renderHwnd == MainHwnd && now - _lastChildResolveTick >= 500)
        {
            _lastChildResolveTick = now;
            var child = ResolveRenderChildHwnd(MainHwnd);
            if (child != IntPtr.Zero && child != MainHwnd)
            {
                _renderHwnd = child;
            }
        }

        var target = _renderHwnd != IntPtr.Zero ? _renderHwnd : MainHwnd;
        if (!NativeInterop.GetClientRect(target, out var rect))
        {
            target = MainHwnd;
            if (!NativeInterop.GetClientRect(target, out rect)) return;
        }

        var cw = Math.Max(1, rect.Right - rect.Left);
        var ch = Math.Max(1, rect.Bottom - rect.Top);
        var clampedX = Math.Clamp(nx, 0.0, 1.0);
        var clampedY = Math.Clamp(ny, 0.0, 1.0);
        int px;
        int py;

        if (target != MainHwnd && NativeInterop.GetClientRect(MainHwnd, out var mainRect))
        {
            var mainW = Math.Max(1, mainRect.Right - mainRect.Left);
            var mainH = Math.Max(1, mainRect.Bottom - mainRect.Top);
            var pt = new NativeInterop.POINT
            {
                X = Math.Clamp((int)Math.Round(clampedX * (mainW - 1)), 0, mainW - 1),
                Y = Math.Clamp((int)Math.Round(clampedY * (mainH - 1)), 0, mainH - 1),
            };
            if (ClientToScreen(MainHwnd, ref pt) && ScreenToClient(target, ref pt))
            {
                px = Math.Clamp(pt.X, 0, cw - 1);
                py = Math.Clamp(pt.Y, 0, ch - 1);
            }
            else
            {
                px = Math.Clamp((int)Math.Round(clampedX * (cw - 1)), 0, cw - 1);
                py = Math.Clamp((int)Math.Round(clampedY * (ch - 1)), 0, ch - 1);
            }
        }
        else
        {
            px = Math.Clamp((int)Math.Round(clampedX * (cw - 1)), 0, cw - 1);
            py = Math.Clamp((int)Math.Round(clampedY * (ch - 1)), 0, ch - 1);
        }

        var lParam = new IntPtr(((py & 0xFFFF) << 16) | (px & 0xFFFF));
        NativeInterop.PostMessageW(target, NativeInterop.WM_MOUSEMOVE, IntPtr.Zero, lParam);
    }

    public static bool IsWallpaperEngineProcess(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || !NativeInterop.IsWindow(hwnd)) return false;
        if (NativeInterop.GetWindowThreadProcessId(hwnd, out var pid) == 0 || pid == 0) return false;
        if ((int)pid == Environment.ProcessId) return false;
        try
        {
            using var proc = Process.GetProcessById((int)pid);
            var name = proc.ProcessName ?? string.Empty;
            // 仅匹配渲染载体进程（已排除 ui32.exe 设置/工坊界面），绝不误伤用户主动打开的 WE UI
            return name.Equals("wallpaper64", StringComparison.OrdinalIgnoreCase)
                || name.Equals("wallpaper32", StringComparison.OrdinalIgnoreCase)
                || name.Equals("wallpaper", StringComparison.OrdinalIgnoreCase)
                || name.StartsWith("wallpaper", StringComparison.OrdinalIgnoreCase);
        }
        catch
        {
            return false;
        }
    }

    public bool IsCapturedOrSceneWindow(IntPtr hwnd, string? expectedTitle, bool allowOverlappedDuringSwitch)
    {
        if (hwnd == IntPtr.Zero || !NativeInterop.IsWindow(hwnd)) return false;
        if (hwnd == MainHwnd && MainHwnd != IntPtr.Zero) return true;
        if (!string.IsNullOrWhiteSpace(expectedTitle) && IsTrustedTargetWindow(hwnd, expectedTitle, requireTitleMatch: true)) return true;
        return allowOverlappedDuringSwitch && IsWallpaperEngineProcess(hwnd) && IsOverlappedWallpaperWindow(hwnd);
    }

    internal bool IsValidExternalForegroundCandidate(IntPtr hwnd, string? expectedTitle, bool allowOverlappedDuringSwitch)
    {
        if (hwnd == IntPtr.Zero || !NativeInterop.IsWindow(hwnd)) return false;
        if (NativeInterop.GetWindowThreadProcessId(hwnd, out var pid) == 0 || pid == 0) return false;
        if ((int)pid == Environment.ProcessId) return false;
        if (IsCapturedOrSceneWindow(hwnd, expectedTitle, allowOverlappedDuringSwitch)) return false;
        var cls = ReadWindowClassName(hwnd);
        if (string.Equals(cls, "Progman", StringComparison.OrdinalIgnoreCase)
            || string.Equals(cls, "WorkerW", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }
        return true;
    }

    internal static string ReadProcessNameSafe(IntPtr hwnd)
    {
        if (NativeInterop.GetWindowThreadProcessId(hwnd, out var pid) == 0 || pid == 0) return string.Empty;
        try
        {
            using var proc = Process.GetProcessById((int)pid);
            return proc.ProcessName ?? string.Empty;
        }
        catch
        {
            return string.Empty;
        }
    }

    public static bool IsTrustedTargetWindow(IntPtr hwnd, string targetTitle, bool requireTitleMatch = true)
    {
        if (hwnd == IntPtr.Zero || !NativeInterop.IsWindow(hwnd)) return false;
        if (string.IsNullOrWhiteSpace(targetTitle)) return false;
        if (!IsWallpaperEngineProcess(hwnd)) return false;

        var title = ReadWindowTitle(hwnd);
        if (!string.IsNullOrEmpty(title))
        {
            if (string.Equals(title, targetTitle, StringComparison.OrdinalIgnoreCase)
                || title.Contains(targetTitle, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }
        if (requireTitleMatch) return false;

        var cls = ReadWindowClassName(hwnd);
        return string.Equals(cls, "WPEOverlappedWallpaper", StringComparison.OrdinalIgnoreCase)
            && !string.IsNullOrEmpty(title)
            && title.Contains(targetTitle, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// 早期隐身判定：EVENT_OBJECT_CREATE 时 WE 窗口标题往往尚未 SetWindowText，
    /// 只要属于 WE 且（标题已匹配 targetTitle 或类名为 WPEOverlappedWallpaper）即可提前施加隐身样式与 HWND_BOTTOM。
    /// </summary>
    public static bool IsWeWindowForEarlyStealth(IntPtr hwnd, string targetTitle)
    {
        if (hwnd == IntPtr.Zero || !NativeInterop.IsWindow(hwnd)) return false;
        if (string.IsNullOrWhiteSpace(targetTitle)) return false;
        if (!IsWallpaperEngineProcess(hwnd)) return false;

        var title = ReadWindowTitle(hwnd);
        if (!string.IsNullOrEmpty(title)
            && (string.Equals(title, targetTitle, StringComparison.OrdinalIgnoreCase)
                || title.Contains(targetTitle, StringComparison.OrdinalIgnoreCase)))
        {
            return true;
        }

        return string.Equals(ReadWindowClassName(hwnd), "WPEOverlappedWallpaper", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>是否为 WE 的 WPEOverlappedWallpaper 场景墙纸窗口。</summary>
    public static bool IsOverlappedWallpaperWindow(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || !NativeInterop.IsWindow(hwnd)) return false;
        return string.Equals(ReadWindowClassName(hwnd), "WPEOverlappedWallpaper", StringComparison.OrdinalIgnoreCase);
    }

    public static bool MatchesTargetWindow(IntPtr hwnd, string targetTitle)
    {
        return IsTrustedTargetWindow(hwnd, targetTitle, requireTitleMatch: true);
    }

    public static IntPtr FindMatchingWindow(string targetTitle)
    {
        if (string.IsNullOrWhiteSpace(targetTitle)) return IntPtr.Zero;
        IntPtr exactMatch = IntPtr.Zero;
        IntPtr containsMatch = IntPtr.Zero;

        NativeInterop.EnumWindows((hwnd, _) =>
        {
            if (!NativeInterop.IsWindowVisible(hwnd)) return true;
            var title = ReadWindowTitle(hwnd);
            if (string.IsNullOrEmpty(title)) return true;

            if (string.Equals(title, targetTitle, StringComparison.OrdinalIgnoreCase))
            {
                if (IsWallpaperEngineProcess(hwnd))
                {
                    exactMatch = hwnd;
                    return false;
                }
            }
            else if (containsMatch == IntPtr.Zero && title.Contains(targetTitle, StringComparison.OrdinalIgnoreCase))
            {
                if (IsWallpaperEngineProcess(hwnd))
                {
                    containsMatch = hwnd;
                }
            }
            return true;
        }, IntPtr.Zero);

        return exactMatch != IntPtr.Zero ? exactMatch : containsMatch;
    }

    public static bool IsNonIconicReadyTargetWindow(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || !NativeInterop.IsWindow(hwnd) || !NativeInterop.IsWindowVisible(hwnd))
        {
            return false;
        }
        if (NativeInterop.IsIconic(hwnd))
        {
            return false;
        }
        return NativeInterop.GetClientRect(hwnd, out var rect)
            && (rect.Right - rect.Left) >= 64
            && (rect.Bottom - rect.Top) >= 64;
    }

    public static bool IsReadyTargetWindow(IntPtr hwnd, IntPtr boundHwnd = default)
    {
        if (hwnd == IntPtr.Zero || !NativeInterop.IsWindow(hwnd) || !NativeInterop.IsWindowVisible(hwnd))
        {
            return false;
        }
        if (NativeInterop.GetClientRect(hwnd, out var rect)
            && (rect.Right - rect.Left) >= 64
            && (rect.Bottom - rect.Top) >= 64)
        {
            return true;
        }
        // 临时最小化（如 Win+D）导致客户区 0x0：对已绑定窗口或有效正常尺寸窗口保留唤醒资格，供 Rebind/Resume 恢复后重测
        if (NativeInterop.IsIconic(hwnd))
        {
            if (boundHwnd != IntPtr.Zero && hwnd == boundHwnd) return true;
            var placement = new NativeInterop.WINDOWPLACEMENT
            {
                length = (uint)Marshal.SizeOf<NativeInterop.WINDOWPLACEMENT>()
            };
            if (NativeInterop.GetWindowPlacement(hwnd, ref placement))
            {
                var nw = placement.rcNormalPosition.Right - placement.rcNormalPosition.Left;
                var nh = placement.rcNormalPosition.Bottom - placement.rcNormalPosition.Top;
                if (nw >= 64 && nh >= 64) return true;
            }
        }
        return false;
    }

    private static bool IsStealthEligible(IntPtr target, string? expectedTitle)
    {
        if (target == IntPtr.Zero || !NativeInterop.IsWindow(target)) return false;
        if (!string.IsNullOrWhiteSpace(expectedTitle))
        {
            return IsTrustedTargetWindow(target, expectedTitle, requireTitleMatch: true)
                || IsWeWindowForEarlyStealth(target, expectedTitle);
        }
        return IsWallpaperEngineProcess(target);
    }

    private static void ApplyStealthStyles(IntPtr target)
    {
        NativeInterop.TryDeleteTaskbarTab(target);

        var exStyle = NativeInterop.GetWindowLongPtr(target, NativeInterop.GWL_EXSTYLE).ToInt64();
        var nextExStyle = (exStyle & ~NativeInterop.WS_EX_APPWINDOW)
            | NativeInterop.WS_EX_TOOLWINDOW
            | NativeInterop.WS_EX_NOACTIVATE
            | NativeInterop.WS_EX_TRANSPARENT;
        if (nextExStyle != exStyle)
        {
            NativeInterop.SetWindowLongPtr(target, NativeInterop.GWL_EXSTYLE, new IntPtr(nextExStyle));
        }

        ApplyBorderlessPopupStyle(target);
    }

    private static void ApplyBorderlessPopupStyle(IntPtr hwnd)
    {
        var style = NativeInterop.GetWindowLongPtr(hwnd, NativeInterop.GWL_STYLE).ToInt64();
        var stripMask = NativeInterop.WS_CAPTION | NativeInterop.WS_THICKFRAME
            | NativeInterop.WS_MINIMIZEBOX | NativeInterop.WS_MAXIMIZEBOX | NativeInterop.WS_SYSMENU;
        var nextStyle = (style & ~stripMask) | NativeInterop.WS_POPUP;
        if (nextStyle != style)
        {
            NativeInterop.SetWindowLongPtr(hwnd, NativeInterop.GWL_STYLE, new IntPtr(nextStyle));
        }
    }

    /// <summary>
    /// 仅 Z-order 压底（不移动/不缩放）：若位置尺寸未对齐则先按目标坐标对齐，必要时才调 SetWindowPos，避免 LOCATIONCHANGE 自激。
    /// 单向实现，绝不回调 PositionAtVirtualEdgeBottom，避免最小化窗口（GetWindowRect 恒为 -32000）导致递归。
    /// </summary>
    public static void PinZOrderOnly(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || !NativeInterop.IsWindow(hwnd) || NativeInterop.IsIconic(hwnd)) return;
        if (NativeInterop.GetWindow(hwnd, NativeInterop.GW_HWNDNEXT) == IntPtr.Zero) return;
        NativeInterop.SetWindowPos(
            hwnd,
            NativeInterop.HWND_BOTTOM,
            0,
            0,
            0,
            0,
            NativeInterop.SWP_NOACTIVATE | NativeInterop.SWP_NOSIZE | NativeInterop.SWP_NOMOVE | NativeInterop.SWP_NOOWNERZORDER);
    }

    public void PinToBottomNoMove(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || !NativeInterop.IsWindow(hwnd) || NativeInterop.IsIconic(hwnd)) return;
        var (targetX, targetY) = ComputeVirtualEdgePosition();
        if (!NativeInterop.GetWindowRect(hwnd, out var rect)
            || rect.Left != targetX
            || rect.Top != targetY
            || (rect.Right - rect.Left) != _width
            || (rect.Bottom - rect.Top) != _height)
        {
            // 绝不携带 SWP_SHOWWINDOW：仅在坐标/尺寸不一致时对齐并压底
            NativeInterop.SetWindowPos(
                hwnd,
                NativeInterop.HWND_BOTTOM,
                targetX,
                targetY,
                _width,
                _height,
                NativeInterop.SWP_NOACTIVATE | NativeInterop.SWP_NOOWNERZORDER | NativeInterop.SWP_FRAMECHANGED);
            return;
        }

        // 已在最底层（下方无窗口）时跳过，彻底避免 SetWindowPos 引发 REORDER 消息风暴
        if (NativeInterop.GetWindow(hwnd, NativeInterop.GW_HWNDNEXT) == IntPtr.Zero) return;

        NativeInterop.SetWindowPos(
            hwnd,
            NativeInterop.HWND_BOTTOM,
            0,
            0,
            0,
            0,
            NativeInterop.SWP_NOACTIVATE | NativeInterop.SWP_NOSIZE | NativeInterop.SWP_NOMOVE | NativeInterop.SWP_NOOWNERZORDER);
    }

    private void PositionAtVirtualEdgeBottom(IntPtr hwnd)
    {
        PinToBottomNoMove(hwnd);
    }

    private static string ReadWindowTitle(IntPtr hwnd)
    {
        var len = NativeInterop.GetWindowTextLengthW(hwnd);
        if (len <= 0) return string.Empty;
        var sb = new StringBuilder(len + 1);
        NativeInterop.GetWindowTextW(hwnd, sb, sb.Capacity);
        return sb.ToString();
    }

    private static string ReadWindowClassName(IntPtr hwnd)
    {
        var sb = new StringBuilder(128);
        var n = NativeInterop.GetClassNameW(hwnd, sb, sb.Capacity);
        return n > 0 ? sb.ToString(0, n) : string.Empty;
    }

    private static IntPtr ResolveRenderChildHwnd(IntPtr parent)
    {
        IntPtr bestChild = IntPtr.Zero;
        long bestArea = 0;
        var bestIsDx11 = false;

        NativeInterop.EnumChildWindows(parent, (child, _) =>
        {
            if (!NativeInterop.IsWindowVisible(child)) return true;
            if (!NativeInterop.GetClientRect(child, out var rc)) return true;
            long area = Math.Max(0, rc.Right - rc.Left) * (long)Math.Max(0, rc.Bottom - rc.Top);
            if (area <= 0) return true;
            var isDx11 = string.Equals(ReadWindowClassName(child), "WPEDesktopDX11Window", StringComparison.OrdinalIgnoreCase);
            if ((isDx11 && !bestIsDx11 && area >= 64L * 64L) || (isDx11 == bestIsDx11 && area > bestArea))
            {
                bestArea = area;
                bestChild = child;
                bestIsDx11 = isDx11;
            }
            return true;
        }, IntPtr.Zero);

        return bestChild != IntPtr.Zero ? bestChild : parent;
    }
}
