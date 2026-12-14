import fs from 'node:fs/promises';
import path from 'node:path';
import { processPdf } from './pdf.js';
import { processEpub, imageType } from './epub.js';
import { CHUNK_SIZE } from './tokenize.js';
import { processArticleHtml } from './article.js';

async function shrinkCover(buf) {
  try {
    const { loadImage, createCanvas } = await import('@napi-rs/canvas');
    const img = await loadImage(buf);
    const width = Math.min(600, img.width);
    const height = Math.round((img.height * width) / img.width);
    if (!width || !height) return null;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    return await canvas.encode('jpeg', 82);
  } catch {
    return null;
  }
}

/**
 * Process one uploaded book: extract metadata, text and cover, and write the
 * token chunks to `outDir/content/{n}.json`.
 */
export async function processBook({ format, filePath, outDir }) {
  const data = await fs.readFile(filePath);
  const result =
    format === 'pdf' ? await processPdf(data) : format === 'article' ? processArticleHtml(data.toString('utf8')) : await processEpub(data);

  const contentDir = path.join(outDir, 'content');
  await fs.rm(contentDir, { recursive: true, force: true });
  await fs.mkdir(contentDir, { recursive: true });
  const { tokens } = result;
  for (let i = 0, n = 0; i < tokens.length; i += CHUNK_SIZE, n++) {
    await fs.writeFile(path.join(contentDir, `${n}.json`), JSON.stringify(tokens.slice(i, i + CHUNK_SIZE)));
  }

  let coverFile = null;
  if (result.cover) {
    let buf = Buffer.from(result.cover);
    let ext = imageType(buf);
    if (ext && format === 'epub') {
      const small = await shrinkCover(buf);
      if (small) {
        buf = Buffer.from(small);
        ext = 'jpg';
      }
    }
    if (ext) {
      coverFile = `cover.${ext}`;
      await fs.writeFile(path.join(outDir, coverFile), buf);
    }
  }

  return {
    title: result.title,
    author: result.author,
    language: result.language,
    chapters: result.chapters,
    wordCount: tokens.length,
    chunkSize: CHUNK_SIZE,
    coverFile,
    noText: !!result.noText,
  };
}
