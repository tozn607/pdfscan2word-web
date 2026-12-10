import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export interface RenderPdfOptions {
  saveCover: boolean;
  mergePairs: boolean;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

export interface RenderedPdfResult {
  blocks: HTMLCanvasElement[];
  coverBlob: Blob | null;
  totalPages: number;
}

/**
 * Deterministic pixel-level contrast & brightness adjustment (works identically in Chrome, Firefox, Safari).
 * Matches python-ocr bleed-through removal: contrast(1.6), brightness(1.1).
 */
export function applyContrastBrightness(
  canvas: HTMLCanvasElement,
  contrast: number,
  brightness: number
): void {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  const { width, height } = canvas;
  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;

  // Match PIL ImageEnhance.Contrast(img).enhance(c) + Brightness(b)
  // Contrast pivots around 128; Brightness scales pixel values.
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      let v = data[i + c];
      v = (v - 128) * contrast + 128;
      v = v * brightness;
      data[i + c] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }

  ctx.putImageData(imgData, 0, 0);
}

function canvasToBlob(canvas: HTMLCanvasElement, mime = 'image/jpeg', quality = 0.9): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode canvas to Blob.'));
      },
      mime,
      quality
    );
  });
}

export async function renderPdfPages(
  file: File,
  options: RenderPdfOptions
): Promise<RenderedPdfResult> {
  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;

  const totalPages = pdf.numPages;
  const pageCanvases: HTMLCanvasElement[] = [];

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const page = await pdf.getPage(pageNum);
    const baseVp = page.getViewport({ scale: 1 });
    const maxDim = Math.max(baseVp.width, baseVp.height);
    const scale = maxDim > 0 ? Math.min(2.0, 2048 / maxDim) : 2.0;
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Could not acquire 2D canvas context.');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    applyContrastBrightness(canvas, 1.6, 1.1);

    pageCanvases.push(canvas);
    options.onProgress?.(pageNum, totalPages);
  }

  let coverBlob: Blob | null = null;
  let startIdx = 0;

  if (options.saveCover && pageCanvases.length > 0) {
    coverBlob = await canvasToBlob(pageCanvases[0], 'image/jpeg', 0.92);
    startIdx = 1;
  }

  const blocks: HTMLCanvasElement[] = [];
  if (options.mergePairs) {
    for (let i = startIdx; i < pageCanvases.length; i += 2) {
      const left = pageCanvases[i];
      const right = pageCanvases[i + 1];
      if (!right) {
        blocks.push(left);
        continue;
      }
      const merged = document.createElement('canvas');
      merged.width = left.width + right.width;
      merged.height = Math.max(left.height, right.height);
      const ctx = merged.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, merged.width, merged.height);
        ctx.drawImage(left, 0, 0);
        ctx.drawImage(right, left.width, 0);
      }
      blocks.push(merged);
    }
  } else {
    for (let i = startIdx; i < pageCanvases.length; i++) {
      blocks.push(pageCanvases[i]);
    }
  }

  return { blocks, coverBlob, totalPages };
}

/**
 * Applies subtle image transforms on retries to bypass false-positive copyright/safety filters.
 * Returns raw base64 JPEG (without data URL prefix).
 */
export function applyBypassTransform(source: HTMLCanvasElement, attempt: number): string {
  const work = document.createElement('canvas');

  if (attempt === 3 && source.width > 8 && source.height > 8) {
    work.width = source.width - 4;
    work.height = source.height - 4;
    const ctx = work.getContext('2d');
    if (ctx) {
      ctx.drawImage(source, 2, 2, work.width, work.height, 0, 0, work.width, work.height);
    }
  } else {
    work.width = source.width;
    work.height = source.height;
    const ctx = work.getContext('2d');
    if (ctx) {
      ctx.drawImage(source, 0, 0);
    }
    if (attempt === 1) {
      applyContrastBrightness(work, 1.1, 1.0);
    } else if (attempt === 2) {
      applyContrastBrightness(work, 1.0, 0.9);
    } else if (attempt >= 4) {
      applyContrastBrightness(work, 1.2, 1.0);
    }
  }

  const dataUrl = work.toDataURL('image/jpeg', 0.9);
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
}
