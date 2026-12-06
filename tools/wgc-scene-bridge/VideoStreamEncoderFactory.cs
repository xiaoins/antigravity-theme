using System;

namespace ObsidianPrism.WgcBridge;

internal static class VideoStreamEncoderFactory
{
    public static IVideoStreamEncoder Create(
        ICaptureSource captureSource,
        string ffmpegPath,
        string preferredEncoder,
        int width,
        int height,
        int fps)
    {
        if (!string.Equals(preferredEncoder, "libx264", StringComparison.OrdinalIgnoreCase))
        {
            return new MediaFoundationEncoder(
                captureSource,
                ffmpegPath,
                preferredEncoder,
                width,
                height,
                fps);
        }

        return new H264StreamEncoder(ffmpegPath, preferredEncoder, width, height, fps);
    }
}
