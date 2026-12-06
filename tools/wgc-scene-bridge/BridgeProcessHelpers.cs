using System;
using System.Diagnostics;
using System.IO;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace ObsidianPrism.WgcBridge;

/// <summary>
/// 父进程看门狗、stdin JSON 控制循环与结构化输出辅助（从 Program.cs 拆分以守住单文件行数与体积预算）。
/// </summary>
internal static class BridgeProcessHelpers
{
    public static void StartParentWatchdog(int parentPid, CancellationTokenSource cts)
    {
        _ = Task.Run(async () =>
        {
            while (!cts.IsCancellationRequested)
            {
                try
                {
                    using var proc = Process.GetProcessById(parentPid);
                    if (proc.HasExited) { cts.Cancel(); break; }
                }
                catch { cts.Cancel(); break; }
                try { await Task.Delay(500, cts.Token).ConfigureAwait(false); }
                catch (OperationCanceledException) { break; }
            }
        }, cts.Token);
    }

    public static void StartStdinCommandLoop(Action<string, JsonElement> onCommand, CancellationTokenSource cts)
    {
        if (!Console.IsInputRedirected) return;
        _ = Task.Run(async () =>
        {
            var startTick = Environment.TickCount64;
            try
            {
                using var reader = new StreamReader(Console.OpenStandardInput());
                while (!cts.IsCancellationRequested)
                {
                    var line = await reader.ReadLineAsync(cts.Token).ConfigureAwait(false);
                    if (line is null)
                    {
                        // 若启动 <150ms 即 EOF（如父进程 stdio: 'ignore' 指向 NUL），不误杀；否则视为父管道断开
                        if (Environment.TickCount64 - startTick > 150)
                        {
                            cts.Cancel();
                        }
                        break;
                    }

                    var trimmed = line.Trim();
                    if (trimmed.Length == 0) continue;

                    if (trimmed.StartsWith('{'))
                    {
                        try
                        {
                            using var doc = JsonDocument.Parse(trimmed);
                            var root = doc.RootElement;
                            if (root.TryGetProperty("type", out var typeProp))
                            {
                                var cmdType = typeProp.GetString();
                                if (!string.IsNullOrWhiteSpace(cmdType))
                                {
                                    onCommand(cmdType, root.Clone());
                                    if (string.Equals(cmdType, "shutdown", StringComparison.Ordinal)) break;
                                    continue;
                                }
                            }
                        }
                        catch
                        {
                            // 畸形 JSON 回退纯文本检测
                        }
                    }

                    if (trimmed.Contains("shutdown", StringComparison.OrdinalIgnoreCase))
                    {
                        cts.Cancel();
                        break;
                    }
                }
            }
            catch
            {
                // 忽略流关闭异常
            }
        }, cts.Token);
    }

    public static string TryReadString(JsonElement root, string propName) =>
        root.ValueKind == JsonValueKind.Object && root.TryGetProperty(propName, out var prop) && prop.ValueKind == JsonValueKind.String
            ? (prop.GetString() ?? string.Empty)
            : string.Empty;

    public static bool TryReadNullableInt32(JsonElement root, string propName, out int value)
    {
        value = 0;
        return root.ValueKind == JsonValueKind.Object
            && root.TryGetProperty(propName, out var prop)
            && prop.ValueKind == JsonValueKind.Number
            && prop.TryGetInt32(out value);
    }

    public static bool TryReadBool(JsonElement root, string propName) =>
        root.ValueKind == JsonValueKind.Object && root.TryGetProperty(propName, out var prop) && prop.ValueKind == JsonValueKind.True;

    public static bool TryReadFalse(JsonElement root, string propName) =>
        root.ValueKind == JsonValueKind.Object && root.TryGetProperty(propName, out var prop) && prop.ValueKind == JsonValueKind.False;

    public static int ResolveThrottleFps(JsonElement root, int maxBridgeFps, out bool isZeroPause)
    {
        var safeMax = Math.Clamp(maxBridgeFps, 1, 120);
        var explicitUnthrottled = TryReadFalse(root, "throttled");
        if (!TryReadNullableInt32(root, "fps", out var reqFps) || reqFps < 0)
        {
            isZeroPause = false;
            return safeMax;
        }
        if (reqFps == 0)
        {
            if (explicitUnthrottled)
            {
                isZeroPause = false;
                return safeMax;
            }
            isZeroPause = true;
            return 0;
        }
        isZeroPause = false;
        return Math.Clamp(reqFps, 1, safeMax);
    }

    public static long TryReadInt64(JsonElement root, string propName) =>
        root.ValueKind == JsonValueKind.Object && root.TryGetProperty(propName, out var prop) && prop.ValueKind == JsonValueKind.Number && prop.TryGetInt64(out var n) ? n : 0;

    public static bool IsHostAutoCommand(JsonElement root)
    {
        if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty("hostAuto", out var hostAutoProp))
        {
            if (hostAutoProp.ValueKind == JsonValueKind.True) return true;
            if (hostAutoProp.ValueKind == JsonValueKind.False) return false;
        }
        var reason = TryReadString(root, "reason").Trim();
        return reason.StartsWith("host_", StringComparison.OrdinalIgnoreCase)
            || reason.StartsWith("host-", StringComparison.OrdinalIgnoreCase);
    }

    public static void EmitJson(object payload) { Console.Out.WriteLine(JsonSerializer.Serialize(payload)); Console.Out.Flush(); }

    public static bool IsHostHidden(WindowManager windowManager) => windowManager.IsHostMinimized();

    public static bool TryEncodeNextFrame(
        ICaptureSource capturer,
        IVideoStreamEncoder encoder,
        byte[] frameBuffer,
        ref long lastEncodedSeq)
    {
        if (encoder.TryEncodeFromSource(capturer, lastEncodedSeq))
        {
            lastEncodedSeq = capturer.FrameCounter;
            return true;
        }
        var curSeq = capturer.FrameCounter;
        if (curSeq > lastEncodedSeq && capturer.TryCopyLatestFrame(frameBuffer))
        {
            encoder.TryWriteFrame(frameBuffer);
            lastEncodedSeq = curSeq;
            return true;
        }
        return false;
    }

    public static async Task<bool> TryRestoreHostIfNeededAsync(
        BridgeControlState ctrlState,
        WindowManager windowManager,
        SemaphoreSlim controlGate,
        Func<Task> resumeCaptureLockedAsync,
        Action onStandbyExitedWhilePaused,
        CancellationToken ct)
    {
        var hostHiddenNow = !ctrlState.IsSwitching && IsHostHidden(windowManager);
        if (!ctrlState.IsHostAutoPaused || ctrlState.IsSwitching || hostHiddenNow) return false;

        await controlGate.WaitAsync(ct).ConfigureAwait(false);
        long restoreSeq = 0;
        var exited = false;
        try
        {
            exited = ctrlState.TryExitHostMinimize(IsHostHidden(windowManager), out var shouldResumeCapture, out var leftStandby, out restoreSeq);
            if (exited)
            {
                if (shouldResumeCapture)
                {
                    await resumeCaptureLockedAsync().ConfigureAwait(false);
                }
                else if (leftStandby && !ctrlState.IsStandby)
                {
                    onStandbyExitedWhilePaused();
                }
            }
        }
        finally
        {
            controlGate.Release();
        }
        if (exited)
        {
            EmitJson(new { @event = "host_visibility", minimized = false, hidden = false, reason = "host_restored", controlSeq = restoreSeq });
        }
        return exited;
    }

    public static async Task<bool> TryEnterHostHiddenStandbyAsync(
        BridgeControlState ctrlState,
        WindowManager windowManager,
        ICaptureSource capturer,
        SemaphoreSlim controlGate,
        Action broadcastStandby,
        CancellationToken ct)
    {
        if (ctrlState.IsSwitching || ctrlState.IsHostMinimizedPaused || !IsHostHidden(windowManager)) return false;

        await controlGate.WaitAsync(ct).ConfigureAwait(false);
        long minSeq = 0;
        var entered = false;
        try
        {
            entered = ctrlState.TryEnterHostMinimizeStandby(IsHostHidden(windowManager), out minSeq);
            if (entered)
            {
                capturer.PauseCapture();
                broadcastStandby();
            }
        }
        finally
        {
            controlGate.Release();
        }
        if (entered)
        {
            EmitJson(new { @event = "host_visibility", minimized = true, hidden = true, standby = true, reason = windowManager.LastHostHiddenReason, controlSeq = minSeq });
        }
        return entered;
    }

    public static async Task<long> FlushEncoderAfterWakeAsync(
        ICaptureSource capturer,
        IVideoStreamEncoder encoder,
        byte[] flushBuffer,
        object flushLock,
        long prevFrameCounter,
        CancellationToken ct)
    {
        var waitSw = Stopwatch.StartNew();
        while (!ct.IsCancellationRequested && (!capturer.HasRealFrame || capturer.FrameCounter <= prevFrameCounter) && waitSw.ElapsedMilliseconds < 600)
        {
            await Task.Delay(12, ct).ConfigureAwait(false);
        }

        if (ct.IsCancellationRequested || !capturer.HasRealFrame || capturer.FrameCounter <= prevFrameCounter)
        {
            return 0;
        }

        lock (flushLock)
        {
            if (encoder.TryEncodeFromSource(capturer, prevFrameCounter))
            {
                return capturer.FrameCounter;
            }
            var curSeq = capturer.FrameCounter;
            if (curSeq > prevFrameCounter && capturer.TryCopyLatestFrame(flushBuffer) && encoder.TryWriteFrame(flushBuffer))
            {
                return curSeq;
            }
            return 0;
        }
    }

    public static void BindWinEventStealthHandlers(
        WinEventWatcher watcher,
        WindowManager windowManager,
        Func<string> getActiveTitle,
        Func<bool> isStartupOrSwitching)
    {
        watcher.TargetWindowObserved += (observedHwnd, eventType) =>
        {
            try
            {
                var expectedTitle = getActiveTitle();
                var trusted = WindowManager.IsTrustedTargetWindow(observedHwnd, expectedTitle, requireTitleMatch: true);
                var allowOverlapped = isStartupOrSwitching();
                var earlyCreate = eventType == NativeInterop.EVENT_OBJECT_CREATE
                    && WindowManager.IsWeWindowForEarlyStealth(observedHwnd, expectedTitle);
                if (!trusted && !earlyCreate) return;
                if (earlyCreate && !trusted && !allowOverlapped) return;

                if (eventType == NativeInterop.EVENT_OBJECT_CREATE
                    || eventType == NativeInterop.EVENT_OBJECT_SHOW
                    || eventType == NativeInterop.EVENT_OBJECT_NAMECHANGE
                    || eventType == NativeInterop.EVENT_OBJECT_REORDER
                    || eventType == NativeInterop.EVENT_OBJECT_LOCATIONCHANGE)
                {
                    windowManager.ApplyPreCaptureStealth(observedHwnd, expectedTitle);
                    windowManager.RestoreHostForegroundIfNeeded(default, expectedTitle, allowOverlapped);
                }
            }
            catch { }
        };

        watcher.WeForegroundDetected += fgHwnd =>
        {
            try
            {
                var expectedTitle = getActiveTitle();
                var allowOverlapped = isStartupOrSwitching();
                if (!windowManager.IsCapturedOrSceneWindow(fgHwnd, expectedTitle, allowOverlapped))
                {
                    windowManager.UpdateExternalForegroundWindow(fgHwnd, expectedTitle, allowOverlapped);
                    return;
                }

                windowManager.PinToBottomNoMove(windowManager.MainHwnd);
                if (fgHwnd != windowManager.MainHwnd) windowManager.PinToBottomNoMove(fgHwnd);
                windowManager.RestoreHostForegroundIfNeeded(fgHwnd, expectedTitle, allowOverlapped);
            }
            catch { }
        };

        watcher.ExternalForegroundChanged += fgHwnd =>
        {
            try
            {
                windowManager.UpdateExternalForegroundWindow(fgHwnd, getActiveTitle(), isStartupOrSwitching());
            }
            catch { }
        };
    }

    public static async Task<IntPtr> PrimeTargetCaptureAsync(
        IntPtr hwnd,
        string activeWindowTitle,
        string captureMode,
        WindowManager windowManager,
        WinEventWatcher winEventWatcher,
        ICaptureSource capturer,
        Action applyBackendPlacement,
        CancellationToken ct)
    {
        // 两段式零闪隐身锁：捕获前先 DeleteTab + 无激活/穿透 + 虚拟屏边缘 1px 交集置底
        windowManager.BindWindow(hwnd);
        winEventWatcher.UpdateTargetProcessId(windowManager.TargetPid > 0 ? (uint)windowManager.TargetPid : 0u);
        windowManager.ApplyPreCaptureStealth(hwnd, activeWindowTitle);
        capturer.Start(hwnd);
        if (captureMode == "auto" && !capturer.BorderDisabled && capturer is CaptureSourceRouter borderRouter)
        {
            borderRouter.TryUsePrintWindowFallback(hwnd);
        }
        windowManager.ApplyPostCaptureStealth(hwnd, activeWindowTitle);
        applyBackendPlacement();

        var primeSw = Stopwatch.StartNew();
        while (!ct.IsCancellationRequested && !capturer.HasRealFrame && primeSw.ElapsedMilliseconds < 2000)
        {
            await Task.Delay(20, ct).ConfigureAwait(false);
        }

        // 冷启动首帧 0 帧自愈：最多执行 2 次间隔 400ms 的 Rebind 重选有效窗口（>= 64x64）
        for (var rebindAttempt = 0; rebindAttempt < 2 && !capturer.HasRealFrame && !ct.IsCancellationRequested; rebindAttempt++)
        {
            await Task.Delay(400, ct).ConfigureAwait(false);
            var candidate = WindowManager.FindMatchingWindow(activeWindowTitle);
            var nextHwnd = candidate != IntPtr.Zero
                && WindowManager.IsTrustedTargetWindow(candidate, activeWindowTitle, requireTitleMatch: true)
                && WindowManager.IsReadyTargetWindow(candidate)
                ? candidate
                : hwnd;
            if (nextHwnd != IntPtr.Zero && WindowManager.IsReadyTargetWindow(nextHwnd))
            {
                hwnd = nextHwnd;
                windowManager.BindWindow(hwnd);
                winEventWatcher.UpdateTargetProcessId(windowManager.TargetPid > 0 ? (uint)windowManager.TargetPid : 0u);
                windowManager.ApplyPreCaptureStealth(hwnd, activeWindowTitle);
                capturer.Rebind(hwnd);
                windowManager.ApplyPostCaptureStealth(hwnd, activeWindowTitle);
                applyBackendPlacement();
                var retrySw = Stopwatch.StartNew();
                while (!ct.IsCancellationRequested && !capturer.HasRealFrame && retrySw.ElapsedMilliseconds < 1200)
                {
                    await Task.Delay(20, ct).ConfigureAwait(false);
                }
            }
        }

        if (!capturer.HasRealFrame && capturer is CaptureSourceRouter router)
        {
            router.TryUsePrintWindowFallback(hwnd);
            applyBackendPlacement();
            var fallbackSw = Stopwatch.StartNew();
            while (!ct.IsCancellationRequested && !capturer.HasRealFrame && fallbackSw.ElapsedMilliseconds < 500)
            {
                await Task.Delay(20, ct).ConfigureAwait(false);
            }
        }
        return hwnd;
    }
}
