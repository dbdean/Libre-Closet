/**
 * Web Worker for centre-padding and downscaling image blobs into square WebP
 * OffscreenCanvas outputs off the main thread so UI spinners stay smooth.
 */
self.addEventListener('message', async (event) => {
  const { id, blob, maxSize = 1080 } = event.data || {};
  try {
    const bitmap = await createImageBitmap(blob);
    const maxDim = Math.max(bitmap.width, bitmap.height);
    const scale = maxDim > maxSize ? maxSize / maxDim : 1;
    const size = Math.round(maxDim * scale);
    const width = Math.round(bitmap.width * scale);
    const height = Math.round(bitmap.height * scale);
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(
      bitmap,
      Math.floor((size - width) / 2),
      Math.floor((size - height) / 2),
      width,
      height,
    );
    bitmap.close();
    const outBlob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.95 });
    self.postMessage({ id, blob: outBlob });
  } catch (err) {
    self.postMessage({ id, error: err?.message || String(err) });
  }
});
