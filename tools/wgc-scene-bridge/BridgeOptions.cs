using System;

namespace ObsidianPrism.WgcBridge;

/// <summary>
/// 解析并校验 WGC 采集桥启动参数。
/// </summary>
internal sealed class BridgeOptions
{
    public string WindowTitle { get; init; } = "ObsidianPrismScene";
    public int Port { get; init; }
    public string Token { get; init; } = string.Empty;
    public string ControlToken { get; init; } = string.Empty;
    public string BakeDir { get; init; } = string.Empty;
    public int Fps { get; init; } = 60;
    public string CaptureMode { get; init; } = "auto";
    public int Width { get; init; } = 1920;
    public int Height { get; init; } = 1080;
    public string FfmpegPath { get; init; } = "ffmpeg.exe";
    public string Encoder { get; init; } = "h264_nvenc";
    public int ParentPid { get; init; }
    public int WaitWindowMs { get; init; } = 18000;
    public string HostProcessName { get; init; } = string.Empty;

    public static bool TryParse(string[] args, out BridgeOptions options, out string error)
    {
        var windowTitle = "ObsidianPrismScene";
        var port = 0;
        var token = string.Empty;
        var controlToken = string.Empty;
        var controlTokenProvided = false;
        var bakeDir = string.Empty;
        var bakeDirProvided = false;
        var fps = 60;
        var captureMode = "auto";
        var width = 1920;
        var height = 1080;
        var ffmpegPath = "ffmpeg.exe";
        var encoder = "h264_nvenc";
        var parentPid = 0;
        var waitWindowMs = 18000;
        var hostProcessName = string.Empty;

        for (var i = 0; i < args.Length; i++)
        {
            var key = args[i];
            if (!key.StartsWith("--", StringComparison.Ordinal))
            {
                options = new BridgeOptions();
                error = $"Unexpected argument: {key}";
                return false;
            }
            if (i + 1 >= args.Length)
            {
                options = new BridgeOptions();
                error = $"Missing value for {key}";
                return false;
            }
            var val = args[++i];
            switch (key)
            {
                case "--window-title":
                    windowTitle = val.Trim();
                    break;
                case "--port":
                    if (!int.TryParse(val, out port) || port < 0 || port > 65535)
                    {
                        options = new BridgeOptions();
                        error = $"Invalid --port: {val}";
                        return false;
                    }
                    break;
                case "--token":
                    token = val.Trim();
                    break;
                case "--control-token":
                    controlTokenProvided = true;
                    controlToken = val.Trim();
                    break;
                case "--bake-dir":
                    bakeDirProvided = true;
                    bakeDir = val.Trim();
                    break;
                case "--fps":
                    if (!int.TryParse(val, out fps) || fps < 1 || fps > 120)
                    {
                        options = new BridgeOptions();
                        error = $"Invalid --fps: {val}";
                        return false;
                    }
                    break;
                case "--capture":
                    captureMode = val.Trim().ToLowerInvariant();
                    if (captureMode is not ("auto" or "wgc" or "printwindow"))
                    {
                        options = new BridgeOptions();
                        error = $"Invalid --capture: {val} (expected auto, wgc or printwindow)";
                        return false;
                    }
                    break;
                case "--width":
                    if (!int.TryParse(val, out width) || width < 64 || width > 7680)
                    {
                        options = new BridgeOptions();
                        error = $"Invalid --width: {val}";
                        return false;
                    }
                    break;
                case "--height":
                    if (!int.TryParse(val, out height) || height < 64 || height > 4320)
                    {
                        options = new BridgeOptions();
                        error = $"Invalid --height: {val}";
                        return false;
                    }
                    break;
                case "--ffmpeg":
                    ffmpegPath = val.Trim();
                    break;
                case "--encoder":
                    encoder = val.Trim();
                    break;
                case "--parent-pid":
                    if (!int.TryParse(val, out parentPid) || parentPid < 0)
                    {
                        options = new BridgeOptions();
                        error = $"Invalid --parent-pid: {val}";
                        return false;
                    }
                    break;
                case "--wait-ms":
                    if (!int.TryParse(val, out waitWindowMs) || waitWindowMs < 500 || waitWindowMs > 60000)
                    {
                        options = new BridgeOptions();
                        error = $"Invalid --wait-ms: {val}";
                        return false;
                    }
                    break;
                case "--host-process":
                    hostProcessName = val.Trim();
                    if (hostProcessName.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
                    {
                        hostProcessName = hostProcessName[..^4];
                    }
                    break;
                default:
                    options = new BridgeOptions();
                    error = $"Unknown option: {key}";
                    return false;
            }
        }

        if (string.IsNullOrEmpty(windowTitle))
        {
            options = new BridgeOptions();
            error = "--window-title must not be empty";
            return false;
        }
        if (string.IsNullOrEmpty(token) || token.Length != 48 || !IsHexString(token))
        {
            options = new BridgeOptions();
            error = "--token must be a 48-character hex string";
            return false;
        }
        if (controlTokenProvided)
        {
            if (string.IsNullOrEmpty(controlToken) || controlToken.Length != 48 || !IsHexString(controlToken))
            {
                options = new BridgeOptions();
                error = "--control-token must be a 48-character hex string";
                return false;
            }
            if (string.Equals(controlToken, token, StringComparison.OrdinalIgnoreCase))
            {
                options = new BridgeOptions();
                error = "--control-token must differ from --token";
                return false;
            }
        }
        var normalizedBakeDir = string.Empty;
        if (bakeDirProvided && !BakeRecorder.TryValidateBakeDir(bakeDir, out normalizedBakeDir, out var bakeDirErr))
        {
            options = new BridgeOptions();
            error = $"Invalid --bake-dir: {bakeDirErr}";
            return false;
        }
        if (encoder is not ("h264_nvenc" or "libx264"))
        {
            options = new BridgeOptions();
            error = $"Unsupported --encoder: {encoder} (expected h264_nvenc or libx264)";
            return false;
        }

        // yuv420p 要求偶数分辨率
        width &= ~1;
        height &= ~1;

        options = new BridgeOptions
        {
            WindowTitle = windowTitle,
            Port = port,
            Token = token,
            ControlToken = controlToken,
            BakeDir = normalizedBakeDir,
            Fps = fps,
            CaptureMode = captureMode,
            Width = width,
            Height = height,
            FfmpegPath = string.IsNullOrEmpty(ffmpegPath) ? "ffmpeg.exe" : ffmpegPath,
            Encoder = encoder,
            ParentPid = parentPid,
            WaitWindowMs = waitWindowMs,
            HostProcessName = hostProcessName
        };
        error = string.Empty;
        return true;
    }

    private static bool IsHexString(string value)
    {
        for (var i = 0; i < value.Length; i++)
        {
            var c = value[i];
            var isHex = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
            if (!isHex) return false;
        }
        return true;
    }
}
