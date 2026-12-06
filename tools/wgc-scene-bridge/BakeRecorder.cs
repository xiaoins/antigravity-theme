using System;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace ObsidianPrism.WgcBridge;

/// <summary>
/// 复用零遮挡 WGC 画面执行按需 60fps MP4 固化录播（含专用目录白名单与防穿越/防符号链接校验）。
/// </summary>
internal sealed class BakeRecorder
{
    private static readonly Regex SafeOutputFileNameRegex = new(
        @"^[A-Za-z0-9][A-Za-z0-9_-]{0,80}\.mp4$",
        RegexOptions.CultureInvariant);

    private readonly string _ffmpegPath;
    private readonly string _preferredEncoder;
    private readonly int _width;
    private readonly int _height;
    private readonly ICaptureSource _capturer;
    private readonly string? _dedicatedBakeDir;
    private readonly object _bakeLock = new();
    private CancellationTokenSource? _activeBakeCts;
    private string _activeRequestId = string.Empty;
    private int _isRunning;

    public BakeRecorder(
        string ffmpegPath,
        string preferredEncoder,
        int width,
        int height,
        ICaptureSource capturer,
        string? dedicatedBakeDir = null)
    {
        _ffmpegPath = ffmpegPath;
        _preferredEncoder = preferredEncoder;
        _width = width;
        _height = height;
        _capturer = capturer;
        _dedicatedBakeDir = string.IsNullOrWhiteSpace(dedicatedBakeDir) ? null : dedicatedBakeDir.Trim();
    }

    internal static bool HasDotDotSegment(string rawPath)
    {
        var parts = rawPath.Split(new[] { '\\', '/' }, StringSplitOptions.RemoveEmptyEntries);
        for (var i = 0; i < parts.Length; i++)
        {
            if (parts[i] == "..") return true;
        }
        return false;
    }

    internal static bool TryValidateBakeDir(string? rawBakeDir, out string fullBakeDir, out string error)
    {
        fullBakeDir = string.Empty;
        error = string.Empty;

        if (string.IsNullOrWhiteSpace(rawBakeDir))
        {
            error = "missing_bake_dir";
            return false;
        }

        var trimmed = rawBakeDir.Trim();
        if (trimmed.StartsWith(@"\\", StringComparison.Ordinal) || trimmed.StartsWith("//", StringComparison.Ordinal))
        {
            error = "unc_bake_dir_forbidden";
            return false;
        }
        if (!Path.IsPathRooted(trimmed))
        {
            error = "relative_bake_dir_forbidden";
            return false;
        }
        if (HasDotDotSegment(trimmed))
        {
            error = "path_traversal_forbidden";
            return false;
        }

        string resolved;
        try
        {
            resolved = Path.GetFullPath(trimmed).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        }
        catch
        {
            error = "invalid_bake_dir";
            return false;
        }

        if (string.IsNullOrEmpty(resolved) || resolved.StartsWith(@"\\", StringComparison.Ordinal))
        {
            error = "invalid_bake_dir";
            return false;
        }
        if (!string.Equals(Path.GetFileName(resolved), "rendered-cache", StringComparison.OrdinalIgnoreCase))
        {
            error = "bake_dir_must_be_rendered_cache";
            return false;
        }
        if (File.Exists(resolved))
        {
            error = "bake_dir_is_file";
            return false;
        }

        var chainRoot = Path.GetPathRoot(resolved) ?? resolved;
        if (HasReparsePointInChain(resolved, chainRoot, stopBeforeRoot: true))
        {
            error = "reparse_point_forbidden";
            return false;
        }

        fullBakeDir = resolved;
        return true;
    }

    private static bool TryResolveBakeRoot(string? dedicatedBakeDir, out string normBakeRoot, out string error)
    {
        if (!string.IsNullOrWhiteSpace(dedicatedBakeDir))
        {
            return TryValidateBakeDir(dedicatedBakeDir, out normBakeRoot, out error);
        }

        normBakeRoot = string.Empty;
        error = string.Empty;
        var userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        if (string.IsNullOrWhiteSpace(userProfile))
        {
            error = "bake_root_unavailable";
            return false;
        }

        string resolvedProfile;
        string resolvedDefault;
        try
        {
            resolvedProfile = Path.GetFullPath(userProfile).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            resolvedDefault = Path.GetFullPath(Path.Combine(
                resolvedProfile,
                ".gemini",
                "antigravity",
                "sidecar_data",
                "obsidian-prism",
                "dlc",
                "wallpaper-scene-engine",
                "rendered-cache"))
                .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        }
        catch
        {
            error = "bake_root_unavailable";
            return false;
        }

        if (File.Exists(resolvedDefault) || HasReparsePointInChain(resolvedDefault, resolvedProfile, stopBeforeRoot: false))
        {
            error = "reparse_point_forbidden";
            return false;
        }

        normBakeRoot = resolvedDefault;
        return true;
    }

    public static bool TryValidateOutputPath(string rawPath, out string fullPath, out string error, string? dedicatedBakeDir = null)
    {
        fullPath = string.Empty;
        error = string.Empty;

        if (string.IsNullOrWhiteSpace(rawPath))
        {
            error = "missing_output_path";
            return false;
        }
        if (rawPath.StartsWith(@"\\", StringComparison.Ordinal) || rawPath.StartsWith("//", StringComparison.Ordinal))
        {
            error = "unc_path_forbidden";
            return false;
        }
        if (!Path.IsPathRooted(rawPath))
        {
            error = "relative_path_forbidden";
            return false;
        }
        if (HasDotDotSegment(rawPath))
        {
            error = "path_traversal_forbidden";
            return false;
        }

        string resolved;
        try
        {
            resolved = Path.GetFullPath(rawPath);
        }
        catch
        {
            error = "invalid_output_path";
            return false;
        }

        if (resolved.StartsWith(@"\\", StringComparison.Ordinal))
        {
            error = "unc_path_forbidden";
            return false;
        }

        if (!TryResolveBakeRoot(dedicatedBakeDir, out var normBakeRoot, out var rootErr))
        {
            error = rootErr;
            return false;
        }

        var parentDir = (Path.GetDirectoryName(resolved) ?? string.Empty).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        if (!string.Equals(parentDir, normBakeRoot, StringComparison.OrdinalIgnoreCase))
        {
            error = "output_path_outside_allowlist";
            return false;
        }

        var fileName = Path.GetFileName(resolved);
        if (!fileName.EndsWith(".mp4", StringComparison.Ordinal))
        {
            error = "must_be_mp4";
            return false;
        }
        if (!SafeOutputFileNameRegex.IsMatch(fileName))
        {
            error = "invalid_output_filename";
            return false;
        }
        if (Directory.Exists(resolved))
        {
            error = "output_path_is_directory";
            return false;
        }
        if (HasReparsePointInChain(resolved, normBakeRoot, stopBeforeRoot: false))
        {
            error = "reparse_point_forbidden";
            return false;
        }

        fullPath = resolved;
        return true;
    }

    private static bool HasReparsePointInChain(string targetFullPath, string matchedRoot, bool stopBeforeRoot = false)
    {
        try
        {
            var cur = targetFullPath;
            while (!string.IsNullOrEmpty(cur))
            {
                var atRoot = cur.Equals(matchedRoot, StringComparison.OrdinalIgnoreCase);
                if (atRoot && stopBeforeRoot) break;
                if (File.Exists(cur) || Directory.Exists(cur))
                {
                    var attrs = File.GetAttributes(cur);
                    if ((attrs & FileAttributes.ReparsePoint) != 0) return true;
                }
                if (atRoot) break;
                var parent = Path.GetDirectoryName(cur);
                if (string.IsNullOrEmpty(parent) || parent.Equals(cur, StringComparison.OrdinalIgnoreCase)) break;
                cur = parent;
            }
        }
        catch
        {
            return true;
        }
        return false;
    }

    public void CancelActiveBake(string? requestId = null)
    {
        lock (_bakeLock)
        {
            var req = requestId?.Trim() ?? string.Empty;
            if (!string.IsNullOrEmpty(req) && !string.IsNullOrEmpty(_activeRequestId)
                && !string.Equals(req, _activeRequestId, StringComparison.Ordinal))
            {
                return;
            }
            try { _activeBakeCts?.Cancel(); } catch { }
        }
    }

    public bool TryStartBake(
        string rawOutputPath,
        int durationSec,
        Action<int> onProgress,
        Action<bool, string, long, string?> onDone,
        CancellationToken ct,
        string? requestId = null)
    {
        if (!TryValidateOutputPath(rawOutputPath, out var outputPath, out var err, _dedicatedBakeDir))
        {
            onDone(false, rawOutputPath, 0, err);
            return false;
        }

        if (Interlocked.CompareExchange(ref _isRunning, 1, 0) != 0)
        {
            onDone(false, outputPath, 0, "bake_already_running");
            return false;
        }

        CancellationTokenSource bakeCts;
        lock (_bakeLock)
        {
            bakeCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            _activeBakeCts = bakeCts;
            _activeRequestId = requestId?.Trim() ?? string.Empty;
        }

        var clampedSec = Math.Clamp(durationSec <= 0 ? 15 : durationSec, 1, 120);
        _ = Task.Run(() => RunBakeAsync(outputPath, clampedSec, onProgress, onDone, bakeCts), CancellationToken.None);
        return true;
    }

    private async Task RunBakeAsync(
        string outputPath,
        int durationSec,
        Action<int> onProgress,
        Action<bool, string, long, string?> onDone,
        CancellationTokenSource bakeCts)
    {
        var ct = bakeCts.Token;
        const int bakeFps = 60;
        var totalFrames = durationSec * bakeFps;
        var frameBuf = new byte[_width * _height * 4];
        var dir = Path.GetDirectoryName(outputPath);
        if (string.IsNullOrEmpty(dir))
        {
            onDone(false, outputPath, 0, "invalid_output_path");
            return;
        }
        var tempOutputPath = Path.Combine(
            dir,
            $"{Path.GetFileNameWithoutExtension(outputPath)}.part.{Environment.ProcessId}.mp4");
        Process? proc = null;

        try
        {
            Directory.CreateDirectory(dir);
            if (!TryValidateOutputPath(outputPath, out _, out var postDirErr, _dedicatedBakeDir)
                || HasReparsePointInChain(tempOutputPath, dir, stopBeforeRoot: false))
            {
                onDone(false, outputPath, 0, string.IsNullOrEmpty(postDirErr) ? "reparse_point_forbidden" : postDirErr);
                return;
            }

            // 等待真实非暂停且有效的新帧就绪，防止温备/刚切换时录下黑帧或旧场景残留帧
            var waitSw = Stopwatch.StartNew();
            while (!ct.IsCancellationRequested && (!_capturer.HasRealFrame || _capturer.IsPaused) && waitSw.ElapsedMilliseconds < 2500)
            {
                await Task.Delay(20, ct).ConfigureAwait(false);
            }
            if (!_capturer.HasRealFrame || _capturer.IsPaused)
            {
                onDone(false, outputPath, 0, "wgc_capturer_not_ready");
                return;
            }

            var encoder = _preferredEncoder == "h264_nvenc" ? "h264_nvenc" : "libx264";
            var psi = new ProcessStartInfo
            {
                FileName = _ffmpegPath,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardError = true
            };
            var args = psi.ArgumentList;
            args.Add("-y");
            args.Add("-hide_banner");
            args.Add("-loglevel");
            args.Add("error");
            args.Add("-f");
            args.Add("rawvideo");
            args.Add("-pix_fmt");
            args.Add("bgra");
            args.Add("-s");
            args.Add($"{_width}x{_height}");
            args.Add("-r");
            args.Add(bakeFps.ToString());
            args.Add("-i");
            args.Add("pipe:0");
            args.Add("-c:v");
            args.Add(encoder);
            if (encoder == "h264_nvenc")
            {
                args.Add("-preset");
                args.Add("p4");
                args.Add("-b:v");
                args.Add("12M");
            }
            else
            {
                args.Add("-preset");
                args.Add("veryfast");
                args.Add("-crf");
                args.Add("18");
            }
            args.Add("-pix_fmt");
            args.Add("yuv420p");
            args.Add("-movflags");
            args.Add("+faststart");
            args.Add(tempOutputPath);

            proc = Process.Start(psi) ?? throw new InvalidOperationException("bake_ffmpeg_start_failed");
            var stderrTask = proc.StandardError.ReadToEndAsync(ct);
            var stdin = proc.StandardInput.BaseStream;
            var sw = Stopwatch.StartNew();
            var lastReportedPct = -1;

            for (var i = 0; i < totalFrames; i++)
            {
                ct.ThrowIfCancellationRequested();
                if (!_capturer.TryCopyLatestFrame(frameBuf))
                {
                    throw new InvalidOperationException("wgc_frame_lost");
                }
                await stdin.WriteAsync(frameBuf.AsMemory(0, frameBuf.Length), ct).ConfigureAwait(false);

                var pct = (int)((i + 1) * 100L / totalFrames);
                if (pct != lastReportedPct && (pct % 10 == 0 || pct == 100))
                {
                    lastReportedPct = pct;
                    onProgress(pct);
                }

                var targetMs = (i + 1) * (1000.0 / bakeFps);
                var delayMs = (int)(targetMs - sw.Elapsed.TotalMilliseconds);
                if (delayMs > 1)
                {
                    await Task.Delay(delayMs, ct).ConfigureAwait(false);
                }
            }

            await stdin.FlushAsync(ct).ConfigureAwait(false);
            stdin.Close();
            await proc.WaitForExitAsync(ct).ConfigureAwait(false);
            var stderr = await stderrTask.ConfigureAwait(false);

            if (proc.ExitCode != 0 || !File.Exists(tempOutputPath))
            {
                onDone(false, outputPath, 0, string.IsNullOrWhiteSpace(stderr) ? $"ffmpeg_exit_{proc.ExitCode}" : stderr.Trim());
                return;
            }

            File.Move(tempOutputPath, outputPath, overwrite: true);
            var bytes = new FileInfo(outputPath).Length;
            onDone(true, outputPath, bytes, null);
        }
        catch (Exception ex)
        {
            if (proc is not null)
            {
                try
                {
                    if (!proc.HasExited) proc.Kill(entireProcessTree: true);
                }
                catch { }
            }
            try { if (File.Exists(tempOutputPath)) File.Delete(tempOutputPath); } catch { }
            onDone(false, outputPath, 0, ex.Message);
        }
        finally
        {
            proc?.Dispose();
            lock (_bakeLock)
            {
                if (ReferenceEquals(_activeBakeCts, bakeCts))
                {
                    _activeBakeCts = null;
                    _activeRequestId = string.Empty;
                }
                Interlocked.Exchange(ref _isRunning, 0);
            }
            bakeCts.Dispose();
        }
    }
}
