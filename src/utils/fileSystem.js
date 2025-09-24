import fs from 'fs/promises';
import path from 'path';

export async function ensureDir(dirPath) {
  try {
    await fs.mkdir(dirPath, { recursive: true });
  } catch (error) {
    if (error.code !== 'EEXIST') {
      throw error;
    }
  }
}

export async function cleanupTempFiles(tempDir) {
  try {
    const files = await fs.readdir(tempDir);
    await Promise.all(
      files.map(file => fs.unlink(path.join(tempDir, file)))
    );
  } catch (error) {
    console.warn('Warning: Could not cleanup temp files:', error.message);
  }
}

export function sanitizeFilename(filename, maxLength = 20) {
  return filename
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, maxLength);
}

export function createShortName(title) {
  // Common words to skip
  const skipWords = new Set(['the', 'and', 'for', 'with', 'here', 'why', 'how', 'what', 'show', 'episode', 'part', 'speaks', 'addresses']);

  // Extract meaningful words and create a short identifier
  const words = title
    .replace(/[<>:"/\\|?*_.-]/g, ' ')
    .split(/\s+/)
    .map(word => word.toLowerCase())
    .filter(word => word.length > 2 && !skipWords.has(word))
    .slice(0, 2);

  // If we don't have enough meaningful words, use first 2 words from original
  if (words.length < 2) {
    const fallbackWords = title
      .replace(/[<>:"/\\|?*_.-]/g, ' ')
      .split(/\s+/)
      .filter(word => word.length > 0)
      .slice(0, 2);
    return fallbackWords.join('').slice(0, 10);
  }

  return words.join('').slice(0, 10);
}