import { parentPort, workerData } from 'node:worker_threads';
import { processBook } from './process-book.js';

// Runs one book-processing job off the main event loop.
try {
  const result = await processBook(workerData);
  parentPort.postMessage({ ok: true, result });
} catch (err) {
  parentPort.postMessage({ ok: false, error: String(err?.message || err).slice(0, 500) });
}
