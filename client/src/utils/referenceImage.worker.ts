export {};
self.onmessage = async ({ data: { file, maxDimension, quality, outputType, maxBytes } }) => {
  let image: ImageBitmap | undefined;
  try {
    image = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const { width: w, height: h } = image;
    let scale = Math.min(1, maxDimension / Math.max(w, h));
    const canvas = new OffscreenCanvas(1, 1);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error();
    for (let round = 0; round < 6; round++) {
      const width = canvas.width = Math.max(1, Math.round(w * scale));
      const height = canvas.height = Math.max(1, Math.round(h * scale));
      ctx.imageSmoothingQuality = 'high';
      if (outputType === 'image/jpeg') {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, width, height);
      }
      ctx.drawImage(image, 0, 0, width, height);
      let size = 0;
      const qualities = outputType === 'image/png' ? [quality] : [quality, ...[0.87, 0.8].filter(q => q < quality)];
      for (const q of qualities) {
        const blob = await canvas.convertToBlob({ type: outputType, quality: q });
        if (!blob.size || blob.type !== outputType) throw Error();
        size = blob.size;
        if (size <= maxBytes) {
          self.postMessage({ blob, width, height });
          return;
        }
      }
      scale *= 0.93 * Math.sqrt(maxBytes / size);
    }
  } catch { /* Main thread selects the compatibility decoder. */ }
  finally { image?.close(); }
  self.postMessage(null);
};
