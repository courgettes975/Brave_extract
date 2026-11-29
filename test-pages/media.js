// Simulates a streaming player: the media reaches the <video> through a blob: URL, so there is no file URL to download.
fetch('/media/tone-2s.wav')
  .then((r) => r.blob())
  .then((blob) => {
    document.getElementById('streaming').src = URL.createObjectURL(blob);
  });
// Audible output for the recording test (autoplay allowed by the E2E browser flags).
document.getElementById('direct').play().catch(() => {});
