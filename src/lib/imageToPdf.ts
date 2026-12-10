import heic2any from 'heic2any';
import { PDFDocument } from 'pdf-lib';
import { applyContrastBrightness } from './pdf';

export interface ImageToPdfOptions {
  compress: boolean;
  enhance: boolean;
  onProgress?: (done: number, total: number) => void;
}

function isHeicFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return (
    lower.endsWith('.heic') ||
    lower.endsWith('.heif') ||
    file.type === 'image/heic' ||
    file.type === 'image/heif'
  );
}

async function loadImageElement(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Failed to decode image file.'));
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function imagesToPdfBlob(
  files: File[],
  options: ImageToPdfOptions
): Promise<Blob> {
  if (files.length === 0) {
    throw new Error('No images provided.');
  }

  const pdfDoc = await PDFDocument.create();

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    let sourceBlob: Blob = file;

    if (isHeicFile(file)) {
      const converted = await heic2any({
        blob: file,
        toType: 'image/jpeg',
        quality: 0.9,
      });
      sourceBlob = Array.isArray(converted) ? converted[0] : converted;
    }

    const img = await loadImageElement(sourceBlob);
    let targetW = img.naturalWidth || img.width;
    let targetH = img.naturalHeight || img.height;

    if (options.compress && targetW > 1200) {
      const ratio = 1200 / targetW;
      targetW = 1200;
      targetH = Math.max(1, Math.round(targetH * ratio));
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Could not acquire 2D canvas context.');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    if (options.enhance) {
      applyContrastBrightness(canvas, 1.5, 1.1);
    }

    const jpegBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Failed to encode JPEG.'))),
        'image/jpeg',
        options.compress ? 0.85 : 0.92
      );
    });

    const jpegBytes = await jpegBlob.arrayBuffer();
    const embedded = await pdfDoc.embedJpg(jpegBytes);
    const page = pdfDoc.addPage([embedded.width, embedded.height]);
    page.drawImage(embedded, {
      x: 0,
      y: 0,
      width: embedded.width,
      height: embedded.height,
    });

    options.onProgress?.(i + 1, files.length);
  }

  const pdfBytes = await pdfDoc.save();
  return new Blob([pdfBytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
}
