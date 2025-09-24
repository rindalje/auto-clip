import fs from 'fs/promises';
import path from 'path';
import { config } from '../config.js';

export class PromptLoader {
  static async loadPrompt(filename, variables = {}) {
    try {
      const promptPath = path.join(config.paths.prompts, filename);
      let promptContent = await fs.readFile(promptPath, 'utf-8');

      // Replace template variables
      for (const [key, value] of Object.entries(variables)) {
        const regex = new RegExp(`{{${key}}}`, 'g');
        promptContent = promptContent.replace(regex, value);
      }

      return promptContent;
    } catch (error) {
      throw new Error(`Failed to load prompt ${filename}: ${error.message}`);
    }
  }

  static parseClipCount(clipCountStr) {
    if (clipCountStr.includes('-')) {
      // Range format like "3-7"
      const [min, max] = clipCountStr.split('-').map(n => parseInt(n.trim()));
      return { min, max, display: `${min}-${max}` };
    } else {
      // Exact number
      const count = parseInt(clipCountStr);
      return { min: count, max: count, display: count.toString() };
    }
  }
}