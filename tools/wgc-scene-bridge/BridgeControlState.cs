using System;

namespace ObsidianPrism.WgcBridge;

/// <summary>
/// 控制状态与单调 controlSeq 锁：分离 manualPaused / hostHidden / zeroFpsThrottled / standby，
/// 防止宿主自动恢复作废在途手动暂停或混用多原因状态。
/// </summary>
internal sealed class BridgeControlState
{
    private readonly object _lock = new();
    private int _targetFps;
    private bool _switching;
    private bool _standby;
    private bool _standbyHostAuto;
    private string _standbyReason = string.Empty;
    private bool _manualPaused;
    private bool _hostHidden;
    private bool _zeroFpsThrottled;
    private string _activeWorkshopId = string.Empty;
    private long _controlSeq;
    private long _currentSwitchSeq;
    private long _commandGen;
    private long _rebindGen;
    private long _latestManualWakeOrSwitchGen;
    private long _latestHostWakeOrSwitchGen;
    private long _latestManualPauseGen;
    private long _latestPauseOrStandbyGen;
    private long _latestHostPauseOrStandbyGen;
    private long _lastManualResumeOrSwitchSeq;
    private long _lastHostAutoMinSeq;

    public int MaxFps { get; }

    public BridgeControlState(int optsFps)
    {
        MaxFps = Math.Clamp(optsFps, 1, 120);
        _targetFps = MaxFps;
    }

    public int TargetFps { get { lock (_lock) return _targetFps; } }
    public bool IsSwitching { get { lock (_lock) return _switching; } }
    public bool IsStandby { get { lock (_lock) return _standby; } }
    public bool IsManualPaused { get { lock (_lock) return _manualPaused; } }
    public bool IsHostHidden { get { lock (_lock) return _hostHidden; } }
    public bool IsZeroFpsThrottled { get { lock (_lock) return _zeroFpsThrottled; } }
    public bool IsHostMinimizedPaused { get { lock (_lock) return _hostHidden; } }
    public bool IsHostAutoPaused { get { lock (_lock) return _hostHidden || (_standby && _standbyHostAuto); } }
    public bool IsInactive { get { lock (_lock) return _manualPaused || _hostHidden || _standby || _zeroFpsThrottled || _switching || _targetFps <= 0; } }
    public long CurrentSwitchSeq { get { lock (_lock) return _currentSwitchSeq; } }
    public long RebindGen { get { lock (_lock) return _rebindGen; } }

    private bool IsStaleTargetLocked(long reqSwitchSeq, string? reqWorkshopId)
    {
        if (reqSwitchSeq > 0 && _currentSwitchSeq > 0 && reqSwitchSeq < _currentSwitchSeq) return true;
        if (!string.IsNullOrWhiteSpace(reqWorkshopId)
            && !string.IsNullOrWhiteSpace(_activeWorkshopId)
            && !string.Equals(reqWorkshopId.Trim(), _activeWorkshopId, StringComparison.Ordinal))
        {
            return true;
        }
        return false;
    }

    private bool ShouldResumeCaptureLocked() =>
        !_manualPaused
        && !_hostHidden
        && !_standby
        && !_zeroFpsThrottled
        && !_switching
        && _targetFps > 0
        && _latestManualPauseGen <= _latestManualWakeOrSwitchGen;

    public bool TryAcceptControlCommand(
        string type,
        long reqSwitchSeq,
        string reqWorkshopId,
        bool hostAuto,
        out long cmdGen,
        out long rebindGen,
        out bool shouldCancelRebind)
    {
        lock (_lock)
        {
            if (type is "prepare_switch" or "rebind")
            {
                if (reqSwitchSeq > 0 && _currentSwitchSeq > 0 && reqSwitchSeq < _currentSwitchSeq)
                {
                    cmdGen = 0;
                    rebindGen = _rebindGen;
                    shouldCancelRebind = false;
                    return false;
                }
                cmdGen = ++_commandGen;
                ++_controlSeq;
                rebindGen = ++_rebindGen;
                _latestManualWakeOrSwitchGen = cmdGen;
                _latestHostWakeOrSwitchGen = cmdGen;
                _lastManualResumeOrSwitchSeq = _controlSeq;
                shouldCancelRebind = type == "prepare_switch";
                return true;
            }

            if (IsStaleTargetLocked(reqSwitchSeq, reqWorkshopId))
            {
                cmdGen = 0;
                rebindGen = _rebindGen;
                shouldCancelRebind = false;
                return false;
            }

            cmdGen = ++_commandGen;
            ++_controlSeq;
            if (type == "resume")
            {
                rebindGen = _rebindGen;
                _latestHostWakeOrSwitchGen = cmdGen;
                if (!hostAuto)
                {
                    _latestManualWakeOrSwitchGen = cmdGen;
                    _lastManualResumeOrSwitchSeq = _controlSeq;
                }
                shouldCancelRebind = false;
            }
            else if (type == "standby")
            {
                shouldCancelRebind = !hostAuto || !_switching;
                rebindGen = shouldCancelRebind ? ++_rebindGen : _rebindGen;
                _latestPauseOrStandbyGen = cmdGen;
                if (hostAuto) _latestHostPauseOrStandbyGen = cmdGen;
            }
            else
            {
                rebindGen = _rebindGen;
                _latestPauseOrStandbyGen = cmdGen;
                if (hostAuto) _latestHostPauseOrStandbyGen = cmdGen;
                else _latestManualPauseGen = cmdGen;
                shouldCancelRebind = false;
            }
            return true;
        }
    }

    public bool TryApplyThrottle(long reqSwitchSeq, string reqWorkshopId, int nextFps, bool isZeroPause, out long cmdGen, out bool needPause, out bool needResume)
    {
        lock (_lock)
        {
            if (IsStaleTargetLocked(reqSwitchSeq, reqWorkshopId))
            {
                cmdGen = 0;
                needPause = false;
                needResume = false;
                return false;
            }
            ++_controlSeq;
            if (isZeroPause)
            {
                _targetFps = 0;
                _zeroFpsThrottled = true;
                cmdGen = ++_commandGen;
                _latestPauseOrStandbyGen = cmdGen;
                needPause = !_switching && !_manualPaused && !_hostHidden && !_standby;
                needResume = false;
            }
            else
            {
                var wasZeroThrottled = _zeroFpsThrottled;
                _targetFps = Math.Clamp(nextFps, 1, MaxFps);
                _zeroFpsThrottled = false;
                if (wasZeroThrottled)
                {
                    cmdGen = ++_commandGen;
                    needResume = ShouldResumeCaptureLocked();
                }
                else
                {
                    cmdGen = 0;
                    needResume = false;
                }
                needPause = false;
            }
            return true;
        }
    }

    public bool BeginPrepareSwitch(long reqSwitchSeq, string reqWorkshopId, out long effectiveSeq)
    {
        lock (_lock)
        {
            if (reqSwitchSeq > 0 && _currentSwitchSeq > 0 && reqSwitchSeq < _currentSwitchSeq)
            {
                effectiveSeq = _currentSwitchSeq;
                return false;
            }
            if (reqSwitchSeq > _currentSwitchSeq) _currentSwitchSeq = reqSwitchSeq;
            if (!string.IsNullOrWhiteSpace(reqWorkshopId)) _activeWorkshopId = reqWorkshopId.Trim();
            effectiveSeq = _currentSwitchSeq;
            _switching = true;
            _hostHidden = false;
            _standbyHostAuto = false;
            _lastManualResumeOrSwitchSeq = ++_controlSeq;
            return true;
        }
    }

    public long CommitSwitchSeq(long reqSeq, string? reqWorkshopId = null)
    {
        lock (_lock)
        {
            if (reqSeq > _currentSwitchSeq) _currentSwitchSeq = reqSeq;
            if (!string.IsNullOrWhiteSpace(reqWorkshopId)) _activeWorkshopId = reqWorkshopId.Trim();
            return reqSeq > 0 ? reqSeq : _currentSwitchSeq;
        }
    }

    public void CompleteRebind(out int restoredFps)
    {
        lock (_lock)
        {
            _standby = false;
            _standbyHostAuto = false;
            _standbyReason = string.Empty;
            _manualPaused = false;
            _hostHidden = false;
            _zeroFpsThrottled = false;
            _switching = false;
            _lastManualResumeOrSwitchSeq = ++_controlSeq;
            if (_latestManualPauseGen > _latestManualWakeOrSwitchGen) _latestManualWakeOrSwitchGen = _latestManualPauseGen;
            if (_targetFps <= 0)
            {
                _targetFps = MaxFps;
                restoredFps = MaxFps;
            }
            else
            {
                restoredFps = 0;
            }
        }
    }

    public void ClearSwitching() { lock (_lock) { _switching = false; } }

    public bool ShouldSkipPauseOrStandby(long cmdSeq, long cmdGen, string reqWorkshopId, bool hostAuto, bool hostHiddenNow)
    {
        lock (_lock)
        {
            if (IsStaleTargetLocked(cmdSeq, reqWorkshopId))
            {
                if (!hostAuto && cmdGen == _latestManualPauseGen && _latestManualPauseGen > _latestManualWakeOrSwitchGen)
                {
                    _latestManualWakeOrSwitchGen = cmdGen;
                }
                return true;
            }
            if (hostAuto)
            {
                if (cmdGen < _latestHostWakeOrSwitchGen) return true;
                if (_switching || !hostHiddenNow) return true;
                if (_lastHostAutoMinSeq > 0 && _lastManualResumeOrSwitchSeq > _lastHostAutoMinSeq) return true;
                return false;
            }
            return cmdGen < _latestManualWakeOrSwitchGen;
        }
    }

    public bool ShouldSkipResume(long cmdSeq, long cmdGen, string reqWorkshopId, bool hostAuto)
    {
        lock (_lock)
        {
            if (IsStaleTargetLocked(cmdSeq, reqWorkshopId)) return true;
            if (hostAuto)
            {
                if (cmdGen < _latestHostPauseOrStandbyGen) return true;
                if (!_hostHidden && !(_standby && _standbyHostAuto) && _manualPaused) return true;
                return false;
            }
            return cmdGen < _latestPauseOrStandbyGen;
        }
    }

    public bool ShouldRunThrottlePause(long cmdGen)
    {
        lock (_lock)
        {
            return _zeroFpsThrottled && !_switching && !_standby;
        }
    }

    public bool ShouldRunThrottleResume()
    {
        lock (_lock)
        {
            return ShouldResumeCaptureLocked();
        }
    }

    public bool ApplyPause(bool hostAuto, string? reason = null)
    {
        lock (_lock)
        {
            if (hostAuto)
            {
                _hostHidden = true;
            }
            else
            {
                _manualPaused = true;
            }
            ++_controlSeq;
            return !_standby;
        }
    }

    public void ApplyStandby(bool hostAuto, string? reason = null)
    {
        lock (_lock)
        {
            _standby = true;
            _standbyHostAuto = hostAuto;
            if (!string.IsNullOrWhiteSpace(reason)) _standbyReason = reason.Trim();
            _switching = false;
            if (hostAuto) _hostHidden = true;
            ++_controlSeq;
        }
    }

    public bool ApplyResume(bool hostAuto, out bool shouldResumeCapture, out int restoredFps)
    {
        lock (_lock)
        {
            var wasStandby = _standby;
            _switching = false;
            if (hostAuto)
            {
                _hostHidden = false;
                if (_standby && _standbyHostAuto)
                {
                    _standby = false;
                    _standbyHostAuto = false;
                    _standbyReason = string.Empty;
                }
            }
            else
            {
                _manualPaused = false;
                _hostHidden = false;
                _standby = false;
                _standbyHostAuto = false;
                _standbyReason = string.Empty;
                _lastManualResumeOrSwitchSeq = _controlSeq + 1;
                if (_latestManualPauseGen > _latestManualWakeOrSwitchGen) _latestManualWakeOrSwitchGen = _latestManualPauseGen;
            }
            ++_controlSeq;
            if (!_zeroFpsThrottled && _targetFps <= 0)
            {
                _targetFps = MaxFps;
                restoredFps = MaxFps;
            }
            else
            {
                restoredFps = 0;
            }
            shouldResumeCapture = ShouldResumeCaptureLocked();
            return wasStandby && !_standby;
        }
    }

    public bool TryEnterHostMinimizeStandby(bool hostHiddenNow, out long seq)
    {
        lock (_lock)
        {
            if (!hostHiddenNow || _switching || _hostHidden || _standby || _manualPaused || _zeroFpsThrottled)
            {
                seq = 0;
                return false;
            }
            _hostHidden = true;
            _standby = true;
            _standbyHostAuto = true;
            _standbyReason = "host_hidden";
            seq = ++_controlSeq;
            _lastHostAutoMinSeq = seq;
            _latestHostPauseOrStandbyGen = ++_commandGen;
            return true;
        }
    }

    public bool TryExitHostMinimize(bool hostHiddenNow, out bool shouldResumeCapture, out bool leftStandby, out long seq)
    {
        lock (_lock)
        {
            var hasHostPause = _hostHidden || (_standby && _standbyHostAuto);
            if (!hasHostPause || _switching || hostHiddenNow)
            {
                shouldResumeCapture = false;
                leftStandby = false;
                seq = 0;
                return false;
            }
            _hostHidden = false;
            leftStandby = false;
            if (_standby && _standbyHostAuto)
            {
                _standby = false;
                _standbyHostAuto = false;
                _standbyReason = string.Empty;
                leftStandby = true;
            }
            seq = ++_controlSeq;
            // 仅推进宿主自动恢复代数，绝不作废在途手动 pause
            _latestHostWakeOrSwitchGen = ++_commandGen;
            shouldResumeCapture = ShouldResumeCaptureLocked();
            return true;
        }
    }
}
