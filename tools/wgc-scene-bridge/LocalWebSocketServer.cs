using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Channels;
using System.Threading.Tasks;

namespace ObsidianPrism.WgcBridge;

/// <summary>
/// 严格绑定 127.0.0.1 的 Token 鉴权 WebSocket 服务，支持视频扇出、秒开缓存与双向 JSON 指令。
/// </summary>
internal sealed class LocalWebSocketServer : IDisposable
{
    private const int MaxConcurrentClients = 16;
    private const int MaxClientTextMessageBytes = 65536;
    private static readonly TimeSpan HeaderReadTimeout = TimeSpan.FromSeconds(5);
    private static readonly byte[] UnauthorizedControlBytes =
        Encoding.UTF8.GetBytes("{\"type\":\"error\",\"code\":\"unauthorized_control_command\"}");

    private readonly int _requestedPort;
    private readonly byte[] _expectedStreamTokenHash;
    private readonly byte[] _expectedControlTokenHash;
    private readonly Func<byte[]?> _getKeyframePacket;
    private readonly Action<double, double> _onMouse;
    private readonly Action<string, JsonElement> _onControlCommand;
    private readonly Action<string, int, string> _onBake;

    private TcpListener? _listener;
    private CancellationTokenSource? _cts;
    private readonly ConcurrentDictionary<Guid, ClientSession> _clients = new();
    private int _activeClientCount;
    private bool _disposed;

    public int BoundPort { get; private set; }

    public LocalWebSocketServer(
        int port,
        string token,
        Func<byte[]?> getKeyframePacket,
        Action<double, double> onMouse,
        Action<string, JsonElement> onControlCommand,
        Action<string, int, string> onBake)
        : this(port, token, string.Empty, getKeyframePacket, onMouse, onControlCommand, onBake)
    {
    }

    public LocalWebSocketServer(
        int port,
        string token,
        string controlToken,
        Func<byte[]?> getKeyframePacket,
        Action<double, double> onMouse,
        Action<string, JsonElement> onControlCommand,
        Action<string, int, string> onBake)
    {
        _requestedPort = port;
        _expectedStreamTokenHash = string.IsNullOrEmpty(token)
            ? Array.Empty<byte>()
            : SHA256.HashData(Encoding.UTF8.GetBytes(token));
        _expectedControlTokenHash = string.IsNullOrEmpty(controlToken)
            ? Array.Empty<byte>()
            : SHA256.HashData(Encoding.UTF8.GetBytes(controlToken));
        _getKeyframePacket = getKeyframePacket;
        _onMouse = onMouse;
        _onControlCommand = onControlCommand;
        _onBake = onBake;
    }

    public void Start(CancellationToken parentCt)
    {
        _cts = CancellationTokenSource.CreateLinkedTokenSource(parentCt);
        _listener = new TcpListener(IPAddress.Loopback, _requestedPort);
        _listener.Start();
        BoundPort = ((IPEndPoint)_listener.LocalEndpoint).Port;
        _ = Task.Run(() => AcceptLoopAsync(_cts.Token), _cts.Token);
    }

    public void BroadcastVideoPacket(byte[] packet, bool isKey)
    {
        foreach (var kvp in _clients)
        {
            if (kvp.Value.ReceiveVideo)
            {
                kvp.Value.EnqueueVideo(packet, isKey);
            }
        }
    }

    public void BroadcastControlTextJson(string json)
    {
        var bytes = Encoding.UTF8.GetBytes(json);
        foreach (var kvp in _clients)
        {
            if (kvp.Value.IsControlAuthorized)
            {
                kvp.Value.EnqueueText(bytes);
            }
        }
    }

    private async Task AcceptLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested && _listener is not null)
        {
            try
            {
                var tcp = await _listener.AcceptTcpClientAsync(ct).ConfigureAwait(false);
                if (Interlocked.Increment(ref _activeClientCount) > MaxConcurrentClients)
                {
                    Interlocked.Decrement(ref _activeClientCount);
                    try { tcp.Close(); } catch { }
                    continue;
                }
                _ = Task.Run(async () =>
                {
                    try
                    {
                        await HandleClientAsync(tcp, ct).ConfigureAwait(false);
                    }
                    finally
                    {
                        Interlocked.Decrement(ref _activeClientCount);
                    }
                }, CancellationToken.None);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (ObjectDisposedException)
            {
                break;
            }
            catch
            {
                // 单次连接异常不影响监听主循环
            }
        }
    }

    private async Task HandleClientAsync(TcpClient tcp, CancellationToken ct)
    {
        var clientId = Guid.NewGuid();
        WebSocket? ws = null;
        ClientSession? session = null;
        try
        {
            tcp.NoDelay = true;
            using var stream = tcp.GetStream();
            var requestText = await ReadHttpHeaderAsync(stream, ct).ConfigureAwait(false);
            if (requestText is null)
            {
                tcp.Close();
                return;
            }

            if (!TryValidateUpgradeRequest(
                requestText,
                out var wsKey,
                out var statusCode,
                out var statusText,
                out var isControlAuthorized,
                out var isControlEndpoint))
            {
                var errResp = Encoding.ASCII.GetBytes($"HTTP/1.1 {statusCode} {statusText}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
                await stream.WriteAsync(errResp, ct).ConfigureAwait(false);
                tcp.Close();
                return;
            }

            var acceptKey = ComputeWebSocketAccept(wsKey);
            var okResp = Encoding.ASCII.GetBytes(
                "HTTP/1.1 101 Switching Protocols\r\n" +
                "Upgrade: websocket\r\n" +
                "Connection: Upgrade\r\n" +
                $"Sec-WebSocket-Accept: {acceptKey}\r\n\r\n");
            await stream.WriteAsync(okResp, ct).ConfigureAwait(false);
            await stream.FlushAsync(ct).ConfigureAwait(false);

            ws = WebSocket.CreateFromStream(stream, isServer: true, subProtocol: null, keepAliveInterval: TimeSpan.FromSeconds(15));
            session = new ClientSession(ws, isControlAuthorized, receiveVideo: !isControlEndpoint);
            _clients[clientId] = session;

            // 秒开缓存：仅流订阅端下发最新 SPS/PPS+IDR
            if (session.ReceiveVideo)
            {
                var cachedIdr = _getKeyframePacket();
                if (cachedIdr is not null)
                {
                    session.EnqueueVideo(cachedIdr, isKey: true);
                }
            }

            using var sessionCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            var sendTask = session.RunSendLoopAsync(sessionCts.Token);
            var recvTask = RunReceiveLoopAsync(session, ws, sessionCts.Token);
            await Task.WhenAny(sendTask, recvTask).ConfigureAwait(false);
            sessionCts.Cancel();
            await Task.WhenAll(IgnoreErrors(sendTask), IgnoreErrors(recvTask)).ConfigureAwait(false);
        }
        catch
        {
            // 客户端断开连接
        }
        finally
        {
            _clients.TryRemove(clientId, out _);
            session?.Dispose();
            ws?.Dispose();
            tcp.Dispose();
        }
    }

    private async Task RunReceiveLoopAsync(ClientSession session, WebSocket ws, CancellationToken ct)
    {
        var buffer = new byte[16384];
        using var msgBuf = new MemoryStream();

        while (!ct.IsCancellationRequested && ws.State == WebSocketState.Open)
        {
            var res = await ws.ReceiveAsync(buffer.AsMemory(0, buffer.Length), ct).ConfigureAwait(false);
            if (res.MessageType == WebSocketMessageType.Close)
            {
                await session.CloseOutputSafeAsync(WebSocketCloseStatus.NormalClosure, "bye").ConfigureAwait(false);
                break;
            }

            if (res.MessageType != WebSocketMessageType.Text) continue;
            if (msgBuf.Length + res.Count > MaxClientTextMessageBytes)
            {
                msgBuf.SetLength(0);
                await session.CloseOutputSafeAsync(WebSocketCloseStatus.MessageTooBig, "message_too_big").ConfigureAwait(false);
                break;
            }

            msgBuf.Write(buffer, 0, res.Count);
            if (!res.EndOfMessage) continue;

            var json = Encoding.UTF8.GetString(msgBuf.GetBuffer(), 0, (int)msgBuf.Length);
            msgBuf.SetLength(0);
            DispatchClientCommand(session, json);
        }
    }

    private void DispatchClientCommand(ClientSession session, string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (!root.TryGetProperty("type", out var typeProp)) return;
            var type = typeProp.GetString();

            switch (type)
            {
                case "mouse":
                    if (root.TryGetProperty("nx", out var nxProp) && root.TryGetProperty("ny", out var nyProp)
                        && nxProp.TryGetDouble(out var nx) && nyProp.TryGetDouble(out var ny)
                        && double.IsFinite(nx) && double.IsFinite(ny))
                    {
                        _onMouse(nx, ny);
                    }
                    break;
                case "bake":
                case "cancel_bake":
                case "prepare_switch":
                case "rebind":
                case "pause":
                case "resume":
                case "standby":
                case "throttle":
                case "shutdown":
                    if (!session.IsControlAuthorized)
                    {
                        session.EnqueueText(UnauthorizedControlBytes);
                        return;
                    }
                    if (type == "bake")
                    {
                        var outputPath = root.TryGetProperty("outputPath", out var outProp) && outProp.ValueKind == JsonValueKind.String
                            ? (outProp.GetString() ?? string.Empty)
                            : string.Empty;
                        var duration = root.TryGetProperty("durationSec", out var durProp) && durProp.TryGetInt32(out var d)
                            ? d
                            : 15;
                        var requestId = root.TryGetProperty("requestId", out var reqProp) && reqProp.ValueKind == JsonValueKind.String
                            ? (reqProp.GetString() ?? string.Empty)
                            : string.Empty;
                        _onBake(outputPath, duration, requestId);
                    }
                    else
                    {
                        _onControlCommand(type, root.Clone());
                    }
                    break;
            }
        }
        catch
        {
            // 忽略畸形指令 JSON
        }
    }

    private static async Task<string?> ReadHttpHeaderAsync(NetworkStream stream, CancellationToken ct)
    {
        using var headerCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        headerCts.CancelAfter(HeaderReadTimeout);
        var hct = headerCts.Token;
        var buf = new byte[8192];
        var total = 0;
        while (total < buf.Length)
        {
            int n;
            try
            {
                n = await stream.ReadAsync(buf.AsMemory(total, buf.Length - total), hct).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                return null;
            }
            if (n <= 0) return null;
            total += n;
            var str = Encoding.ASCII.GetString(buf, 0, total);
            var idx = str.IndexOf("\r\n\r\n", StringComparison.Ordinal);
            if (idx >= 0) return str[..idx];
        }
        return null;
    }

    private bool TryValidateUpgradeRequest(
        string rawHeader,
        out string wsKey,
        out int statusCode,
        out string statusText,
        out bool isControlAuthorized,
        out bool isControlEndpoint)
    {
        wsKey = string.Empty;
        statusCode = 400;
        statusText = "Bad Request";
        isControlAuthorized = false;
        isControlEndpoint = false;

        var lines = rawHeader.Split("\r\n", StringSplitOptions.RemoveEmptyEntries);
        if (lines.Length == 0) return false;

        var reqParts = lines[0].Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (reqParts.Length < 2 || !string.Equals(reqParts[0], "GET", StringComparison.OrdinalIgnoreCase))
        {
            statusCode = 405;
            statusText = "Method Not Allowed";
            return false;
        }

        var target = reqParts[1];
        var qIdx = target.IndexOf('?');
        var path = qIdx >= 0 ? target[..qIdx] : target;
        var query = qIdx >= 0 ? target[(qIdx + 1)..] : string.Empty;
        isControlEndpoint = string.Equals(path, "/control", StringComparison.Ordinal);
        if (!isControlEndpoint && !string.Equals(path, "/stream", StringComparison.Ordinal))
        {
            statusCode = 404;
            statusText = "Not Found";
            return false;
        }

        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        for (var i = 1; i < lines.Length; i++)
        {
            var colon = lines[i].IndexOf(':');
            if (colon <= 0) continue;
            headers[lines[i][..colon].Trim()] = lines[i][(colon + 1)..].Trim();
        }

        if (!headers.TryGetValue("Host", out var host) || !IsAllowedLoopbackHost(host))
        {
            statusCode = 403;
            statusText = "Forbidden";
            return false;
        }

        if (headers.TryGetValue("Origin", out var origin) && !IsAllowedOrigin(origin))
        {
            statusCode = 403;
            statusText = "Forbidden";
            return false;
        }

        var token = ExtractQueryParam(query, "token");
        if (string.IsNullOrEmpty(token))
        {
            statusCode = 401;
            statusText = "Unauthorized";
            return false;
        }

        var tokenHash = SHA256.HashData(Encoding.UTF8.GetBytes(token));
        Span<byte> zeroHash = stackalloc byte[32];
        var hasControl = _expectedControlTokenHash.Length == 32;
        var hasStream = _expectedStreamTokenHash.Length == 32;
        var matchedControl = CryptographicOperations.FixedTimeEquals(
            tokenHash,
            hasControl ? _expectedControlTokenHash : zeroHash) & hasControl;
        var matchedStream = CryptographicOperations.FixedTimeEquals(
            tokenHash,
            hasStream ? _expectedStreamTokenHash : zeroHash) & hasStream;

        if (isControlEndpoint)
        {
            if (!matchedControl)
            {
                statusCode = matchedStream ? 403 : 401;
                statusText = matchedStream ? "Forbidden" : "Unauthorized";
                return false;
            }
            isControlAuthorized = true;
        }
        else
        {
            if (!(matchedStream | matchedControl))
            {
                statusCode = 401;
                statusText = "Unauthorized";
                return false;
            }
            isControlAuthorized = matchedControl;
        }

        if (!headers.TryGetValue("Upgrade", out var upgrade) || !string.Equals(upgrade, "websocket", StringComparison.OrdinalIgnoreCase)
            || !headers.TryGetValue("Sec-WebSocket-Key", out var key) || string.IsNullOrWhiteSpace(key))
        {
            return false;
        }

        wsKey = key;
        statusCode = 101;
        statusText = "Switching Protocols";
        return true;
    }

    private bool IsAllowedLoopbackHost(string host)
    {
        if (string.IsNullOrWhiteSpace(host) || BoundPort <= 0) return false;
        var h = host.Trim();
        return h.Equals($"127.0.0.1:{BoundPort}", StringComparison.OrdinalIgnoreCase)
            || h.Equals($"localhost:{BoundPort}", StringComparison.OrdinalIgnoreCase)
            || h.Equals($"[::1]:{BoundPort}", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsAllowedOrigin(string origin)
    {
        if (string.IsNullOrWhiteSpace(origin)) return false;
        if (string.Equals(origin.Trim(), "null", StringComparison.OrdinalIgnoreCase)) return false;
        if (!Uri.TryCreate(origin.Trim(), UriKind.Absolute, out var uri)) return false;

        var scheme = uri.Scheme.ToLowerInvariant();
        if (scheme is "vscode-file" or "app" or "plugin" or "chrome-extension")
        {
            return true;
        }
        if (scheme is "http" or "https")
        {
            var host = uri.Host.Trim().TrimStart('[').TrimEnd(']');
            return host.Equals("127.0.0.1", StringComparison.OrdinalIgnoreCase)
                || host.Equals("localhost", StringComparison.OrdinalIgnoreCase)
                || host.Equals("::1", StringComparison.OrdinalIgnoreCase);
        }
        return false;
    }

    private static string? ExtractQueryParam(string query, string key)
    {
        if (string.IsNullOrEmpty(query)) return null;
        foreach (var pair in query.Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var eq = pair.IndexOf('=');
            if (eq <= 0) continue;
            if (string.Equals(pair[..eq], key, StringComparison.Ordinal))
            {
                return Uri.UnescapeDataString(pair[(eq + 1)..]);
            }
        }
        return null;
    }

    private static string ComputeWebSocketAccept(string key)
    {
        const string wsGuid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
        var hash = SHA1.HashData(Encoding.ASCII.GetBytes(key.Trim() + wsGuid));
        return Convert.ToBase64String(hash);
    }

    private static async Task IgnoreErrors(Task t)
    {
        try { await t.ConfigureAwait(false); } catch { }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _cts?.Cancel();
        try { _listener?.Stop(); } catch { }
        foreach (var kvp in _clients)
        {
            kvp.Value.Complete();
        }
        _clients.Clear();
        _cts?.Dispose();
    }

    private sealed class ClientSession : IDisposable
    {
        private const int MaxVideoQueue = 2;
        private readonly WebSocket _ws;
        private readonly object _lock = new();
        private readonly Queue<byte[]> _textQueue = new();
        private readonly List<(byte[] Payload, bool IsKey)> _videoQueue = new(MaxVideoQueue);
        private readonly SemaphoreSlim _signal = new(0);
        private readonly SemaphoreSlim _wsSendLock = new(1, 1);
        private bool _completed;
        private bool _disposed;
        private bool _waitForKey;

        public bool IsControlAuthorized { get; }
        public bool ReceiveVideo { get; }

        public ClientSession(WebSocket ws, bool isControlAuthorized, bool receiveVideo)
        {
            _ws = ws;
            IsControlAuthorized = isControlAuthorized;
            ReceiveVideo = receiveVideo;
        }

        public void EnqueueVideo(byte[] packet, bool isKey)
        {
            lock (_lock)
            {
                if (_completed || _disposed) return;
                if (_waitForKey)
                {
                    if (!isKey) return;
                    _waitForKey = false;
                }
                if (_videoQueue.Count >= MaxVideoQueue)
                {
                    var dropIdx = -1;
                    for (var i = 0; i < _videoQueue.Count; i++)
                    {
                        if (!_videoQueue[i].IsKey)
                        {
                            dropIdx = i;
                            break;
                        }
                    }
                    if (dropIdx >= 0)
                    {
                        // 丢弃该 delta 及之后残留的同 GOP delta，避免中间缺帧导致解码花屏/报错
                        var tailKeep = new List<(byte[] Payload, bool IsKey)>(MaxVideoQueue);
                        for (var i = 0; i < dropIdx; i++) tailKeep.Add(_videoQueue[i]);
                        for (var i = dropIdx + 1; i < _videoQueue.Count; i++)
                        {
                            if (_videoQueue[i].IsKey) tailKeep.Add(_videoQueue[i]);
                        }
                        _videoQueue.Clear();
                        _videoQueue.AddRange(tailKeep);
                        if (!isKey) { _waitForKey = true; return; }
                    }
                    else
                    {
                        if (!isKey) return;
                        _videoQueue.RemoveAt(0);
                    }
                }
                _videoQueue.Add((packet, isKey));
                _signal.Release();
            }
        }

        public void EnqueueText(byte[] utf8Json)
        {
            lock (_lock)
            {
                if (_completed || _disposed) return;
                _textQueue.Enqueue(utf8Json);
                _signal.Release();
            }
        }

        public void Complete()
        {
            lock (_lock)
            {
                if (_completed || _disposed) return;
                _completed = true;
                _signal.Release();
            }
        }

        private bool TryDequeue(out byte[] payload, out WebSocketMessageType kind)
        {
            lock (_lock)
            {
                if (_textQueue.Count > 0)
                {
                    payload = _textQueue.Dequeue();
                    kind = WebSocketMessageType.Text;
                    return true;
                }
                if (_videoQueue.Count > 0)
                {
                    payload = _videoQueue[0].Payload;
                    _videoQueue.RemoveAt(0);
                    kind = WebSocketMessageType.Binary;
                    return true;
                }
                payload = Array.Empty<byte>();
                kind = WebSocketMessageType.Binary;
                return false;
            }
        }

        public async Task CloseOutputSafeAsync(WebSocketCloseStatus status, string statusDescription)
        {
            Complete();
            await _wsSendLock.WaitAsync().ConfigureAwait(false);
            try
            {
                if (_ws.State == WebSocketState.Open || _ws.State == WebSocketState.CloseReceived)
                {
                    using var timeoutCts = new CancellationTokenSource(1000);
                    await _ws.CloseOutputAsync(status, statusDescription, timeoutCts.Token).ConfigureAwait(false);
                }
            }
            catch { }
            finally
            {
                _wsSendLock.Release();
            }
        }

        public void Dispose()
        {
            lock (_lock)
            {
                if (_disposed) return;
                _disposed = true;
                _completed = true;
                _signal.Dispose();
            }
            _wsSendLock.Dispose();
        }

        public async Task RunSendLoopAsync(CancellationToken ct)
        {
            while (!ct.IsCancellationRequested)
            {
                await _signal.WaitAsync(ct).ConfigureAwait(false);
                while (TryDequeue(out var payload, out var kind))
                {
                    await _wsSendLock.WaitAsync(ct).ConfigureAwait(false);
                    try
                    {
                        if (_ws.State != WebSocketState.Open) return;
                        await _ws.SendAsync(payload.AsMemory(), kind, endOfMessage: true, ct).ConfigureAwait(false);
                    }
                    finally
                    {
                        _wsSendLock.Release();
                    }
                }
                lock (_lock)
                {
                    if (_completed && _textQueue.Count == 0 && _videoQueue.Count == 0) return;
                }
            }
        }
    }
}
