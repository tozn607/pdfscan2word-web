import {
  deleteCheckpoint,
  getCheckpoint,
  makeCheckpointId,
  saveCheckpoint,
} from './checkpoints';
import { markdownToDocxBlob } from './docxExport';
import { AuthError, EmptyResponseError, ModelFallbackManager } from './gemini';
import { applyBypassTransform, renderPdfPages } from './pdf';
import { buildPrompt, type Language } from './prompts';

export type SpeedTier = 'eco' | 'balanced' | 'turbo';

export const SPEED_CONFIGS: Record<SpeedTier, { threads: number; delayMs: number }> = {
  eco: { threads: 1, delayMs: 2000 },
  balanced: { threads: 3, delayMs: 500 },
  turbo: { threads: 6, delayMs: 0 },
};

export interface CompletedDocument {
  id: string;
  fileName: string;
  docxName: string;
  mdName: string;
  coverName: string | null;
  docxBlob: Blob;
  mdBlob: Blob;
  coverBlob: Blob | null;
  markdown: string;
}

export interface RunOcrOptions {
  files: File[];
  apiKey: string;
  lang: Language;
  solveExercises: boolean;
  saveCover: boolean;
  mergePairs: boolean;
  speed: SpeedTier;
  modelManager: ModelFallbackManager;
  signal: AbortSignal;
  onLog: (msg: string) => void;
  onProgress: (done: number, total: number) => void;
  onFileComplete: (doc: CompletedDocument) => void;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function runOcrQueue(opts: RunOcrOptions): Promise<void> {
  const {
    files,
    apiKey,
    lang,
    solveExercises,
    saveCover,
    mergePairs,
    speed,
    modelManager,
    signal,
    onLog,
    onProgress,
    onFileComplete,
  } = opts;

  const speedCfg = SPEED_CONFIGS[speed] ?? SPEED_CONFIGS.balanced;
  const prompt = buildPrompt(lang, solveExercises);
  const totalFiles = files.length;

  onLog(`[>>>] start: ${totalFiles} pdf file(s) queued.`);

  for (let fileIdx = 0; fileIdx < files.length; fileIdx++) {
    if (signal.aborted) break;
    const file = files[fileIdx];
    const baseName = file.name.replace(/\.pdf$/i, '');
    const suffix = lang === 'vi' ? '_hoanthien' : '_completed';

    onLog(`\n[file ${fileIdx + 1}/${totalFiles}] rendering: ${file.name}...`);

    let rendered;
    try {
      rendered = await renderPdfPages(file, {
        saveCover,
        mergePairs,
        signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') break;
      onLog(`  [x] failed to read pdf: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }

    const { blocks, coverBlob } = rendered;
    const totalBlocks = blocks.length;

    if (totalBlocks === 0) {
      onLog('  [!] no content blocks found in pdf.');
      continue;
    }

    if (coverBlob) {
      onLog(`  [+] cover extracted (${baseName}_cover.jpg)`);
    }
    if (mergePairs) {
      onLog(`  [*] merged page pairs into ${totalBlocks} block(s).`);
    }

    // Check IndexedDB checkpoint
    const cpId = makeCheckpointId(file);
    let resumeAt = 0;
    let fullMarkdown = '';

    try {
      const existing = await getCheckpoint(cpId);
      if (
        existing &&
        existing.totalBlocks === totalBlocks &&
        existing.options.solve === solveExercises &&
        existing.options.cover === saveCover &&
        existing.options.merge === mergePairs &&
        existing.currentBlock > 0 &&
        existing.currentBlock < totalBlocks
      ) {
        resumeAt = existing.currentBlock;
        fullMarkdown = existing.content;
        onLog(`  [*] resuming from saved draft block ${resumeAt}/${totalBlocks}...`);
      }
    } catch {
      // ignore IndexedDB read failure
    }

    onProgress(resumeAt, totalBlocks);

    const resultsMap = new Map<number, string>();
    let nextToSave = resumeAt;
    let nextJobIdx = resumeAt;
    const maxRetries = 10;
    let fatalAuthError: AuthError | null = null;

    const processBlock = async (idx: number): Promise<string | null> => {
      if (signal.aborted || fatalAuthError) return null;
      const canvas = blocks[idx];
      onLog(`    [>] reading block ${idx + 1}/${totalBlocks}...`);

      for (let attempt = 0; attempt < maxRetries; attempt++) {
        if (signal.aborted || fatalAuthError) return null;
        try {
          if (speedCfg.delayMs > 0 && attempt === 0) {
            await sleepAbortable(speedCfg.delayMs * (idx % speedCfg.threads), signal);
          }

          const base64Jpeg = applyBypassTransform(canvas, attempt);
          const res = await modelManager.generateOcr({
            apiKey,
            prompt,
            base64Jpeg,
            signal,
            onLog,
          });

          const namespaced = res.text.replace(/\[\^/g, `[^p${idx}_`);
          onLog(`    [+] block ${idx + 1}/${totalBlocks} done (${res.modelId})`);
          return `\n\n\n\n${namespaced}\n\n`;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return null;
          if (err instanceof AuthError) {
            fatalAuthError = err;
            onLog(`    [!] auth error: ${err.message}`);
            return null;
          }
          if (err instanceof EmptyResponseError) {
            if (attempt >= 5) {
              onLog(`    [!] block ${idx + 1} safety/copyright blocked after ${attempt + 1} tries.`);
              return `\n\n> **[COPYRIGHT/SAFETY BLOCK: PAGE ${idx + 1}]**\n\n`;
            }
            onLog(`    [!] empty response on block ${idx + 1}, trying image bypass (${attempt + 1})...`);
            continue;
          }

          const msg = err instanceof Error ? err.message : String(err);
          onLog(`    [!] block ${idx + 1} error (attempt ${attempt + 1}/${maxRetries}): ${msg}`);
          if (attempt < maxRetries - 1) {
            await sleepAbortable(5000, signal).catch(() => {});
          } else {
            return `\n\n> **[PAGE ${idx + 1} ERROR: ${msg}]**\n\n`;
          }
        }
      }
      return null;
    };

    const worker = async () => {
      while (!signal.aborted && !fatalAuthError) {
        const idx = nextJobIdx++;
        if (idx >= totalBlocks) break;
        const text = await processBlock(idx);
        if (text === null) continue;

        resultsMap.set(idx, text);
        while (resultsMap.has(nextToSave)) {
          fullMarkdown += resultsMap.get(nextToSave)!;
          resultsMap.delete(nextToSave);
          nextToSave++;
          onProgress(nextToSave, totalBlocks);
          try {
            await saveCheckpoint({
              id: cpId,
              fileName: file.name,
              fileSize: file.size,
              lastModified: file.lastModified,
              currentBlock: nextToSave,
              totalBlocks,
              content: fullMarkdown,
              options: {
                solve: solveExercises,
                cover: saveCover,
                merge: mergePairs,
                lang,
              },
              updatedAt: Date.now(),
            });
          } catch {
            // ignore checkpoint write errors
          }
        }
      }
    };

    const workerCount = Math.min(speedCfg.threads, Math.max(1, totalBlocks - resumeAt));
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    if (fatalAuthError) {
      throw fatalAuthError;
    }

    if (signal.aborted) {
      break;
    }

    if (fullMarkdown.trim()) {
      try {
        await deleteCheckpoint(cpId);
      } catch {
        // ignore
      }

      onLog(`  [*] compiling .docx for ${file.name}...`);
      const docxBlob = await markdownToDocxBlob(fullMarkdown);
      const mdBlob = new Blob([fullMarkdown], { type: 'text/markdown;charset=utf-8' });

      onFileComplete({
        id: `${cpId}-${Date.now()}`,
        fileName: file.name,
        docxName: `${baseName}${suffix}.docx`,
        mdName: `${baseName}${suffix}.md`,
        coverName: coverBlob ? `${baseName}_cover.jpg` : null,
        docxBlob,
        mdBlob,
        coverBlob,
        markdown: fullMarkdown,
      });
      onLog(`  [✓] saved ${baseName}${suffix}.docx`);
    }
  }
}
