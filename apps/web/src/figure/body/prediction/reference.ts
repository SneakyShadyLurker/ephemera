import { CARD_LIMITS, PORTRAIT_INPUT_PIXELS } from "@ephemera/core";

/** Bound the decoded size before handing a local second view to the
 * browser. These checks only read the dimensions. The native decoder
 * still validates the bitstream and applies orientation. */
export async function acceptsReference(file: Blob): Promise<boolean> {
  if (file.size < 24 || file.size > CARD_LIMITS.uploadBytes) return false;
  const data = new DataView(await file.slice(0, 1024 * 1024).arrayBuffer());
  let area = 0;
  if (
    data.getUint32(0) === 0x89504e47 &&
    data.getUint32(4) === 0x0d0a1a0a &&
    data.getUint32(12) === 0x49484452
  )
    area = data.getUint32(16) * data.getUint32(20);
  else if (data.getUint16(0) === 0xffd8) {
    for (let i = 2; i + 8 < data.byteLength; ) {
      if (data.getUint8(i++) !== 255) return false;
      while (i + 8 < data.byteLength && data.getUint8(i) === 255) i++;
      const kind = data.getUint8(i++);
      if (kind === 0xda || kind === 0xd9) return false;
      const length = data.getUint16(i);
      if (length < 2) return false;
      if (kind === 0xc0 || kind === 0xc1 || kind === 0xc2) {
        area = data.getUint16(i + 3) * data.getUint16(i + 5);
        break;
      }
      i += length;
    }
  } else if (
    data.byteLength >= 30 &&
    data.getUint32(0) === 0x52494646 &&
    data.getUint32(8) === 0x57454250
  ) {
    switch (data.getUint32(12)) {
      case 0x56503858: // VP8X
        area = (1 + (data.getUint32(23, true) >>> 8)) * (1 + (data.getUint32(26, true) >>> 8));
        break;
      case 0x5650384c: {
        // VP8L
        const packed = data.getUint32(21, true);
        area = (1 + (packed & 16383)) * (1 + ((packed >>> 14) & 16383));
        break;
      }
      case 0x56503820: // VP8
        area = (data.getUint16(26, true) & 16383) * (data.getUint16(28, true) & 16383);
    }
  }
  return area > 0 && area <= PORTRAIT_INPUT_PIXELS;
}

export async function referenceImage(file: Blob): Promise<ImageBitmap | undefined> {
  const image = await createImageBitmap(file);
  if (image.width * image.height > PORTRAIT_INPUT_PIXELS) {
    image.close();
    return;
  }
  return image;
}
