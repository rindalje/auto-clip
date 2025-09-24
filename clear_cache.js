#!/usr/bin/env node

import fs from 'fs';
import path from 'path';
import os from 'os';

// Function to recursively delete directory
function deleteDirectory(dirPath) {
  if (fs.existsSync(dirPath)) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      console.log(`✅ Deleted: ${dirPath}`);
      return true;
    } catch (error) {
      console.log(`❌ Failed to delete ${dirPath}: ${error.message}`);
      return false;
    }
  } else {
    console.log(`📁 Directory not found: ${dirPath}`);
    return false;
  }
}

// Function to delete files matching pattern
function deleteFilesPattern(dirPath, pattern) {
  if (!fs.existsSync(dirPath)) {
    console.log(`📁 Directory not found: ${dirPath}`);
    return 0;
  }

  let deletedCount = 0;
  try {
    const files = fs.readdirSync(dirPath);
    files.forEach(file => {
      if (file.toLowerCase().includes(pattern.toLowerCase())) {
        const filePath = path.join(dirPath, file);
        try {
          const stats = fs.statSync(filePath);
          if (stats.isDirectory()) {
            fs.rmSync(filePath, { recursive: true, force: true });
          } else {
            fs.unlinkSync(filePath);
          }
          console.log(`✅ Deleted: ${filePath}`);
          deletedCount++;
        } catch (error) {
          console.log(`❌ Failed to delete ${filePath}: ${error.message}`);
        }
      }
    });
  } catch (error) {
    console.log(`❌ Failed to read directory ${dirPath}: ${error.message}`);
  }
  return deletedCount;
}

console.log('🧹 Clearing ytdl-core cache...\n');

const tempDir = os.tmpdir();
console.log(`Temp directory: ${tempDir}`);

// Common cache locations for ytdl-core
const cachePaths = [
  path.join(tempDir, 'ytdl-cache'),
  path.join(tempDir, 'youtube-dl-cache'),
  path.join(tempDir, 'distube-cache'),
  path.join(os.homedir(), '.cache', 'ytdl-core'),
  path.join(os.homedir(), '.cache', 'youtube-dl'),
  path.join(process.env.APPDATA || os.homedir(), 'ytdl-core'),
  path.join(process.env.LOCALAPPDATA || os.homedir(), 'ytdl-core'),
];

let deletedAny = false;

// Try to delete specific cache directories
cachePaths.forEach(cachePath => {
  if (deleteDirectory(cachePath)) {
    deletedAny = true;
  }
});

// Delete any files/folders in temp directory that contain 'ytdl', 'youtube', or 'distube'
console.log('\n🔍 Searching for cache files in temp directory...');
const patterns = ['ytdl', 'youtube', 'distube'];
patterns.forEach(pattern => {
  const count = deleteFilesPattern(tempDir, pattern);
  if (count > 0) {
    deletedAny = true;
    console.log(`✅ Deleted ${count} items matching '${pattern}'`);
  }
});

// Clear Node.js module cache (runtime cache) - not applicable in ES modules
console.log('\n🔄 Module cache clearing not needed in ES modules...');

console.log('\n' + '='.repeat(50));
if (deletedAny) {
  console.log('✅ Cache clearing completed! Try downloading again.');
} else {
  console.log('ℹ️  No cache found to clear. The 403 error might be due to other factors.');
  console.log('\nAdditional troubleshooting steps:');
  console.log('1. Wait a few minutes before trying again');
  console.log('2. Try a different video URL');
  console.log('3. Update @distube/ytdl-core: npm update @distube/ytdl-core');
  console.log('4. Use a VPN if the issue persists');
}
console.log('='.repeat(50));
