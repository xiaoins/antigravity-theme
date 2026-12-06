using System;
using System.Threading;
using System.Threading.Tasks;

namespace ObsidianPrism.WgcBridge;

/// <summary>
/// 基于公开 Win32 SetWinEventHook(OUTOFCONTEXT | SKIPOWNPROCESS) 的零注入 STA 窗口事件监听器。
/// 双钩子：全局 EVENT_SYSTEM_FOREGROUND 守护前台抢占 + 按 PID 过滤的 EVENT_OBJECT_CREATE..NAMECHANGE 捕获场景窗口新建/显示/改名/重排/移动。
/// </summary>
internal sealed class WinEventWatcher : IDisposable
{
    private const uint WM_APP_REHOOK = 0x8001;
    private const int ObservedDispatchThrottleMs = 25;

    private readonly object _sync = new();
    private readonly ManualResetEventSlim _started = new(false);
    private readonly ManualResetEventSlim _exited = new(false);
    private NativeInterop.WinEventDelegate? _hookCallback;
    private Thread? _staThread;
    private uint _staThreadId;
    private uint _targetProcessId;
    private IntPtr _foregroundHookHandle;
    private IntPtr _objectHookHandle;
    private IntPtr _systemStateHookHandle;
    private volatile string _targetTitle;
    private IntPtr _lastObservedHwnd;
    private long _lastObservedTick;
    private long _lastObservedDispatchTick;
    private TaskCompletionSource<IntPtr>? _pendingWaiter;
    private bool _disposed;

    public event Action<IntPtr, uint>? TargetWindowObserved;

    /// <summary>前台切换至 Wallpaper Engine 窗口时立即触发（用于秒还宿主焦点与压底）。</summary>
    public event Action<IntPtr>? WeForegroundDetected;

    /// <summary>前台切换至非 WE 的外部窗口时触发（用于实时刷新最近用户前台窗口句柄）。</summary>
    public event Action<IntPtr>? ExternalForegroundChanged;

    /// <summary>最小化/还原/桌面切换/前台变更时立即唤醒宿主可见性重检。</summary>
    public event Action<uint>? HostVisibilityDirty;

    public WinEventWatcher(string targetTitle, uint targetProcessId = 0)
    {
        _targetTitle = targetTitle;
        _targetProcessId = targetProcessId;
    }

    public void UpdateTargetTitle(string targetTitle)
    {
        if (!string.IsNullOrWhiteSpace(targetTitle))
        {
            _targetTitle = targetTitle.Trim();
        }
    }

    public void UpdateTargetProcessId(uint processId)
    {
        uint tid;
        lock (_sync)
        {
            if (_disposed || _targetProcessId == processId) return;
            _targetProcessId = processId;
            tid = _staThreadId;
        }
        if (tid != 0)
        {
            NativeInterop.PostThreadMessageW(tid, WM_APP_REHOOK, IntPtr.Zero, IntPtr.Zero);
        }
    }

    public IntPtr LastObservedHwnd
    {
        get { lock (_sync) return _lastObservedHwnd; }
    }

    public long LastObservedTick
    {
        get { lock (_sync) return _lastObservedTick; }
    }

    public void Start()
    {
        lock (_sync)
        {
            if (_disposed || _staThread is not null) return;
            _staThread = new Thread(RunStaMessageLoop)
            {
                Name = "WgcWinEventSta",
                IsBackground = true
            };
            _staThread.SetApartmentState(ApartmentState.STA);
            _staThread.Start();
        }
        _started.Wait(1000);
    }

    public void ResetObservation()
    {
        lock (_sync)
        {
            _lastObservedHwnd = IntPtr.Zero;
            _lastObservedTick = 0;
        }
    }

    public async Task<IntPtr> WaitForObservedWindowAsync(int timeoutMs, CancellationToken ct)
    {
        TaskCompletionSource<IntPtr> tcs;
        lock (_sync)
        {
            if (_lastObservedHwnd != IntPtr.Zero && WindowManager.IsTrustedTargetWindow(_lastObservedHwnd, _targetTitle, requireTitleMatch: true))
            {
                return _lastObservedHwnd;
            }
            _lastObservedHwnd = IntPtr.Zero;
            _pendingWaiter = new TaskCompletionSource<IntPtr>(TaskCreationOptions.RunContinuationsAsynchronously);
            tcs = _pendingWaiter;
        }

        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeoutCts.CancelAfter(Math.Max(10, timeoutMs));
        using var reg = timeoutCts.Token.Register(() => tcs.TrySetResult(IntPtr.Zero));
        return await tcs.Task.ConfigureAwait(false);
    }

    private void UnhookAllOnStaThread()
    {
        if (_foregroundHookHandle != IntPtr.Zero)
        {
            NativeInterop.UnhookWinEvent(_foregroundHookHandle);
            _foregroundHookHandle = IntPtr.Zero;
        }
        if (_objectHookHandle != IntPtr.Zero)
        {
            NativeInterop.UnhookWinEvent(_objectHookHandle);
            _objectHookHandle = IntPtr.Zero;
        }
        if (_systemStateHookHandle != IntPtr.Zero)
        {
            NativeInterop.UnhookWinEvent(_systemStateHookHandle);
            _systemStateHookHandle = IntPtr.Zero;
        }
    }

    private void ReinstallHookOnStaThread()
    {
        UnhookAllOnStaThread();

        uint targetPid;
        lock (_sync)
        {
            if (_disposed) return;
            targetPid = _targetProcessId;
        }

        if (_hookCallback is null) return;
        const uint hookFlags = NativeInterop.WINEVENT_OUTOFCONTEXT | NativeInterop.WINEVENT_SKIPOWNPROCESS;

        // 全局前台钩子（idProcess = 0）：任何前台切换都能第一时间发现 WE 抢焦点
        _foregroundHookHandle = NativeInterop.SetWinEventHook(
            NativeInterop.EVENT_SYSTEM_FOREGROUND,
            NativeInterop.EVENT_SYSTEM_FOREGROUND,
            IntPtr.Zero,
            _hookCallback,
            0,
            0,
            hookFlags);

        // 对象钩子（按当前目标 PID 过滤；prepare_switch 时 idProcess = 0 亦由前台钩子全程守卫）
        var idProcess = targetPid > 0 ? targetPid : 0u;
        _objectHookHandle = NativeInterop.SetWinEventHook(
            NativeInterop.EVENT_OBJECT_CREATE,
            NativeInterop.EVENT_OBJECT_NAMECHANGE,
            IntPtr.Zero,
            _hookCallback,
            idProcess,
            0,
            hookFlags);

        // 全局最小化/还原与虚拟桌面/桌面切换钩子，毫秒级唤醒宿主可见性重检
        _systemStateHookHandle = NativeInterop.SetWinEventHook(
            NativeInterop.EVENT_SYSTEM_MINIMIZESTART,
            NativeInterop.EVENT_SYSTEM_DESKTOPSWITCH,
            IntPtr.Zero,
            _hookCallback,
            0,
            0,
            hookFlags);
    }

    private void RunStaMessageLoop()
    {
        var coHr = NativeInterop.CoInitializeEx(IntPtr.Zero, NativeInterop.COINIT_APARTMENTTHREADED);
        var needUninit = coHr == 0 || coHr == 1;
        _hookCallback = OnWinEvent;

        try
        {
            // 先显式强制创建 Win32 消息队列，再发布 _staThreadId，保证随后 PostThreadMessageW(WM_APP_REHOOK / WM_QUIT) 必成功
            NativeInterop.PeekMessageW(out _, IntPtr.Zero, 0, 0, NativeInterop.PM_NOREMOVE);

            var currentTid = NativeInterop.GetCurrentThreadId();
            lock (_sync)
            {
                _staThreadId = currentTid;
            }

            ReinstallHookOnStaThread();
            _started.Set();

            while (!_disposed)
            {
                var ret = NativeInterop.GetMessageW(out var msg, IntPtr.Zero, 0, 0);
                if (ret <= 0) break;
                if (msg.hwnd == IntPtr.Zero && msg.message == WM_APP_REHOOK)
                {
                    ReinstallHookOnStaThread();
                    continue;
                }
                NativeInterop.TranslateMessage(ref msg);
                NativeInterop.DispatchMessageW(ref msg);
            }
        }
        catch
        {
            _started.Set();
        }
        finally
        {
            UnhookAllOnStaThread();
            if (needUninit)
            {
                NativeInterop.CoUninitialize();
            }
            _exited.Set();
        }
    }

    private void OnWinEvent(
        IntPtr hWinEventHook,
        uint eventType,
        IntPtr hwnd,
        int idObject,
        int idChild,
        uint dwEventThread,
        uint dwmsEventTime)
    {
        if (_disposed) return;
        if (eventType == NativeInterop.EVENT_SYSTEM_DESKTOPSWITCH)
        {
            try { HostVisibilityDirty?.Invoke(eventType); } catch { }
            return;
        }
        if (hwnd == IntPtr.Zero) return;
        if (idObject != NativeInterop.OBJID_WINDOW || idChild != 0) return;
        if (eventType == NativeInterop.EVENT_SYSTEM_MINIMIZESTART
            || eventType == NativeInterop.EVENT_SYSTEM_MINIMIZEEND)
        {
            try { HostVisibilityDirty?.Invoke(eventType); } catch { }
            return;
        }
        if (eventType != NativeInterop.EVENT_SYSTEM_FOREGROUND
            && eventType != NativeInterop.EVENT_OBJECT_CREATE
            && eventType != NativeInterop.EVENT_OBJECT_SHOW
            && eventType != NativeInterop.EVENT_OBJECT_REORDER
            && eventType != NativeInterop.EVENT_OBJECT_LOCATIONCHANGE
            && eventType != NativeInterop.EVENT_OBJECT_NAMECHANGE)
        {
            return;
        }

        var title = _targetTitle;

        if (eventType == NativeInterop.EVENT_SYSTEM_FOREGROUND)
        {
            if (WindowManager.IsWallpaperEngineProcess(hwnd))
            {
                try
                {
                    WeForegroundDetected?.Invoke(hwnd);
                }
                catch
                {
                    // 回调异常不得影响 WinEvent STA 消息循环
                }
            }
            else
            {
                try
                {
                    ExternalForegroundChanged?.Invoke(hwnd);
                }
                catch
                {
                    // 回调异常不得影响 WinEvent STA 消息循环
                }
            }
            try { HostVisibilityDirty?.Invoke(eventType); } catch { }
            return;
        }

        var titleMatches = WindowManager.IsTrustedTargetWindow(hwnd, title, requireTitleMatch: true);
        if (titleMatches)
        {
            // 1-10ms 零延迟先消任务栏图标，防止闪现（仅对已验证属于 WE 且匹配当前隔离标题的窗口）
            NativeInterop.TryDeleteTaskbarTab(hwnd);

            TaskCompletionSource<IntPtr>? waiter;
            lock (_sync)
            {
                _lastObservedHwnd = hwnd;
                _lastObservedTick = Environment.TickCount64;
                waiter = _pendingWaiter;
                _pendingWaiter = null;
            }
            waiter?.TrySetResult(hwnd);

            // LOCATIONCHANGE / REORDER 由自身 SetWindowPos 高频触发，派发前做 >= 25ms 节流防自激风暴
            if ((eventType == NativeInterop.EVENT_OBJECT_LOCATIONCHANGE || eventType == NativeInterop.EVENT_OBJECT_REORDER)
                && IsDispatchThrottled())
            {
                return;
            }

            try
            {
                TargetWindowObserved?.Invoke(hwnd, eventType);
            }
            catch
            {
                // 回调异常不得影响 WinEvent STA 消息循环
            }
            return;
        }

        // CREATE 时标题尚未 SetWindowText：WPEOverlappedWallpaper 类窗口提前唤醒隐身（不写入 _lastObservedHwnd）
        if (eventType == NativeInterop.EVENT_OBJECT_CREATE && WindowManager.IsWeWindowForEarlyStealth(hwnd, title))
        {
            try
            {
                TargetWindowObserved?.Invoke(hwnd, eventType);
            }
            catch
            {
                // 回调异常不得影响 WinEvent STA 消息循环
            }
        }
    }

    private bool IsDispatchThrottled()
    {
        var now = Environment.TickCount64;
        lock (_sync)
        {
            if (now - _lastObservedDispatchTick < ObservedDispatchThrottleMs) return true;
            _lastObservedDispatchTick = now;
            return false;
        }
    }

    public void Dispose()
    {
        uint tid;
        Thread? thread;
        TaskCompletionSource<IntPtr>? waiter;
        lock (_sync)
        {
            if (_disposed) return;
            _disposed = true;
            tid = _staThreadId;
            thread = _staThread;
            waiter = _pendingWaiter;
            _pendingWaiter = null;
        }

        waiter?.TrySetResult(IntPtr.Zero);
        if (thread is not null)
        {
            try { _started.Wait(400); } catch { }
            lock (_sync) { tid = _staThreadId; }
            if (tid != 0)
            {
                for (var i = 0; i < 3; i++)
                {
                    if (NativeInterop.PostThreadMessageW(tid, NativeInterop.WM_QUIT, IntPtr.Zero, IntPtr.Zero)) break;
                    Thread.Sleep(15);
                }
            }
            var joined = false;
            try
            {
                joined = _exited.Wait(800) && thread.Join(200);
            }
            catch { }
            if (joined)
            {
                _started.Dispose();
                _exited.Dispose();
            }
            return;
        }
        _started.Dispose();
        _exited.Dispose();
    }
}
