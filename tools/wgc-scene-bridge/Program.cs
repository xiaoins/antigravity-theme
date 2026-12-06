using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading;
using System.Threading.Channels;
using System.Threading.Tasks;
using static ObsidianPrism.WgcBridge.BridgeProcessHelpers;

namespace ObsidianPrism.WgcBridge;

/// <summary>
/// Obsidian Prism 常驻零遮挡 WGC 实时采集桥主入口。
/// 全程保持 ffmpeg / LocalWebSocketServer 不断流，支持热切重绑、温热待命、真暂停省电与动态帧率节流。
/// </summary>
internal static class Program
{
    public static async Task<int> Main(string[] args)
    {
        if (!BridgeOptions.TryParse(args, out var opts, out var parseErr))
        {
            EmitJson(new { @event = "error", code = "INVALID_ARGS", message = parseErr });
            return 2;
        }

        NativeInterop.timeBeginPeriod(1);
        using var cts = new CancellationTokenSource();
        using var sigInt = PosixSignalRegistration.Create(PosixSignal.SIGINT, ctx =>
        {
            ctx.Cancel = true;
            cts.Cancel();
        });
        using var sigTerm = PosixSignalRegistration.Create(PosixSignal.SIGTERM, ctx =>
        {
            ctx.Cancel = true;
            cts.Cancel();
        });
        Console.CancelKeyPress += (_, e) =>
        {
            e.Cancel = true;
            cts.Cancel();
        };

        if (opts.ParentPid > 0)
        {
            StartParentWatchdog(opts.ParentPid, cts);
        }

        var activeWindowTitle = opts.WindowTitle;
        var activeWorkshopId = string.Empty;
        var activePreviewUrl = string.Empty;
        var windowManager = new WindowManager(opts.Width, opts.Height, opts.HostProcessName, opts.ParentPid);
        using var visibilitySignal = new AutoResetEvent(false);
        using var winEventWatcher = new WinEventWatcher(activeWindowTitle);
        winEventWatcher.HostVisibilityDirty += _ =>
        {
            windowManager.InvalidateHostVisibilityCache();
            try { visibilitySignal.Set(); } catch { }
        };
        winEventWatcher.Start();

        var ctrlState = new BridgeControlState(opts.Fps);
        var startupDone = 0;
        BindWinEventStealthHandlers(
            winEventWatcher,
            windowManager,
            () => Volatile.Read(ref activeWindowTitle),
            () => Volatile.Read(ref startupDone) == 0 || ctrlState.IsSwitching);

        // 启动时先快照宿主前台窗口，供 WE 抢焦点时秒还焦点与最小化检测
        windowManager.CaptureHostForegroundWindow();
        // 先通知 Node 端 WinEventWatcher 已就绪再开 WE 窗，确保 CreateWindow 第 1ms 即被 DeleteTab 压底
        EmitJson(new { @event = "listening", windowTitle = activeWindowTitle });
        Console.Error.WriteLine($"[wgc-diag] listening title={activeWindowTitle} size=({opts.Width}x{opts.Height}) fps={opts.Fps} capture={opts.CaptureMode} enc={opts.Encoder}");

        var hwnd = await windowManager.WaitForTargetWindowAsync(activeWindowTitle, opts.WaitWindowMs, cts.Token, winEventWatcher)
            .ConfigureAwait(false);

        if (hwnd == IntPtr.Zero || !WindowManager.IsTrustedTargetWindow(hwnd, activeWindowTitle, requireTitleMatch: true))
        {
            EmitJson(new { @event = "error", code = "WINDOW_NOT_FOUND", message = $"Timed out waiting for window \"{activeWindowTitle}\"" });
            try { NativeInterop.timeEndPeriod(1); } catch { }
            return 1;
        }

        using ICaptureSource capturer = new CaptureSourceRouter(opts.CaptureMode, opts.Width, opts.Height);
        capturer.SetTargetFps(ctrlState.MaxFps);
        using var frameSignal = new AutoResetEvent(false);
        capturer.FrameReady += _ => { try { frameSignal.Set(); } catch { } };
        using IVideoStreamEncoder encoder = VideoStreamEncoderFactory.Create(capturer, opts.FfmpegPath, opts.Encoder, opts.Width, opts.Height, ctrlState.MaxFps);
        var bakeRecorder = new BakeRecorder(opts.FfmpegPath, opts.Encoder, opts.Width, opts.Height, capturer, opts.BakeDir);
        using var controlGate = new SemaphoreSlim(1, 1);
        var controlChannel = Channel.CreateUnbounded<(string Type, long Seq, string WorkshopId, string PreviewUrl, string WindowTitle, string Reason, long CmdGen, long RebindGen, bool HostAuto)>(
            new UnboundedChannelOptions { SingleReader = true, SingleWriter = false });
        var flushBuffer = new byte[opts.Width * opts.Height * 4];
        var flushLock = new object();
        long lastEncodedSeq = 0;
        var pendingStreamingReportAfterWake = 0;
        var targetClosedNotified = 0;
        var rebindCancelLock = new object();
        CancellationTokenSource? activeRebindCts = null;
        LocalWebSocketServer? wsServer = null;

        void NotifyTargetClosed(string reason)
        {
            if (Interlocked.Exchange(ref targetClosedNotified, 1) != 0) return;
            var curWid = Volatile.Read(ref activeWorkshopId);
            var wePid = windowManager.TargetPid;
            try { wsServer?.BroadcastControlTextJson(JsonSerializer.Serialize(new { type = "target_closed", reason, workshopId = curWid, wePid })); } catch { }
            EmitJson(new { @event = "target_closed", reason, workshopId = curWid, wePid });
            try { cts.Cancel(); } catch { }
        }

        void BroadcastState(string status, long seq = 0, string? widOverride = null, IntPtr? boundHwnd = null, bool? sameHwnd = null)
        {
            wsServer?.BroadcastControlTextJson(JsonSerializer.Serialize(new
            {
                type = "scene_state",
                workshopId = widOverride ?? Volatile.Read(ref activeWorkshopId),
                status,
                switchSeq = seq > 0 ? seq : ctrlState.CurrentSwitchSeq,
                hwnd = boundHwnd.HasValue ? $"0x{boundHwnd.Value.ToInt64():X8}" : null,
                sameHwnd
            }));
        }

        void EmitSwitchAck(bool ok, long seq, string wid, string preview, IntPtr? boundHwnd = null, bool? sameHwnd = null, string? error = null)
        {
            var hwndHex = boundHwnd.HasValue ? $"0x{boundHwnd.Value.ToInt64():X8}" : null;
            var wePid = windowManager.TargetPid;
            var payload = new { type = "scene_switched", ok, workshopId = wid, switchSeq = seq, previewUrl = preview, hwnd = hwndHex, sameHwnd, wePid, error };
            wsServer?.BroadcastControlTextJson(JsonSerializer.Serialize(payload));
            EmitJson(new { @event = "scene_switched", ok, workshopId = wid, switchSeq = seq, previewUrl = preview, hwnd = hwndHex, sameHwnd, wePid, error });
        }

        Task<long> FlushAfterWakeAsync(long prevFrameCounter, CancellationToken ct) =>
            FlushEncoderAfterWakeAsync(capturer, encoder, flushBuffer, flushLock, prevFrameCounter, ct);

        void ApplyBackendPlacement()
        {
            // PrintWindow 后端无系统黄框：窗口立即进入完全离屏模式 (-w-128, -h-128)，0 像素覆盖任何显示器
            if (!string.Equals(capturer.BackendName, "printwindow-renderfull", StringComparison.Ordinal)) return;
            windowManager.SetOffscreenMode(true);
            if (windowManager.IsTargetValid())
            {
                windowManager.ApplyPostCaptureStealth(windowManager.MainHwnd, Volatile.Read(ref activeWindowTitle));
            }
        }

        async Task PerformRebindAsync(string reqTitle, long seq, string widSnapshot, string previewSnapshot, long rebindGenSnapshot)
        {
            CancellationTokenSource linkedCts;
            lock (rebindCancelLock)
            {
                activeRebindCts?.Dispose();
                activeRebindCts = CancellationTokenSource.CreateLinkedTokenSource(cts.Token);
                linkedCts = activeRebindCts;
            }
            var opCt = linkedCts.Token;

            await controlGate.WaitAsync(cts.Token).ConfigureAwait(false);
            try
            {
                windowManager.CaptureHostForegroundWindow();
                var targetTitle = !string.IsNullOrWhiteSpace(reqTitle) ? reqTitle.Trim() : Volatile.Read(ref activeWindowTitle);
                var targetWid = !string.IsNullOrWhiteSpace(widSnapshot) ? widSnapshot : Volatile.Read(ref activeWorkshopId);
                var targetPreview = !string.IsNullOrWhiteSpace(previewSnapshot) ? previewSnapshot : Volatile.Read(ref activePreviewUrl);
                var effectiveSeq = seq > 0 ? seq : ctrlState.CurrentSwitchSeq;

                if (opCt.IsCancellationRequested || ctrlState.RebindGen > rebindGenSnapshot)
                {
                    EmitSwitchAck(false, effectiveSeq, targetWid, targetPreview, error: "SWITCH_SUPERSEDED");
                    return;
                }

                if (!string.IsNullOrWhiteSpace(reqTitle))
                {
                    Volatile.Write(ref activeWindowTitle, targetTitle);
                    winEventWatcher.UpdateTargetTitle(targetTitle);
                }
                Volatile.Write(ref activeWorkshopId, targetWid);
                Volatile.Write(ref activePreviewUrl, targetPreview);
                effectiveSeq = ctrlState.CommitSwitchSeq(seq, targetWid);

                var prevCounter = capturer.FrameCounter;
                var prevHwnd = capturer.CurrentHwnd;

                var resolvedHwnd = await windowManager.WaitForTargetWindowAsync(
                    targetTitle,
                    3500,
                    opCt,
                    winEventWatcher).ConfigureAwait(false);

                if (resolvedHwnd == IntPtr.Zero && prevHwnd != IntPtr.Zero && WindowManager.IsTrustedTargetWindow(prevHwnd, targetTitle, requireTitleMatch: true))
                {
                    resolvedHwnd = prevHwnd;
                }

                if (opCt.IsCancellationRequested || ctrlState.RebindGen > rebindGenSnapshot)
                {
                    EmitSwitchAck(false, effectiveSeq, targetWid, targetPreview, error: "SWITCH_SUPERSEDED");
                    return;
                }

                if (resolvedHwnd == IntPtr.Zero || !WindowManager.IsTrustedTargetWindow(resolvedHwnd, targetTitle, requireTitleMatch: true))
                {
                    ctrlState.ClearSwitching();
                    EmitSwitchAck(false, effectiveSeq, targetWid, targetPreview, error: "WINDOW_NOT_FOUND");
                    return;
                }

                var sameHwnd = resolvedHwnd == prevHwnd && prevHwnd != IntPtr.Zero;
                windowManager.BindWindow(resolvedHwnd);
                winEventWatcher.UpdateTargetProcessId(windowManager.TargetPid > 0 ? (uint)windowManager.TargetPid : 0u);
                windowManager.EnsureReadyForCapture(resolvedHwnd, targetTitle);

                if (sameHwnd)
                {
                    capturer.ResetFrameState();
                    windowManager.RefreshRenderChild();
                    windowManager.ApplyPreCaptureStealth(resolvedHwnd, targetTitle);
                    if (capturer.IsPaused)
                    {
                        capturer.ResumeCapture(resolvedHwnd);
                    }
                    windowManager.ApplyPostCaptureStealth(resolvedHwnd, targetTitle);
                }
                else
                {
                    windowManager.ApplyPreCaptureStealth(resolvedHwnd, targetTitle);
                    capturer.Rebind(resolvedHwnd);
                    windowManager.ApplyPostCaptureStealth(resolvedHwnd, targetTitle);
                }

                ApplyBackendPlacement();

                ctrlState.CompleteRebind(out var restoredFps);
                if (restoredFps > 0)
                {
                    capturer.SetTargetFps(restoredFps);
                    encoder.UpdateTargetFps(restoredFps);
                }
                try { visibilitySignal.Set(); } catch { }

                var rebindEncodedSeq = await FlushAfterWakeAsync(prevCounter, opCt).ConfigureAwait(false);
                if (rebindEncodedSeq > Volatile.Read(ref lastEncodedSeq))
                {
                    Volatile.Write(ref lastEncodedSeq, rebindEncodedSeq);
                }
                Volatile.Write(ref pendingStreamingReportAfterWake, 0);

                BroadcastState("streaming", effectiveSeq, targetWid, resolvedHwnd, sameHwnd);
                EmitSwitchAck(true, effectiveSeq, targetWid, targetPreview, resolvedHwnd, sameHwnd);
            }
            catch (OperationCanceledException)
            {
                if (!cts.IsCancellationRequested)
                {
                    ctrlState.ClearSwitching();
                    var effectiveSeq = seq > 0 ? seq : ctrlState.CurrentSwitchSeq;
                    EmitSwitchAck(false, effectiveSeq, widSnapshot, previewSnapshot, error: "SWITCH_CANCELLED");
                }
            }
            catch (Exception ex)
            {
                ctrlState.ClearSwitching();
                var effectiveSeq = seq > 0 ? seq : ctrlState.CurrentSwitchSeq;
                EmitSwitchAck(false, effectiveSeq, widSnapshot, previewSnapshot, error: ex.Message);
            }
            finally
            {
                controlGate.Release();
                lock (rebindCancelLock)
                {
                    if (ReferenceEquals(activeRebindCts, linkedCts))
                    {
                        activeRebindCts = null;
                    }
                    linkedCts.Dispose();
                }
            }
        }

        async Task ResumeCaptureLockedAsync()
        {
            try
            {
                if (ctrlState.IsInactive) return;
                windowManager.CaptureHostForegroundWindow();
                var prevCounter = capturer.FrameCounter;
                var curTitle = Volatile.Read(ref activeWindowTitle);
                var curWid = Volatile.Read(ref activeWorkshopId);
                var curSeq = ctrlState.CurrentSwitchSeq;
                var targetHwnd = windowManager.IsTargetValid() && WindowManager.IsTrustedTargetWindow(windowManager.MainHwnd, curTitle, requireTitleMatch: true)
                    ? windowManager.MainHwnd
                    : WindowManager.FindMatchingWindow(curTitle);
                if (targetHwnd == IntPtr.Zero
                    && capturer.CurrentHwnd != IntPtr.Zero
                    && WindowManager.IsTrustedTargetWindow(capturer.CurrentHwnd, curTitle, requireTitleMatch: true))
                {
                    targetHwnd = capturer.CurrentHwnd;
                }
                if (targetHwnd == IntPtr.Zero || !WindowManager.IsTrustedTargetWindow(targetHwnd, curTitle, requireTitleMatch: true))
                {
                    return;
                }

                windowManager.BindWindow(targetHwnd);
                winEventWatcher.UpdateTargetProcessId(windowManager.TargetPid > 0 ? (uint)windowManager.TargetPid : 0u);
                if (!windowManager.EnsureReadyForCapture(targetHwnd, curTitle))
                {
                    return;
                }
                if (ctrlState.IsInactive || Volatile.Read(ref activeWorkshopId) != curWid || ctrlState.CurrentSwitchSeq != curSeq)
                {
                    return;
                }

                windowManager.ApplyPreCaptureStealth(targetHwnd, curTitle);
                if (!capturer.ResumeCapture(targetHwnd))
                {
                    return;
                }
                windowManager.ApplyPostCaptureStealth(targetHwnd, curTitle);
                ApplyBackendPlacement();

                var encodedSeq = await FlushAfterWakeAsync(prevCounter, cts.Token).ConfigureAwait(false);
                if (encodedSeq > Volatile.Read(ref lastEncodedSeq))
                {
                    Volatile.Write(ref lastEncodedSeq, encodedSeq);
                }
                if (ctrlState.IsInactive || Volatile.Read(ref activeWorkshopId) != curWid || ctrlState.CurrentSwitchSeq != curSeq)
                {
                    Volatile.Write(ref pendingStreamingReportAfterWake, 0);
                    return;
                }

                if (encodedSeq > 0)
                {
                    Volatile.Write(ref pendingStreamingReportAfterWake, 0);
                    BroadcastState("streaming", boundHwnd: windowManager.MainHwnd);
                }
                else
                {
                    Volatile.Write(ref pendingStreamingReportAfterWake, 1);
                }
            }
            catch
            {
                // 忽略恢复瞬时异常
            }
        }

        _ = Task.Run(async () =>
        {
            try
            {
                await foreach (var cmd in controlChannel.Reader.ReadAllAsync(cts.Token).ConfigureAwait(false))
                {
                    switch (cmd.Type)
                    {
                        case "prepare_switch":
                        {
                            await controlGate.WaitAsync(cts.Token).ConfigureAwait(false);
                            try
                            {
                                windowManager.CaptureHostForegroundWindow();
                                if (!ctrlState.BeginPrepareSwitch(cmd.Seq, cmd.WorkshopId, out _)) break;
                                Volatile.Write(ref pendingStreamingReportAfterWake, 0);
                                if (!string.IsNullOrWhiteSpace(cmd.WorkshopId)) Volatile.Write(ref activeWorkshopId, cmd.WorkshopId);
                                if (!string.IsNullOrWhiteSpace(cmd.PreviewUrl)) Volatile.Write(ref activePreviewUrl, cmd.PreviewUrl);
                                if (!string.IsNullOrWhiteSpace(cmd.WindowTitle))
                                {
                                    Volatile.Write(ref activeWindowTitle, cmd.WindowTitle);
                                    winEventWatcher.UpdateTargetTitle(cmd.WindowTitle);
                                }
                                // 放宽为全局对象钩子（idProcess = 0），但前台切换始终由 EVENT_SYSTEM_FOREGROUND 全程守卫，绝非无保护空窗
                                winEventWatcher.UpdateTargetProcessId(0);
                                winEventWatcher.ResetObservation();
                                BroadcastState("switching", cmd.Seq, !string.IsNullOrWhiteSpace(cmd.WorkshopId) ? cmd.WorkshopId : null);
                            }
                            finally
                            {
                                controlGate.Release();
                            }
                            break;
                        }
                        case "rebind":
                            await PerformRebindAsync(cmd.WindowTitle, cmd.Seq, cmd.WorkshopId, cmd.PreviewUrl, cmd.RebindGen).ConfigureAwait(false);
                            break;
                        case "pause":
                        {
                            await controlGate.WaitAsync(cts.Token).ConfigureAwait(false);
                            try
                            {
                                if (ctrlState.ShouldSkipPauseOrStandby(cmd.Seq, cmd.CmdGen, cmd.WorkshopId, cmd.HostAuto, IsHostHidden(windowManager))) break;
                                Volatile.Write(ref pendingStreamingReportAfterWake, 0);
                                var broadcastPaused = ctrlState.ApplyPause(cmd.HostAuto, cmd.Reason);
                                capturer.PauseCapture();
                                if (broadcastPaused) BroadcastState("paused");
                                try { visibilitySignal.Set(); } catch { }
                            }
                            finally { controlGate.Release(); }
                            break;
                        }
                        case "resume":
                        {
                            await controlGate.WaitAsync(cts.Token).ConfigureAwait(false);
                            try
                            {
                                if (ctrlState.ShouldSkipResume(cmd.Seq, cmd.CmdGen, cmd.WorkshopId, cmd.HostAuto)) break;
                                var leftStandby = ctrlState.ApplyResume(cmd.HostAuto, out var shouldResumeCapture, out var restoredFps);
                                if (restoredFps > 0)
                                {
                                    capturer.SetTargetFps(restoredFps);
                                    encoder.UpdateTargetFps(restoredFps);
                                }
                                if (shouldResumeCapture)
                                {
                                    if (capturer.IsPaused || (windowManager.IsTargetValid() && NativeInterop.IsIconic(windowManager.MainHwnd)))
                                    {
                                        await ResumeCaptureLockedAsync().ConfigureAwait(false);
                                    }
                                }
                                else if (leftStandby && !ctrlState.IsStandby)
                                {
                                    BroadcastState("paused");
                                }
                                try { visibilitySignal.Set(); } catch { }
                            }
                            finally { controlGate.Release(); }
                            break;
                        }
                        case "standby":
                        {
                            await controlGate.WaitAsync(cts.Token).ConfigureAwait(false);
                            try
                            {
                                if (ctrlState.ShouldSkipPauseOrStandby(cmd.Seq, cmd.CmdGen, cmd.WorkshopId, cmd.HostAuto, IsHostHidden(windowManager))) break;
                                Volatile.Write(ref pendingStreamingReportAfterWake, 0);
                                ctrlState.ApplyStandby(cmd.HostAuto, cmd.Reason);
                                if (!cmd.HostAuto) bakeRecorder.CancelActiveBake();
                                capturer.PauseCapture();
                                BroadcastState("standby");
                                try { visibilitySignal.Set(); } catch { }
                            }
                            finally { controlGate.Release(); }
                            break;
                        }
                        case "throttle_pause":
                        {
                            await controlGate.WaitAsync(cts.Token).ConfigureAwait(false);
                            try
                            {
                                if (ctrlState.ShouldRunThrottlePause(cmd.CmdGen))
                                {
                                    Volatile.Write(ref pendingStreamingReportAfterWake, 0);
                                    capturer.PauseCapture();
                                    BroadcastState("paused");
                                }
                            }
                            finally { controlGate.Release(); }
                            break;
                        }
                        case "throttle_resume":
                        {
                            await controlGate.WaitAsync(cts.Token).ConfigureAwait(false);
                            try
                            {
                                if (ctrlState.ShouldRunThrottleResume() && (capturer.IsPaused || (windowManager.IsTargetValid() && NativeInterop.IsIconic(windowManager.MainHwnd))))
                                {
                                    await ResumeCaptureLockedAsync().ConfigureAwait(false);
                                    try { visibilitySignal.Set(); } catch { }
                                }
                            }
                            finally { controlGate.Release(); }
                            break;
                        }
                    }
                }
            }
            catch (OperationCanceledException) { }
        }, cts.Token);

        void HandleControlCommand(string type, JsonElement root)
        {
            switch (type)
            {
                case "prepare_switch":
                case "rebind":
                case "pause":
                case "resume":
                case "standby":
                {
                    var effectiveType = type == "pause" && TryReadBool(root, "standby") ? "standby" : type;
                    var seq = TryReadInt64(root, "switchSeq");
                    if (seq <= 0) seq = TryReadInt64(root, "sceneGen");
                    var reqWid = TryReadString(root, "workshopId").Trim();
                    var hostAuto = IsHostAutoCommand(root);
                    if (!ctrlState.TryAcceptControlCommand(effectiveType, seq, reqWid, hostAuto, out var cmdGen, out var rebindGen, out var cancelRebind)) break;
                    if (cancelRebind)
                    {
                        lock (rebindCancelLock) { try { activeRebindCts?.Cancel(); } catch { } }
                    }
                    var reqPreview = TryReadString(root, "previewUrl").Trim();
                    var reqTitle = TryReadString(root, "windowTitle").Trim();
                    var reqReason = TryReadString(root, "reason").Trim();
                    controlChannel.Writer.TryWrite((effectiveType, seq, reqWid, reqPreview, reqTitle, reqReason, cmdGen, rebindGen, hostAuto));
                    break;
                }
                case "throttle":
                {
                    var seq = TryReadInt64(root, "switchSeq");
                    if (seq <= 0) seq = TryReadInt64(root, "sceneGen");
                    var reqWid = TryReadString(root, "workshopId").Trim();
                    var nextFps = ResolveThrottleFps(root, ctrlState.MaxFps, out var isZeroPause);
                    if (!ctrlState.TryApplyThrottle(seq, reqWid, nextFps, isZeroPause, out var cmdGen, out var needPause, out var needResume)) break;
                    if (isZeroPause) Volatile.Write(ref pendingStreamingReportAfterWake, 0);
                    capturer.SetTargetFps(nextFps);
                    if (nextFps > 0) encoder.UpdateTargetFps(nextFps);
                    if (needPause)
                    {
                        controlChannel.Writer.TryWrite(("throttle_pause", seq, reqWid, string.Empty, string.Empty, string.Empty, cmdGen, 0, false));
                    }
                    else if (needResume)
                    {
                        controlChannel.Writer.TryWrite(("throttle_resume", seq, reqWid, string.Empty, string.Empty, string.Empty, cmdGen, 0, false));
                    }
                    try { visibilitySignal.Set(); } catch { }
                    break;
                }
                case "cancel_bake":
                {
                    var reqId = TryReadString(root, "requestId").Trim();
                    bakeRecorder.CancelActiveBake(reqId);
                    break;
                }
                case "shutdown":
                    bakeRecorder.CancelActiveBake();
                    controlChannel.Writer.TryComplete();
                    cts.Cancel();
                    break;
            }
        }

        StartStdinCommandLoop(HandleControlCommand, cts);

        capturer.TargetClosed += () =>
        {
            // 热切或温热待命期间旧窗口可能重建，不触发常驻桥退出
            if (ctrlState.IsSwitching || ctrlState.IsStandby) return;
            NotifyTargetClosed("capture_item_closed");
        };

        wsServer = new LocalWebSocketServer(
            opts.Port,
            opts.Token,
            opts.ControlToken,
            () => encoder.GetLatestKeyframePacket(),
            (nx, ny) => windowManager.ForwardMouseMove(nx, ny),
            HandleControlCommand,
            (outPath, durSec, requestId) =>
            {
                bakeRecorder.TryStartBake(
                    outPath,
                    durSec,
                    pct => wsServer?.BroadcastControlTextJson(JsonSerializer.Serialize(new { type = "bake_progress", pct, requestId })),
                    (ok, path, bytes, err) => wsServer?.BroadcastControlTextJson(JsonSerializer.Serialize(new
                    {
                        type = "bake_done",
                        ok,
                        outputPath = path,
                        bytes,
                        error = err,
                        requestId
                    })),
                    cts.Token,
                    requestId);
            });

        string? encoderFatal = null;
        encoder.EncoderFailed += err =>
        {
            Volatile.Write(ref encoderFatal, err);
            cts.Cancel();
        };
        encoder.AccessUnitReady += (packet, isKey) =>
        {
            wsServer.BroadcastVideoPacket(packet, isKey);
        };

        try
        {
            wsServer.Start(cts.Token);
            hwnd = await PrimeTargetCaptureAsync(hwnd, activeWindowTitle, opts.CaptureMode, windowManager, winEventWatcher, capturer, ApplyBackendPlacement, cts.Token).ConfigureAwait(false);

            var frameBuffer = new byte[opts.Width * opts.Height * 4];
            // 必须在所有捕获后端（含 auto -> PrintWindow 回退）稳定后再启动编码器，确保绑定最终 D3D11Device
            encoder.Start(cts.Token);
            long initEncodedSeq = 0;
            TryEncodeNextFrame(capturer, encoder, frameBuffer, ref initEncodedSeq);
            Volatile.Write(ref lastEncodedSeq, initEncodedSeq);
            Console.Error.WriteLine($"[wgc-diag] ready port={wsServer.BoundPort} hwnd=0x{hwnd.ToInt64():X8} wePid={windowManager.TargetPid} capture={capturer.BackendName} borderDisabled={capturer.BorderDisabled} encoder={encoder.ActiveEncoder} backend={encoder.EncoderBackend} hasRealFrame={capturer.HasRealFrame} counter={capturer.FrameCounter}");

            EmitJson(new
            {
                @event = "ready",
                port = wsServer.BoundPort,
                hwnd = $"0x{hwnd.ToInt64():X8}",
                wePid = windowManager.TargetPid,
                width = opts.Width,
                height = opts.Height,
                fps = ctrlState.TargetFps,
                encoder = encoder.ActiveEncoder,
                encoderBackend = encoder.EncoderBackend,
                captureBackend = capturer.BackendName,
                borderDisabled = capturer.BorderDisabled,
                capabilities = new[] { "switch_ack", "cancel_bake" }
            });
            BroadcastState("streaming", boundHwnd: hwnd);
            Volatile.Write(ref startupDone, 1);
            var paceSw = Stopwatch.StartNew();
            var lastEncodeMs = -1000.0;
            long invalidWindowSinceTick = 0;
            WaitHandle[] waitHandles = { frameSignal, visibilitySignal, cts.Token.WaitHandle };
            WaitHandle[] inactiveWaitHandles = { visibilitySignal, cts.Token.WaitHandle };

            while (!cts.IsCancellationRequested)
            {
                // 优先检测宿主最小化/遮挡/Cloak 与还原：即使已联动 pause/standby，也必须持续响应恢复，彻底消除恢复死锁
                if (await TryRestoreHostIfNeededAsync(
                    ctrlState,
                    windowManager,
                    controlGate,
                    ResumeCaptureLockedAsync,
                    () => BroadcastState("paused"),
                    cts.Token).ConfigureAwait(false))
                {
                    lastEncodeMs = -1000.0;
                }

                if (ctrlState.IsInactive)
                {
                    Volatile.Write(ref pendingStreamingReportAfterWake, 0);
                    invalidWindowSinceTick = 0;
                    windowManager.EnsureBackgroundAlive(isPausedOrStandby: true, Volatile.Read(ref activeWindowTitle));
                    WaitHandle.WaitAny(inactiveWaitHandles, 40);
                    lastEncodeMs = -1000.0;
                    continue;
                }

                if (await TryEnterHostHiddenStandbyAsync(ctrlState, windowManager, capturer, controlGate, () => BroadcastState("standby"), cts.Token).ConfigureAwait(false))
                {
                    Volatile.Write(ref pendingStreamingReportAfterWake, 0);
                    continue;
                }

                if (!windowManager.IsTargetValid())
                {
                    var curTitle = Volatile.Read(ref activeWindowTitle);
                    var recovered = WindowManager.FindMatchingWindow(curTitle);
                    if (recovered != IntPtr.Zero
                        && WindowManager.IsTrustedTargetWindow(recovered, curTitle, requireTitleMatch: true)
                        && WindowManager.IsReadyTargetWindow(recovered, windowManager.MainHwnd))
                    {
                        invalidWindowSinceTick = 0;
                        var curWid = Volatile.Read(ref activeWorkshopId);
                        var curPrev = Volatile.Read(ref activePreviewUrl);
                        await PerformRebindAsync(curTitle, 0, curWid, curPrev, ctrlState.RebindGen).ConfigureAwait(false);
                        continue;
                    }
                    if (!windowManager.IsTargetProcessAlive())
                    {
                        NotifyTargetClosed("target_process_exited");
                        break;
                    }
                    if (invalidWindowSinceTick == 0) invalidWindowSinceTick = Environment.TickCount64;
                    else if (Environment.TickCount64 - invalidWindowSinceTick > 1500)
                    {
                        NotifyTargetClosed("window_destroyed");
                        break;
                    }
                    await Task.Delay(50, cts.Token).ConfigureAwait(false);
                    continue;
                }
                invalidWindowSinceTick = 0;

                var isHostMinPaused = ctrlState.IsHostMinimizedPaused;
                windowManager.EnsureBackgroundAlive(isHostMinPaused, Volatile.Read(ref activeWindowTitle));

                if (!isHostMinPaused && !ctrlState.IsInactive && (NativeInterop.IsIconic(windowManager.MainHwnd) || capturer.IsPaused))
                {
                    await controlGate.WaitAsync(cts.Token).ConfigureAwait(false);
                    try
                    {
                        if (!ctrlState.IsInactive && !IsHostHidden(windowManager) && windowManager.IsTargetValid()
                            && (NativeInterop.IsIconic(windowManager.MainHwnd) || capturer.IsPaused))
                        {
                            await ResumeCaptureLockedAsync().ConfigureAwait(false);
                        }
                    }
                    finally { controlGate.Release(); }
                    lastEncodeMs = -1000.0;
                    WaitHandle.WaitAny(waitHandles, 25);
                    continue;
                }

                // WGC 3s 无新帧自动平滑降级 PrintWindow 离屏，窗口立即推到 (-w-128, -h-128)
                if (!isHostMinPaused
                    && opts.CaptureMode == "auto"
                    && capturer.BackendName.StartsWith("wgc", StringComparison.Ordinal)
                    && capturer is CaptureSourceRouter stallRouter
                    && (!capturer.HasRealFrame || stallRouter.IsWgcStalled(3000)))
                {
                    Console.Error.WriteLine("[wgc-diag] wgc_stalled switching=printwindow-renderfull");
                    if (stallRouter.TryUsePrintWindowFallback(windowManager.MainHwnd))
                    {
                        // 新后端 FrameCounter 从 0 重新计数，必须清零编码帧序，避免 CPU 回退路径因 seq 回退而断流
                        Volatile.Write(ref lastEncodedSeq, 0);
                        ApplyBackendPlacement();
                    }
                }

                var curFps = Math.Clamp(ctrlState.TargetFps, 1, ctrlState.MaxFps);
                var intervalMs = 1000.0 / curFps;
                var minIntervalMs = Math.Max(1.0, intervalMs - 4.0);
                var nowMs = paceSw.Elapsed.TotalMilliseconds;
                if (!isHostMinPaused && !ctrlState.IsInactive && !capturer.IsPaused && nowMs - lastEncodeMs >= minIntervalMs)
                {
                    var seqSnapshot = Volatile.Read(ref lastEncodedSeq);
                    if (TryEncodeNextFrame(capturer, encoder, frameBuffer, ref seqSnapshot))
                    {
                        Volatile.Write(ref lastEncodedSeq, seqSnapshot);
                        lastEncodeMs = (nowMs - lastEncodeMs < intervalMs * 1.5) ? Math.Min(nowMs, lastEncodeMs + intervalMs) : nowMs;
                        if (!ctrlState.IsInactive && Interlocked.CompareExchange(ref pendingStreamingReportAfterWake, 0, 1) == 1)
                        {
                            BroadcastState("streaming", boundHwnd: windowManager.MainHwnd);
                        }
                    }
                }

                var waitBudgetMs = Math.Clamp((int)Math.Ceiling(intervalMs), 4, 80);
                WaitHandle.WaitAny(waitHandles, waitBudgetMs);
            }
        }
        catch (OperationCanceledException)
        {
            var fatalErr = Volatile.Read(ref encoderFatal);
            if (!string.IsNullOrEmpty(fatalErr))
            {
                EmitJson(new { @event = "error", code = "ENCODER_FAILED", message = fatalErr });
                return 1;
            }
        }
        catch (Exception ex)
        {
            EmitJson(new { @event = "error", code = "BRIDGE_FAILED", message = ex.Message });
            return 1;
        }
        finally
        {
            windowManager.CloseTargetWindowGracefully();
            wsServer?.Dispose();
            try { NativeInterop.timeEndPeriod(1); } catch { }
        }

        return 0;
    }
}
