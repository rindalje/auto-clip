import fs from 'fs/promises';
import path from 'path';
import { config } from '../config.js';
import { sanitizeFilename, createShortName } from '../utils/fileSystem.js';

export class CaptionGenerator {
  constructor() {
    this.outputDir = config.paths.output;
  }

  async generateCaptions(transcription, clips, videoMetadata) {
    const results = [];

    for (let i = 0; i < clips.length; i++) {
      const clip = clips[i];

      if (!clip.actual_start || !clip.actual_end) {
        continue;
      }

      const clipTranscription = this.extractClipTranscription(
        transcription,
        clip.actual_start,
        clip.actual_end
      );

      const captions = {
        srt: this.generateSRT(clipTranscription),
        vtt: this.generateVTT(clipTranscription),
        json: this.generateJSON(clipTranscription, clip)
      };

      const shortVideoName = createShortName(videoMetadata.title);
      const filename = `${shortVideoName}_c${i + 1}`;

      // Save caption files
      const captionFiles = await this.saveCaptionFiles(captions, filename, videoMetadata.title);

      results.push({
        clip_index: i + 1,
        files: captionFiles,
        word_count: clipTranscription.words?.length || 0,
        duration: clip.actual_end - clip.actual_start
      });
    }

    return results;
  }

  extractClipTranscription(transcription, startTime, endTime) {
    const clipWords = transcription.words?.filter(
      word => word.start >= startTime && word.end <= endTime
    ) || [];

    // Adjust timestamps to be relative to clip start
    const adjustedWords = clipWords.map(word => ({
      ...word,
      start: Math.max(0, word.start - startTime),
      end: Math.max(0, word.end - startTime)
    }));

    return {
      text: adjustedWords.map(w => w.word).join(' '),
      words: adjustedWords,
      duration: endTime - startTime
    };
  }

  generateSRT(transcription) {
    if (!transcription.words || transcription.words.length === 0) {
      return '';
    }

    let srt = '';
    let index = 1;
    const wordsPerSubtitle = 5; // Group words for readability

    for (let i = 0; i < transcription.words.length; i += wordsPerSubtitle) {
      const wordGroup = transcription.words.slice(i, i + wordsPerSubtitle);
      const startTime = wordGroup[0].start;
      const endTime = wordGroup[wordGroup.length - 1].end;
      const text = wordGroup.map(w => w.word).join(' ');

      srt += `${index}\n`;
      srt += `${this.formatSRTTime(startTime)} --> ${this.formatSRTTime(endTime)}\n`;
      srt += `${text}\n\n`;

      index++;
    }

    return srt;
  }

  generateVTT(transcription) {
    if (!transcription.words || transcription.words.length === 0) {
      return 'WEBVTT\n\n';
    }

    let vtt = 'WEBVTT\n\n';
    const wordsPerSubtitle = 5;

    for (let i = 0; i < transcription.words.length; i += wordsPerSubtitle) {
      const wordGroup = transcription.words.slice(i, i + wordsPerSubtitle);
      const startTime = wordGroup[0].start;
      const endTime = wordGroup[wordGroup.length - 1].end;
      const text = wordGroup.map(w => w.word).join(' ');

      vtt += `${this.formatVTTTime(startTime)} --> ${this.formatVTTTime(endTime)}\n`;
      vtt += `${text}\n\n`;
    }

    return vtt;
  }

  generateJSON(transcription, clipData) {
    return JSON.stringify({
      clip_info: {
        title_suggestion: clipData.title_suggestion,
        viral_score: clipData.viral_score,
        best_platform: clipData.best_platform,
        tags: clipData.tags,
        duration: transcription.duration
      },
      transcription: {
        text: transcription.text,
        word_count: transcription.words?.length || 0,
        words: transcription.words || []
      },
      subtitle_data: {
        srt_segments: this.getSRTSegments(transcription),
        word_level_timing: transcription.words || []
      }
    }, null, 2);
  }

  getSRTSegments(transcription) {
    if (!transcription.words || transcription.words.length === 0) {
      return [];
    }

    const segments = [];
    const wordsPerSubtitle = 5;

    for (let i = 0; i < transcription.words.length; i += wordsPerSubtitle) {
      const wordGroup = transcription.words.slice(i, i + wordsPerSubtitle);
      segments.push({
        start: wordGroup[0].start,
        end: wordGroup[wordGroup.length - 1].end,
        text: wordGroup.map(w => w.word).join(' ')
      });
    }

    return segments;
  }

  async saveCaptionFiles(captions, filename, videoTitle) {
    const files = {};

    try {
      // Extract short video name from filename
      const shortVideoName = filename.replace(/_c\d+$/, '');

      // Create directory structure: final clips/ShortName/ShortName_cX/
      const videoDir = path.join(this.outputDir, shortVideoName);
      const clipDir = path.join(videoDir, filename);

      // Ensure directories exist
      await fs.mkdir(videoDir, { recursive: true });
      await fs.mkdir(clipDir, { recursive: true });

      // Save SRT file in clip directory
      const srtPath = path.join(clipDir, `${filename}.srt`);
      await fs.writeFile(srtPath, captions.srt);
      files.srt = srtPath;

      // Save VTT file in clip directory
      const vttPath = path.join(clipDir, `${filename}.vtt`);
      await fs.writeFile(vttPath, captions.vtt);
      files.vtt = vttPath;

      // Save JSON file with metadata in clip directory
      const jsonPath = path.join(clipDir, `${filename}_data.json`);
      await fs.writeFile(jsonPath, captions.json);
      files.json = jsonPath;

    } catch (error) {
      console.error('Failed to save caption files:', error.message);
    }

    return files;
  }

  formatSRTTime(seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    const ms = Math.floor((seconds % 1) * 1000);

    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')},${ms.toString().padStart(3, '0')}`;
  }

  formatVTTTime(seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    const ms = Math.floor((seconds % 1) * 1000);

    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`;
  }
}