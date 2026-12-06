using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace ObsidianPrism.WgcBridge;

/// <summary>
/// 宿主前台窗口与最小化/遮挡锚点追踪器：
/// 支持 --parent-pid 进程树精准归属、DWMWA_CLOAKED 虚拟桌面隐身判定、Z-order 全屏遮挡检测及焦点秒还。
/// </summary>
internal sealed class HostForegroundTracker
{
    private static readonly HashSet<string> ShellOrSystemRoots = new(StringComparer.OrdinalIgnoreCase)
    {
        "explorer", "cmd", "powershell", "pwsh", "wt", "conhost",
        "services", "svchost", "wininit", "winlogon", "csrss", "smss", "system", "taskmgr",
        "obsidian-prism-watcher"
    };

    private readonly object _lock = new();
    private readonly string _configuredHostProcessName;
    private readonly int _parentPid;
    private IntPtr _hostAnchorHwnd;
    private uint _hostAnchorPid;
    private string _hostAnchorProcessName = string.Empty;
    private bool _hostAnchorLockedToHost;
    private IntPtr _lastExternalForegroundHwnd;
    private long _lastHostMinCheckTick;
    private bool _lastHostMinResult;
    private bool _visibilityDirty;
    private HashSet<uint>? _cachedHostTreePids;
    private bool _cachedHasHostTree;
    private long _lastTreeRefreshTick;
    private string _lastHiddenReason = "host_minimized";

    public string LastHiddenReason
    {
        get { lock (_lock) return _lastHiddenReason; }
    }

    public HostForegroundTracker(string? hostProcessName = null, int parentPid = 0)
    {
        var clean = (hostProcessName ?? string.Empty).Trim();
        if (clean.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) clean = clean[..^4];
        _configuredHostProcessName = clean;
        _parentPid = parentPid > 0 ? parentPid : 0;
    }

    public void InvalidateCache()
    {
        lock (_lock)
        {
            _visibilityDirty = true;
            _lastHostMinCheckTick = 0;
        }
    }

    private bool IsPreferredHostProcess(string? procName)
    {
        if (string.IsNullOrEmpty(procName)) return false;
        var clean = StripExeExt(procName);
        if (!string.IsNullOrEmpty(_configuredHostProcessName))
        {
            return string.Equals(clean, _configuredHostProcessName, StringComparison.OrdinalIgnoreCase);
        }
        return clean.Equals("Antigravity", StringComparison.OrdinalIgnoreCase)
            || clean.StartsWith("Antigravity", StringComparison.OrdinalIgnoreCase);
    }

    private static string StripExeExt(string? name)
    {
        if (string.IsNullOrEmpty(name)) return string.Empty;
        var trimmed = name.Trim();
        return trimmed.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? trimmed[..^4] : trimmed;
    }

    private HashSet<uint>? GetHostTreePids(out bool hasHostTree)
    {
        if (_parentPid <= 0)
        {
            hasHostTree = false;
            return null;
        }

        var now = Environment.TickCount64;
        lock (_lock)
        {
            var refreshInterval = _cachedHasHostTree ? 2000 : 500;
            if (_cachedHostTreePids is not null && now - _lastTreeRefreshTick < refreshInterval)
            {
                hasHostTree = _cachedHasHostTree;
                return _cachedHostTreePids;
            }
        }

        var resolved = BuildParentHostTree(_parentPid, out var foundHost);
        lock (_lock)
        {
            _cachedHostTreePids = resolved;
            _cachedHasHostTree = foundHost;
            _lastTreeRefreshTick = now;
            hasHostTree = foundHost;
            return resolved;
        }
    }

    private HashSet<uint>? BuildParentHostTree(int parentPid, out bool hasHostTree)
    {
        hasHostTree = false;
        if (parentPid <= 0) return null;

        var snap = NativeInterop.CreateToolhelp32Snapshot(NativeInterop.TH32CS_SNAPPROCESS, 0);
        if (snap == IntPtr.Zero || snap == NativeInterop.INVALID_HANDLE_VALUE) return null;

        var procMap = new Dictionary<uint, (uint ParentPid, string ExeName)>();
        var children = new Dictionary<uint, List<uint>>();
        try
        {
            var entry = new NativeInterop.PROCESSENTRY32W { dwSize = (uint)Marshal.SizeOf<NativeInterop.PROCESSENTRY32W>() };
            if (NativeInterop.Process32FirstW(snap, ref entry))
            {
                do
                {
                    var exe = StripExeExt(entry.szExeFile);
                    procMap[entry.th32ProcessID] = (entry.th32ParentProcessID, exe);
                    if (!children.TryGetValue(entry.th32ParentProcessID, out var list))
                    {
                        list = new List<uint>();
                        children[entry.th32ParentProcessID] = list;
                    }
                    list.Add(entry.th32ProcessID);
                }
                while (NativeInterop.Process32NextW(snap, ref entry));
            }
        }
        finally
        {
            NativeInterop.CloseHandle(snap);
        }

        var startPid = (uint)parentPid;
        if (!procMap.ContainsKey(startPid)) return null;

        uint hostRootPid = 0;
        var cur = startPid;
        var seenUp = new HashSet<uint>();
        for (var depth = 0; depth < 10 && cur != 0 && seenUp.Add(cur); depth++)
        {
            if (!procMap.TryGetValue(cur, out var info)) break;
            if (cur != startPid && ShellOrSystemRoots.Contains(info.ExeName)) break;
            if (IsPreferredHostProcess(info.ExeName))
            {
                hostRootPid = cur;
            }
            cur = info.ParentPid;
        }

        var root = hostRootPid != 0 ? hostRootPid : startPid;
        var result = new HashSet<uint>();
        var queue = new Queue<uint>();
        var ownPid = (uint)Environment.ProcessId;
        queue.Enqueue(root);
        while (queue.Count > 0)
        {
            var pid = queue.Dequeue();
            if (pid == 0 || !result.Add(pid)) continue;
            if (procMap.TryGetValue(pid, out var pInfo) && IsPreferredHostProcess(pInfo.ExeName) && pid != ownPid)
            {
                hasHostTree = true;
            }
            if (children.TryGetValue(pid, out var kids))
            {
                foreach (var k in kids)
                {
                    if (!result.Contains(k)) queue.Enqueue(k);
                }
            }
        }
        result.Remove(ownPid);
        if (hostRootPid != 0) hasHostTree = true;
        return result;
    }

    private static bool IsOccludedByFullscreenWindow(IntPtr anchor, uint anchorPid, HashSet<uint>? hostTreePids)
    {
        if (!NativeInterop.TryGetExtendedFrameBounds(anchor, out var hostRect)) return false;
        var hMon = NativeInterop.MonitorFromWindow(anchor, NativeInterop.MONITOR_DEFAULTTONEAREST);
        if (hMon == IntPtr.Zero) return false;
        var mi = new NativeInterop.MONITORINFO { cbSize = (uint)Marshal.SizeOf<NativeInterop.MONITORINFO>() };
        if (!NativeInterop.GetMonitorInfoW(hMon, ref mi)) return false;

        var monWork = mi.rcWork;
        var minFullW = Math.Max(64, (monWork.Right - monWork.Left) - 4);
        var minFullH = Math.Max(64, (monWork.Bottom - monWork.Top) - 4);
        var ownPid = (uint)Environment.ProcessId;
        var clsBuf = new StringBuilder(64);

        var cur = NativeInterop.GetWindow(anchor, NativeInterop.GW_HWNDPREV);
        for (var steps = 0; cur != IntPtr.Zero && steps < 512; cur = NativeInterop.GetWindow(cur, NativeInterop.GW_HWNDPREV), steps++)
        {
            if (cur == anchor) break;
            if (!NativeInterop.IsWindowVisible(cur) || NativeInterop.IsIconic(cur) || NativeInterop.IsWindowCloaked(cur)) continue;
            if (NativeInterop.GetWindowThreadProcessId(cur, out var pid) == 0 || pid == 0 || pid == ownPid) continue;
            if (anchorPid != 0 && pid == anchorPid) continue;
            if (hostTreePids is not null && hostTreePids.Contains(pid)) continue;
            if (WindowManager.IsWallpaperEngineProcess(cur)) continue;

            var exStyle = NativeInterop.GetWindowLongPtr(cur, NativeInterop.GWL_EXSTYLE).ToInt64();
            if ((exStyle & NativeInterop.WS_EX_TRANSPARENT) != 0) continue;
            if ((exStyle & NativeInterop.WS_EX_LAYERED) != 0
                && NativeInterop.GetLayeredWindowAttributes(cur, out _, out var alpha, out var lwaFlags)
                && (lwaFlags & NativeInterop.LWA_ALPHA) != 0
                && alpha < 245)
            {
                continue;
            }

            clsBuf.Clear();
            var clsLen = NativeInterop.GetClassNameW(cur, clsBuf, clsBuf.Capacity);
            if (clsLen > 0)
            {
                var cls = clsBuf.ToString(0, clsLen);
                if (cls.Equals("Progman", StringComparison.OrdinalIgnoreCase)
                    || cls.Equals("WorkerW", StringComparison.OrdinalIgnoreCase)
                    || cls.Equals("Shell_TrayWnd", StringComparison.OrdinalIgnoreCase)
                    || cls.Equals("Shell_SecondaryTrayWnd", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }
            }

            if (!NativeInterop.TryGetExtendedFrameBounds(cur, out var curRect)) continue;
            if ((curRect.Right - curRect.Left) >= minFullW
                && (curRect.Bottom - curRect.Top) >= minFullH
                && curRect.Left <= hostRect.Left + 2
                && curRect.Top <= hostRect.Top + 2
                && curRect.Right >= hostRect.Right - 2
                && curRect.Bottom >= hostRect.Bottom - 2)
            {
                return true;
            }
        }
        return false;
    }

    private static bool EvaluateHostWindowHidden(IntPtr hwnd, uint hwndPid, HashSet<uint>? hostTreePids, out string reason)
    {
        if (!NativeInterop.IsWindowVisible(hwnd) || NativeInterop.IsIconic(hwnd))
        {
            reason = "host_minimized";
            return true;
        }
        if (NativeInterop.IsWindowCloaked(hwnd))
        {
            reason = "host_cloaked";
            return true;
        }
        if (IsOccludedByFullscreenWindow(hwnd, hwndPid, hostTreePids))
        {
            reason = "host_occluded";
            return true;
        }
        reason = string.Empty;
        return false;
    }

    private bool IsValidHostWindowCandidate(IntPtr w, HashSet<uint>? hostTreePids, bool requirePreferredProc)
    {
        if (!NativeInterop.IsWindowVisible(w) || NativeInterop.IsIconic(w) || NativeInterop.IsWindowCloaked(w)) return false;
        if (NativeInterop.GetWindowThreadProcessId(w, out var pid) == 0 || pid == 0 || (int)pid == Environment.ProcessId) return false;
        if (WindowManager.IsWallpaperEngineProcess(w)) return false;
        if (requirePreferredProc && !IsPreferredHostProcess(WindowManager.ReadProcessNameSafe(w))) return false;
        if (!NativeInterop.GetClientRect(w, out var rc) || (rc.Right - rc.Left) < 64 || (rc.Bottom - rc.Top) < 64) return false;
        return !IsOccludedByFullscreenWindow(w, pid, hostTreePids);
    }

    private IntPtr FindVisibleWindowInPids(HashSet<uint> targetPids, HashSet<uint>? treeScope, bool requirePreferredProc, bool allowHidden = false)
    {
        if (targetPids.Count == 0) return IntPtr.Zero;
        IntPtr found = IntPtr.Zero;
        NativeInterop.EnumWindows((w, _) =>
        {
            if (NativeInterop.GetWindowThreadProcessId(w, out var pid) == 0 || !targetPids.Contains(pid)) return true;
            if ((int)pid == Environment.ProcessId || WindowManager.IsWallpaperEngineProcess(w)) return true;
            if (allowHidden)
            {
                if (!NativeInterop.IsWindowVisible(w)) return true;
                if (requirePreferredProc && !IsPreferredHostProcess(WindowManager.ReadProcessNameSafe(w))) return true;
                if (NativeInterop.IsIconic(w) || (NativeInterop.GetClientRect(w, out var rc) && (rc.Right - rc.Left) >= 64 && (rc.Bottom - rc.Top) >= 64))
                {
                    found = w;
                    return false;
                }
                return true;
            }
            if (IsValidHostWindowCandidate(w, treeScope, requirePreferredProc))
            {
                found = w;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    private IntPtr FindVisibleWindowByPid(uint targetPid, HashSet<uint>? treeScope)
    {
        if (targetPid == 0) return IntPtr.Zero;
        IntPtr found = IntPtr.Zero;
        NativeInterop.EnumWindows((w, _) =>
        {
            if (NativeInterop.GetWindowThreadProcessId(w, out var pid) == 0 || pid != targetPid) return true;
            if (IsValidHostWindowCandidate(w, treeScope, requirePreferredProc: false))
            {
                found = w;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    private IntPtr FindVisibleWindowByProcessName(string procName, HashSet<uint>? treeScope)
    {
        if (string.IsNullOrEmpty(procName)) return IntPtr.Zero;
        var hostPids = new HashSet<uint>();
        try
        {
            foreach (var proc in Process.GetProcessesByName(procName))
            {
                try { hostPids.Add((uint)proc.Id); }
                finally { proc.Dispose(); }
            }
        }
        catch { }
        return FindVisibleWindowInPids(hostPids, treeScope, requirePreferredProc: false);
    }

    public void Capture(WindowManager wm)
    {
        var treePids = GetHostTreePids(out var hasHostTree);
        var fg = NativeInterop.GetForegroundWindow();
        var validFg = wm.IsValidExternalForegroundCandidate(fg, expectedTitle: null, allowOverlappedDuringSwitch: true);
        var procName = validFg ? WindowManager.ReadProcessNameSafe(fg) : string.Empty;
        uint fgPid = 0;
        if (validFg) NativeInterop.GetWindowThreadProcessId(fg, out fgPid);

        lock (_lock)
        {
            if (validFg) _lastExternalForegroundHwnd = fg;
            var fgInTree = validFg && treePids is not null && fgPid != 0 && treePids.Contains(fgPid);
            if (validFg && IsPreferredHostProcess(procName) && (!hasHostTree || fgInTree))
            {
                _hostAnchorHwnd = fg;
                _hostAnchorPid = fgPid;
                _hostAnchorProcessName = procName;
                _hostAnchorLockedToHost = true;
                _lastHostMinResult = false;
                return;
            }

            if (_hostAnchorLockedToHost && _hostAnchorHwnd != IntPtr.Zero && NativeInterop.IsWindow(_hostAnchorHwnd))
            {
                if (!hasHostTree || (treePids is not null && treePids.Contains(_hostAnchorPid))) return;
            }
        }

        if (treePids is not null)
        {
            var treeWin = FindVisibleWindowInPids(treePids, treePids, requirePreferredProc: hasHostTree);
            if (treeWin == IntPtr.Zero && hasHostTree)
            {
                treeWin = FindVisibleWindowInPids(treePids, treePids, requirePreferredProc: true, allowHidden: true);
            }
            if (treeWin != IntPtr.Zero)
            {
                NativeInterop.GetWindowThreadProcessId(treeWin, out var winPid);
                var winProc = WindowManager.ReadProcessNameSafe(treeWin);
                lock (_lock)
                {
                    _hostAnchorHwnd = treeWin;
                    _hostAnchorPid = winPid;
                    _hostAnchorProcessName = !string.IsNullOrEmpty(winProc) ? winProc : _configuredHostProcessName;
                    _hostAnchorLockedToHost = true;
                    _lastHostMinResult = false;
                }
                return;
            }
            if (hasHostTree) return;
        }

        var targetProc = !string.IsNullOrEmpty(_configuredHostProcessName) ? _configuredHostProcessName : "Antigravity";
        var hostWin = FindVisibleWindowByProcessName(targetProc, treePids);
        lock (_lock)
        {
            if (hostWin != IntPtr.Zero)
            {
                NativeInterop.GetWindowThreadProcessId(hostWin, out var winPid);
                _hostAnchorHwnd = hostWin;
                _hostAnchorPid = winPid;
                _hostAnchorProcessName = targetProc;
                _hostAnchorLockedToHost = true;
                _lastHostMinResult = false;
                return;
            }

            // 未传 --host-process 且宿主暂不可见时，仅临时记录外部窗口但不锁死（切回宿主即升级）
            if (string.IsNullOrEmpty(_configuredHostProcessName) && validFg
                && (_hostAnchorHwnd == IntPtr.Zero || !NativeInterop.IsWindow(_hostAnchorHwnd)))
            {
                _hostAnchorHwnd = fg;
                _hostAnchorPid = fgPid;
                if (!string.IsNullOrEmpty(procName)) _hostAnchorProcessName = procName;
                _hostAnchorLockedToHost = false;
            }
        }
    }

    public void UpdateExternalForeground(WindowManager wm, IntPtr hwnd, string? expectedTitle, bool allowOverlappedDuringSwitch)
    {
        if (!wm.IsValidExternalForegroundCandidate(hwnd, expectedTitle, allowOverlappedDuringSwitch)) return;

        var treePids = GetHostTreePids(out var hasHostTree);
        var procName = WindowManager.ReadProcessNameSafe(hwnd);
        NativeInterop.GetWindowThreadProcessId(hwnd, out var pid);
        var inTree = treePids is not null && pid != 0 && treePids.Contains(pid);

        lock (_lock)
        {
            _lastExternalForegroundHwnd = hwnd;
            if (IsPreferredHostProcess(procName))
            {
                if (hasHostTree && !inTree) return;
                if (!hasHostTree && _hostAnchorLockedToHost && _hostAnchorPid != 0 && pid != _hostAnchorPid
                    && _hostAnchorHwnd != IntPtr.Zero && NativeInterop.IsWindow(_hostAnchorHwnd))
                {
                    return;
                }
                _hostAnchorHwnd = hwnd;
                _hostAnchorPid = pid;
                _hostAnchorProcessName = procName;
                _hostAnchorLockedToHost = true;
                _visibilityDirty = true;
                _lastHostMinCheckTick = 0;
            }
            else if (!hasHostTree && !_hostAnchorLockedToHost && string.IsNullOrEmpty(_configuredHostProcessName)
                && !string.IsNullOrEmpty(procName) && string.Equals(procName, _hostAnchorProcessName, StringComparison.OrdinalIgnoreCase))
            {
                _hostAnchorHwnd = hwnd;
                _hostAnchorPid = pid;
                _visibilityDirty = true;
                _lastHostMinCheckTick = 0;
            }
        }
    }

    public bool IsHostMinimized()
    {
        var now = Environment.TickCount64;
        IntPtr anchor;
        uint anchorPid;
        string anchorProc;
        bool lockedToHost;
        lock (_lock)
        {
            if (!_visibilityDirty && now - _lastHostMinCheckTick < 150) return _lastHostMinResult;
            _visibilityDirty = false;
            _lastHostMinCheckTick = now;
            anchor = _hostAnchorHwnd;
            anchorPid = _hostAnchorPid;
            anchorProc = _hostAnchorProcessName;
            lockedToHost = _hostAnchorLockedToHost;
        }

        var treePids = GetHostTreePids(out var hasHostTree);
        if (!lockedToHost && !hasHostTree && !string.IsNullOrEmpty(_configuredHostProcessName))
        {
            lock (_lock) { _lastHostMinResult = false; }
            return false;
        }

        if (anchor != IntPtr.Zero && NativeInterop.IsWindow(anchor))
        {
            if (anchorPid == 0) NativeInterop.GetWindowThreadProcessId(anchor, out anchorPid);
            if (!EvaluateHostWindowHidden(anchor, anchorPid, treePids, out var hiddenReason))
            {
                lock (_lock) { _lastHostMinResult = false; }
                return false;
            }

            IntPtr activeSibling = IntPtr.Zero;
            if (hasHostTree && treePids is not null)
            {
                activeSibling = FindVisibleWindowInPids(treePids, treePids, requirePreferredProc: true);
            }
            else if (lockedToHost && anchorPid != 0)
            {
                activeSibling = FindVisibleWindowByPid(anchorPid, treePids);
            }
            else if (!string.IsNullOrEmpty(anchorProc))
            {
                activeSibling = FindVisibleWindowByProcessName(anchorProc, treePids);
            }

            lock (_lock)
            {
                if (activeSibling != IntPtr.Zero)
                {
                    NativeInterop.GetWindowThreadProcessId(activeSibling, out var sibPid);
                    _hostAnchorHwnd = activeSibling;
                    _hostAnchorPid = sibPid;
                    _lastHostMinResult = false;
                    return false;
                }
                _lastHiddenReason = hiddenReason;
                _lastHostMinResult = true;
                return true;
            }
        }

        if (hasHostTree && treePids is not null)
        {
            var visibleWin = FindVisibleWindowInPids(treePids, treePids, requirePreferredProc: true);
            if (visibleWin != IntPtr.Zero)
            {
                NativeInterop.GetWindowThreadProcessId(visibleWin, out var sibPid);
                lock (_lock)
                {
                    _hostAnchorHwnd = visibleWin;
                    _hostAnchorPid = sibPid;
                    _hostAnchorLockedToHost = true;
                    _lastHostMinResult = false;
                }
                return false;
            }
            var anyHiddenWin = FindVisibleWindowInPids(treePids, treePids, requirePreferredProc: true, allowHidden: true);
            lock (_lock)
            {
                if (anyHiddenWin != IntPtr.Zero)
                {
                    NativeInterop.GetWindowThreadProcessId(anyHiddenWin, out var hidPid);
                    _hostAnchorHwnd = anyHiddenWin;
                    _hostAnchorPid = hidPid;
                    _hostAnchorLockedToHost = true;
                    _lastHiddenReason = "host_minimized";
                    _lastHostMinResult = true;
                    return true;
                }
                _lastHostMinResult = false;
                return false;
            }
        }

        lock (_lock) { _lastHostMinResult = false; }
        return false;
    }

    public void RestoreIfNeeded(WindowManager wm, IntPtr stolenHwnd, string? expectedTitle, bool allowOverlappedDuringSwitch)
    {
        IntPtr restoreTarget;
        IntPtr anchor;
        lock (_lock)
        {
            restoreTarget = _lastExternalForegroundHwnd;
            anchor = _hostAnchorHwnd;
        }

        if (restoreTarget == IntPtr.Zero || !NativeInterop.IsWindow(restoreTarget) || NativeInterop.IsIconic(restoreTarget) || NativeInterop.IsWindowCloaked(restoreTarget))
        {
            restoreTarget = anchor;
        }
        if (restoreTarget == IntPtr.Zero || !NativeInterop.IsWindow(restoreTarget) || NativeInterop.IsIconic(restoreTarget) || NativeInterop.IsWindowCloaked(restoreTarget)) return;

        var candidate = stolenHwnd != IntPtr.Zero ? stolenHwnd : NativeInterop.GetForegroundWindow();
        if (candidate == IntPtr.Zero || candidate == restoreTarget) return;
        if (!wm.IsCapturedOrSceneWindow(candidate, expectedTitle, allowOverlappedDuringSwitch)) return;

        NativeInterop.SetForegroundWindow(restoreTarget);
    }
}
