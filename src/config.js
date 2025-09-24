import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();

export const config = {
  openai: {
    apiKey: process.env.OPENAI_API_KEY
  },
  paths: {
    output: process.env.CLIPS_OUTPUT_DIR || path.join(__dirname, '../final clips'),
    temp: process.env.TEMP_DIR || path.join(__dirname, '../temp clips'),
    prompts: path.join(__dirname, '../prompts')
  },
  video: {
    maxDuration: 60, // seconds for clips
    minDuration: 15, // seconds for clips
    quality: 'best[height<=720]', // YouTube quality selector
    cropStrategy: process.env.CROP_STRATEGY || 'center', // 'center', 'top', 'bottom'
    targetWidth: 1080,
    targetHeight: 1920
  },
  transcription: {
    model: 'base', // Using base model for better speed on CPU. Options: tiny, base, small, medium, large
    language: 'en'
  },
  analysis: {
    clipCount: process.env.CLIP_COUNT || '3-7', // Number of clips to generate
    promptFile: 'content-analysis.md',
    model: process.env.ANALYSIS_MODEL || 'gpt-4' // Model for content analysis
  }
};