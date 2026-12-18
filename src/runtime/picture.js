// Logical coordinates stay in CSS pixels for replay and picking. Bound both
// sides of the sandbox by the same raster size, including unusually wide games.
const MAX_EDGE = 4096;
const MAX_PIXELS = 4 * 1024 * 1024;

export function pictureSize(width, height, density = 1) {
  const scale = Math.min(
    density,
    MAX_EDGE / Math.max(width, height),
    Math.sqrt(MAX_PIXELS / (width * height)),
  );
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.min(Math.round(height * scale), Math.floor(MAX_PIXELS / w)));
  return { width: w, height: h };
}

export function sizeRecording(canvas, width, height) {
  // At fractional OS scaling, innerWidth/Height round the iframe to CSS
  // integers. The visual viewport still carries the physical pixel boundary.
  const v = window.visualViewport;
  const size = pictureSize(
    Math.abs(v?.width - width) < 1 ? v.width : width,
    Math.abs(v?.height - height) < 1 ? v.height : height,
    window.devicePixelRatio || 1,
  );
  canvas.width = size.width;
  canvas.height = size.height;
}

export function validPictureSize({ width, height }) {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= MAX_EDGE &&
    height <= MAX_EDGE &&
    width * height <= MAX_PIXELS
  );
}

export function validPicture({ blob, width, height }) {
  // Allow incompressible RGBA plus PNG scanlines and container overhead.
  return (
    validPictureSize({ width, height }) &&
    blob instanceof Blob &&
    blob.type === 'image/png' &&
    blob.size > 0 &&
    blob.size <= width * height * 4 + 65536
  );
}

export async function encodeRecording(canvas) {
  const blob = canvas.convertToBlob
    ? await canvas.convertToBlob({ type: 'image/png' })
    : await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  const shot = { blob, width: canvas.width, height: canvas.height };
  if (!validPicture(shot)) throw Error('录制帧不可用');
  return shot;
}

// Only exported stills use the journal's JPEG format. Keep them within the
// companion attachment limit without imposing that limit on the replay.
const MAX_ATTACHMENT = 1600000;

export function validAttachment(image) {
  return (
    typeof image === 'string' &&
    image.length <= MAX_ATTACHMENT &&
    /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(image)
  );
}

export function attachment(canvas) {
  let image = canvas.toDataURL('image/jpeg', 0.98);
  if (image.length > MAX_ATTACHMENT) image = canvas.toDataURL('image/jpeg', 0.9);
  if (image.length > MAX_ATTACHMENT) {
    const copy = document.createElement('canvas');
    const ratio = Math.sqrt(MAX_ATTACHMENT / image.length) * 0.9;
    copy.width = Math.max(1, Math.floor(canvas.width * ratio));
    copy.height = Math.max(1, Math.floor(canvas.height * ratio));
    copy.getContext('2d').drawImage(canvas, 0, 0, copy.width, copy.height);
    return attachment(copy);
  }
  return { image, width: canvas.width, height: canvas.height };
}
