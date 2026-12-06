using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Threading.Tasks;

namespace ObsidianPrism.WgcBridge;

/// <summary>
/// 封装 ffmpeg Annex-B H.264 低延迟编码管道、Access Unit 切分与最新 SPS/PPS+IDR 缓存。
/// </summary>
internal sealed class H264StreamEncoder : IVideoStreamEncoder
{
    private readonly string _ffmpegPath;
    private readonly int _width;
    private readonly int _height;
    private int _targetFps;
    private int _spawnedFps;
    private int _spawnedGop;
    private long _pendingGopSwitchSinceTick;
    private readonly Stopwatch _clock = Stopwatch.StartNew();
    private readonly object _procLock = new();
    private readonly object _writeLock = new();
    private readonly object _cacheLock = new();

    private Process? _process;
    private Stream? _stdin;
    private Task? _stdoutTask;
    private CancellationTokenSource? _cts;
    private CancellationTokenSource? _procCts;
    private long _encoderGen;
    private bool _disposed;
    private bool _triedFallback;
    private long _accessUnitsEmitted;

    private byte[]? _lastSps;
    private byte[]? _lastPps;
    private byte[]? _latestKeyframePacket;

    public string ActiveEncoder { get; private set; }
    public string EncoderBackend => "ffmpeg-ull";
    public event Action<byte[], bool>? AccessUnitReady;
    public event Action<string>? EncoderFailed;

    public H264StreamEncoder(string ffmpegPath, string preferredEncoder, int width, int height, int fps)
    {
        _ffmpegPath = ffmpegPath;
        ActiveEncoder = preferredEncoder;
        _width = width;
        _height = height;
        _targetFps = Math.Clamp(fps, 1, 120);
    }

    private static int ComputeGopFrames(int fps) => Math.Clamp(fps, 12, 30);

    public void UpdateTargetFps(int fps)
    {
        if (fps <= 0) return;
        var nextFps = Math.Clamp(fps, 1, 120);
        Volatile.Write(ref _targetFps, nextFps);
        var nextGop = ComputeGopFrames(nextFps);
        lock (_procLock)
        {
            if (nextGop != _spawnedGop)
            {
                if (_pendingGopSwitchSinceTick == 0) _pendingGopSwitchSinceTick = Environment.TickCount64;
            }
            else
            {
                _pendingGopSwitchSinceTick = 0;
            }
        }
    }

    public void Start(CancellationToken parentCt)
    {
        lock (_procLock)
        {
            if (_disposed) return;
            _cts = CancellationTokenSource.CreateLinkedTokenSource(parentCt);
            SpawnProcessLocked(ActiveEncoder);
        }
    }

    public byte[]? GetLatestKeyframePacket()
    {
        lock (_cacheLock)
        {
            return _latestKeyframePacket;
        }
    }

    public bool TryWriteFrame(byte[] bgraFrame)
    {
        lock (_writeLock)
        {
            Stream? stdin;
            Process? proc;
            lock (_procLock)
            {
                if (_disposed) return false;
                var desiredFps = Math.Clamp(Volatile.Read(ref _targetFps), 1, 120);
                var desiredGop = ComputeGopFrames(desiredFps);
                if (_process is not null && !_process.HasExited
                    && _pendingGopSwitchSinceTick > 0
                    && desiredGop != _spawnedGop
                    && Environment.TickCount64 - _pendingGopSwitchSinceTick >= 500)
                {
                    KillProcessLocked();
                    SpawnProcessLocked(ActiveEncoder);
                }
                proc = _process;
                stdin = _stdin;
            }

            if (proc is null || stdin is null) return false;
            if (proc.HasExited)
            {
                return TryRecoverOrFallback(bgraFrame);
            }

            try
            {
                stdin.Write(bgraFrame, 0, bgraFrame.Length);
                stdin.Flush();
                return true;
            }
            catch
            {
                return TryRecoverOrFallback(bgraFrame);
            }
        }
    }

    public bool TryEncodeFromSource(ICaptureSource source, long frameSeq)
    {
        return false;
    }

    private bool TryRecoverOrFallback(byte[] bgraFrame)
    {
        lock (_procLock)
        {
            if (_disposed || _cts is null || _cts.IsCancellationRequested) return false;

            if (ActiveEncoder == "h264_nvenc" && !_triedFallback && Interlocked.Read(ref _accessUnitsEmitted) == 0)
            {
                _triedFallback = true;
                ActiveEncoder = "libx264";
                KillProcessLocked();
                SpawnProcessLocked(ActiveEncoder);
            }
            else
            {
                EncoderFailed?.Invoke($"ffmpeg_encoder_exited:{ActiveEncoder}");
                return false;
            }
        }

        try
        {
            Stream? stdin;
            lock (_procLock) stdin = _stdin;
            if (stdin is null) return false;
            stdin.Write(bgraFrame, 0, bgraFrame.Length);
            stdin.Flush();
            return true;
        }
        catch
        {
            return false;
        }
    }

    private void SpawnProcessLocked(string encoder)
    {
        var psi = new ProcessStartInfo
        {
            FileName = _ffmpegPath,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };

        var spawnFps = Math.Clamp(Volatile.Read(ref _targetFps), 1, 120);
        var spawnGop = ComputeGopFrames(spawnFps);
        _spawnedFps = spawnFps;
        _spawnedGop = spawnGop;
        _pendingGopSwitchSinceTick = 0;

        var args = psi.ArgumentList;
        args.Add("-hide_banner");
        args.Add("-loglevel");
        args.Add("error");
        args.Add("-fflags");
        args.Add("nobuffer");
        args.Add("-flags");
        args.Add("low_delay");
        args.Add("-max_delay");
        args.Add("0");
        args.Add("-f");
        args.Add("rawvideo");
        args.Add("-pix_fmt");
        args.Add("bgra");
        args.Add("-s");
        args.Add($"{_width}x{_height}");
        args.Add("-r");
        args.Add(spawnFps.ToString());
        args.Add("-i");
        args.Add("pipe:0");
        args.Add("-c:v");
        args.Add(encoder);

        if (encoder == "h264_nvenc")
        {
            args.Add("-preset");
            args.Add("p1");
            args.Add("-tune");
            args.Add("ull");
            args.Add("-delay");
            args.Add("0");
            args.Add("-zerolatency");
            args.Add("1");
            args.Add("-rc-lookahead");
            args.Add("0");
            args.Add("-no-scenecut");
            args.Add("1");
            args.Add("-rc");
            args.Add("cbr");
            args.Add("-b:v");
            args.Add("10M");
            args.Add("-maxrate");
            args.Add("10M");
            args.Add("-bufsize");
            args.Add("1M");
        }
        else
        {
            args.Add("-preset");
            args.Add("ultrafast");
            args.Add("-tune");
            args.Add("zerolatency");
            args.Add("-b:v");
            args.Add("8M");
        }

        args.Add("-profile:v");
        args.Add("baseline");
        args.Add("-bf");
        args.Add("0");
        args.Add("-g");
        args.Add(spawnGop.ToString());
        args.Add("-pix_fmt");
        args.Add("yuv420p");
        args.Add("-flush_packets");
        args.Add("1");
        args.Add("-f");
        args.Add("flv");
        args.Add("pipe:1");

        var taskGen = Interlocked.Increment(ref _encoderGen);
        lock (_cacheLock)
        {
            _lastSps = null;
            _lastPps = null;
            _latestKeyframePacket = null;
        }
        try { _procCts?.Cancel(); } catch { }
        try { _procCts?.Dispose(); } catch { }
        var procCts = CancellationTokenSource.CreateLinkedTokenSource(_cts!.Token);
        _procCts = procCts;

        var proc = Process.Start(psi) ?? throw new InvalidOperationException("Failed to start ffmpeg process");
        proc.ErrorDataReceived += (_, e) => { if (!string.IsNullOrWhiteSpace(e.Data)) Console.Error.WriteLine($"[wgc-ffmpeg] {e.Data}"); };
        proc.BeginErrorReadLine();

        _process = proc;
        _stdin = proc.StandardInput.BaseStream;
        var stdout = proc.StandardOutput.BaseStream;
        var ct = procCts.Token;
        _stdoutTask = Task.Run(() => ReadFlvStreamAsync(stdout, taskGen, procCts, ct), ct);
    }

    private static async Task<bool> ReadExactlyAsync(Stream stream, byte[] buffer, int count, CancellationToken ct)
    {
        var offset = 0;
        while (offset < count)
        {
            var n = await stream.ReadAsync(buffer.AsMemory(offset, count - offset), ct).ConfigureAwait(false);
            if (n <= 0) return false;
            offset += n;
        }
        return true;
    }

    private bool IsCurrentGeneration(long taskGen, CancellationToken ct) =>
        !_disposed && !ct.IsCancellationRequested && taskGen == Volatile.Read(ref _encoderGen);

    private async Task ReadFlvStreamAsync(Stream stdout, long taskGen, CancellationTokenSource procCts, CancellationToken ct)
    {
        var header = new byte[9];
        var tagHeader = new byte[15]; // 4B prevTagSize + 11B FLV tag header
        var tagBuf = new byte[524288];
        var currentAu = new MemoryStream(262144);
        var nalLengthSize = 4;

        try
        {
            if (!await ReadExactlyAsync(stdout, header, 9, ct).ConfigureAwait(false)) return;
            var headerSize = BinaryPrimitives.ReadInt32BigEndian(header.AsSpan(5, 4));
            if (headerSize > 9)
            {
                var extra = headerSize - 9;
                if (extra > tagBuf.Length) tagBuf = new byte[extra];
                if (!await ReadExactlyAsync(stdout, tagBuf, extra, ct).ConfigureAwait(false)) return;
            }

            while (IsCurrentGeneration(taskGen, ct))
            {
                if (!await ReadExactlyAsync(stdout, tagHeader, 15, ct).ConfigureAwait(false)) break;
                var tagType = tagHeader[4];
                var dataSize = (tagHeader[5] << 16) | (tagHeader[6] << 8) | tagHeader[7];
                if (dataSize <= 0) continue;

                if (dataSize > tagBuf.Length)
                {
                    tagBuf = new byte[Math.Max(dataSize, tagBuf.Length * 2)];
                }
                if (!await ReadExactlyAsync(stdout, tagBuf, dataSize, ct).ConfigureAwait(false)) break;

                if (!IsCurrentGeneration(taskGen, ct)) break;
                if (tagType == 0x09 && dataSize >= 5)
                {
                    ProcessFlvVideoTag(tagBuf.AsSpan(0, dataSize), currentAu, ref nalLengthSize, taskGen, ct);
                }
            }
        }
        catch (OperationCanceledException)
        {
            // 正常关闭
        }
        catch
        {
            // 读取管道结束
        }
        finally
        {
            try { procCts.Cancel(); } catch { }
        }
    }

    private void ProcessFlvVideoTag(ReadOnlySpan<byte> payload, MemoryStream currentAu, ref int nalLengthSize, long taskGen, CancellationToken ct)
    {
        var codecId = payload[0] & 0x0F;
        if (codecId != 7 || payload.Length < 5) return; // Only AVC (H.264)

        var avcPacketType = payload[1];
        var data = payload.Slice(5);
        if (avcPacketType == 0)
        {
            ParseAvcDecoderConfig(data, ref nalLengthSize, taskGen, ct);
            return;
        }
        if (avcPacketType != 1 || data.Length <= nalLengthSize) return;

        currentAu.SetLength(0);
        var auHasVcl = false;
        var auIsKey = (payload[0] >> 4) == 1;
        var auHasSps = false;
        var auHasPps = false;

        var offset = 0;
        while (offset + nalLengthSize <= data.Length)
        {
            if (!IsCurrentGeneration(taskGen, ct)) return;
            var naluLen = 0;
            for (var b = 0; b < nalLengthSize; b++)
            {
                naluLen = (naluLen << 8) | data[offset + b];
            }
            offset += nalLengthSize;
            if (naluLen <= 0 || offset + naluLen > data.Length) break;

            var nal = data.Slice(offset, naluLen);
            offset += naluLen;
            var nalType = nal[0] & 0x1F;
            var annexB = new byte[4 + naluLen];
            annexB[0] = 0;
            annexB[1] = 0;
            annexB[2] = 0;
            annexB[3] = 1;
            nal.CopyTo(annexB.AsSpan(4));

            if (nalType == 7)
            {
                lock (_cacheLock)
                {
                    if (!IsCurrentGeneration(taskGen, ct)) return;
                    _lastSps = annexB;
                }
                auHasSps = true;
            }
            else if (nalType == 8)
            {
                lock (_cacheLock)
                {
                    if (!IsCurrentGeneration(taskGen, ct)) return;
                    _lastPps = annexB;
                }
                auHasPps = true;
            }
            else if (nalType == 5)
            {
                auIsKey = true;
                auHasVcl = true;
            }
            else if (nalType == 1)
            {
                auHasVcl = true;
            }

            currentAu.Write(annexB);
        }

        if (auHasVcl && currentAu.Length > 0 && IsCurrentGeneration(taskGen, ct))
        {
            FlushAccessUnit(currentAu, auIsKey, auHasSps, auHasPps, taskGen, ct);
        }
    }

    private void ParseAvcDecoderConfig(ReadOnlySpan<byte> cfg, ref int nalLengthSize, long taskGen, CancellationToken ct)
    {
        if (cfg.Length < 7) return;
        nalLengthSize = (cfg[4] & 0x03) + 1;
        var pos = 5;
        var numSps = cfg[pos++] & 0x1F;
        for (var i = 0; i < numSps && pos + 2 <= cfg.Length; i++)
        {
            var len = BinaryPrimitives.ReadUInt16BigEndian(cfg.Slice(pos, 2));
            pos += 2;
            if (pos + len > cfg.Length) return;
            var sps = new byte[4 + len];
            sps[3] = 1;
            cfg.Slice(pos, len).CopyTo(sps.AsSpan(4));
            lock (_cacheLock)
            {
                if (!IsCurrentGeneration(taskGen, ct)) return;
                _lastSps = sps;
            }
            pos += len;
        }
        if (pos >= cfg.Length) return;
        var numPps = cfg[pos++];
        for (var i = 0; i < numPps && pos + 2 <= cfg.Length; i++)
        {
            var len = BinaryPrimitives.ReadUInt16BigEndian(cfg.Slice(pos, 2));
            pos += 2;
            if (pos + len > cfg.Length) return;
            var pps = new byte[4 + len];
            pps[3] = 1;
            cfg.Slice(pos, len).CopyTo(pps.AsSpan(4));
            lock (_cacheLock)
            {
                if (!IsCurrentGeneration(taskGen, ct)) return;
                _lastPps = pps;
            }
            pos += len;
        }
    }

    private void FlushAccessUnit(MemoryStream currentAu, bool isKey, bool hasSps, bool hasPps, long taskGen, CancellationToken ct)
    {
        var auLen = (int)currentAu.Length;
        if (auLen <= 0 || !IsCurrentGeneration(taskGen, ct)) return;

        byte[]? spsPrefix;
        byte[]? ppsPrefix;
        lock (_cacheLock)
        {
            if (!IsCurrentGeneration(taskGen, ct)) return;
            spsPrefix = (isKey && !hasSps) ? _lastSps : null;
            ppsPrefix = (isKey && !hasPps) ? _lastPps : null;
        }
        var prefixLen = (spsPrefix?.Length ?? 0) + (ppsPrefix?.Length ?? 0);

        var packet = new byte[10 + prefixLen + auLen];
        packet[0] = 0x01;
        packet[1] = (byte)(isKey ? 0x01 : 0x00);
        BinaryPrimitives.WriteUInt16LittleEndian(packet.AsSpan(2, 2), (ushort)_width);
        BinaryPrimitives.WriteUInt16LittleEndian(packet.AsSpan(4, 2), (ushort)_height);
        BinaryPrimitives.WriteUInt32LittleEndian(packet.AsSpan(6, 4), (uint)_clock.ElapsedMilliseconds);

        var offset = 10;
        if (spsPrefix is not null)
        {
            Buffer.BlockCopy(spsPrefix, 0, packet, offset, spsPrefix.Length);
            offset += spsPrefix.Length;
        }
        if (ppsPrefix is not null)
        {
            Buffer.BlockCopy(ppsPrefix, 0, packet, offset, ppsPrefix.Length);
            offset += ppsPrefix.Length;
        }
        Buffer.BlockCopy(currentAu.GetBuffer(), 0, packet, offset, auLen);

        lock (_cacheLock)
        {
            if (!IsCurrentGeneration(taskGen, ct)) return;
            if (isKey && _lastSps is not null && _lastPps is not null)
            {
                _latestKeyframePacket = packet;
            }
        }

        if (!IsCurrentGeneration(taskGen, ct)) return;
        var auIdx = Interlocked.Increment(ref _accessUnitsEmitted);
        if (auIdx == 1) Console.Error.WriteLine($"[wgc-diag] first_au enc={ActiveEncoder} key={isKey} bytes={packet.Length}");
        AccessUnitReady?.Invoke(packet, isKey);
    }

    private static int FindStartCode(byte[] buf, int start, int length, out int startCodeLen)
    {
        for (var i = start; i <= length - 3; i++)
        {
            if (buf[i] == 0 && buf[i + 1] == 0)
            {
                if (buf[i + 2] == 1)
                {
                    startCodeLen = 3;
                    return i;
                }
                if (i <= length - 4 && buf[i + 2] == 0 && buf[i + 3] == 1)
                {
                    startCodeLen = 4;
                    return i;
                }
            }
        }
        startCodeLen = 0;
        return -1;
    }

    private void KillProcessLocked()
    {
        Interlocked.Increment(ref _encoderGen);
        try { _procCts?.Cancel(); } catch { }
        try { _procCts?.Dispose(); } catch { }
        _procCts = null;

        lock (_cacheLock)
        {
            _lastSps = null;
            _lastPps = null;
            _latestKeyframePacket = null;
        }

        try
        {
            _stdin?.Dispose();
        }
        catch { }
        _stdin = null;

        if (_process is not null)
        {
            try
            {
                if (!_process.HasExited)
                {
                    _process.Kill(entireProcessTree: true);
                }
            }
            catch { }
            try
            {
                _process.Dispose();
            }
            catch { }
            _process = null;
        }
    }

    public void Dispose()
    {
        lock (_procLock)
        {
            if (_disposed) return;
            _disposed = true;
            _cts?.Cancel();
            KillProcessLocked();
            _cts?.Dispose();
            _cts = null;
        }
    }
}
