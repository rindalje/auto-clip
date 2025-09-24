import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegPath from '@ffmpeg-installer/ffmpeg';
import ffprobePath from '@ffprobe-installer/ffprobe';
import { config } from '../config.js';
import { ensureDir } from '../utils/fileSystem.js';

// Set ffmpeg and ffprobe paths
ffmpeg.setFfmpegPath(ffmpegPath.path);
ffmpeg.setFfprobePath(ffprobePath.path);

export class TranscriptionService {
  constructor() {
    // No API key needed for local Whisper
    this.whisperScriptPath = path.join(process.cwd(), 'src', 'whisper_processor.py');
  }

  async transcribeVideo(videoPath) {
    try {
      console.log('Starting transcription...');

      // Extract and compress audio
      const audioPath = await this.extractAndCompressAudio(videoPath);
      console.log('Audio extracted and compressed');

      // Check file size and handle chunking if needed
      const audioStats = fs.statSync(audioPath);
      const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25 MB in bytes

      let finalTranscription;

      if (audioStats.size > MAX_FILE_SIZE) {
        console.log(`Audio file too large (${Math.round(audioStats.size / 1024 / 1024)}MB), chunking...`);
        finalTranscription = await this.transcribeInChunks(audioPath);
      } else {
        console.log(`Audio file size OK (${Math.round(audioStats.size / 1024 / 1024)}MB), processing directly`);
        finalTranscription = await this.transcribeSingleFile(audioPath);
      }

      // Cleanup temporary audio file
      if (fs.existsSync(audioPath)) {
        fs.unlinkSync(audioPath);
      }

      console.log('Transcription completed');
      return finalTranscription;

    } catch (error) {
      throw new Error(`Transcription failed: ${error.message}`);
    }
  }

  createSegments(words, segmentLength = 30) {
    const segments = [];
    let currentSegment = {
      start: 0,
      end: 0,
      text: '',
      words: []
    };

    for (let i = 0; i < words.length; i++) {
      const word = words[i];

      if (currentSegment.words.length === 0) {
        currentSegment.start = word.start;
      }

      currentSegment.words.push(word);
      currentSegment.text += word.word + ' ';
      currentSegment.end = word.end;

      // Create new segment if we've reached the time limit or word limit
      const segmentDuration = currentSegment.end - currentSegment.start;
      if (segmentDuration >= segmentLength || currentSegment.words.length >= 50) {
        segments.push({
          ...currentSegment,
          text: currentSegment.text.trim()
        });

        currentSegment = {
          start: word.end,
          end: word.end,
          text: '',
          words: []
        };
      }
    }

    // Add final segment if it has content
    if (currentSegment.words.length > 0) {
      segments.push({
        ...currentSegment,
        text: currentSegment.text.trim()
      });
    }

    return segments;
  }

  findWordTimestamp(words, searchText, approximate = false) {
    const searchWords = searchText.toLowerCase().split(' ');

    for (let i = 0; i <= words.length - searchWords.length; i++) {
      let match = true;

      for (let j = 0; j < searchWords.length; j++) {
        const wordText = words[i + j]?.word?.toLowerCase().trim();
        if (!wordText || (!wordText.includes(searchWords[j]) && (!approximate || !this.fuzzyMatch(wordText, searchWords[j])))) {
          match = false;
          break;
        }
      }

      if (match) {
        return {
          start: words[i].start,
          end: words[i + searchWords.length - 1].end,
          matchedWords: words.slice(i, i + searchWords.length)
        };
      }
    }

    return null;
  }

  fuzzyMatch(word1, word2, threshold = 0.7) {
    const longer = word1.length > word2.length ? word1 : word2;
    const shorter = word1.length > word2.length ? word2 : word1;

    if (longer.length === 0) return 1.0;

    const distance = this.levenshteinDistance(longer, shorter);
    return (longer.length - distance) / longer.length >= threshold;
  }

  levenshteinDistance(str1, str2) {
    const matrix = Array(str2.length + 1).fill().map(() => Array(str1.length + 1).fill(0));

    for (let i = 0; i <= str1.length; i++) matrix[0][i] = i;
    for (let j = 0; j <= str2.length; j++) matrix[j][0] = j;

    for (let j = 1; j <= str2.length; j++) {
      for (let i = 1; i <= str1.length; i++) {
        const cost = str1[i - 1] === str2[j - 1] ? 0 : 1;
        matrix[j][i] = Math.min(
          matrix[j][i - 1] + 1,
          matrix[j - 1][i] + 1,
          matrix[j - 1][i - 1] + cost
        );
      }
    }

    return matrix[str2.length][str1.length];
  }

  async extractAndCompressAudio(videoPath) {
    const audioDir = path.join(config.paths.temp, 'audio');
    await ensureDir(audioDir);

    const audioFileName = `audio_${Date.now()}.wav`;
    const audioPath = path.join(audioDir, audioFileName);

    return new Promise((resolve, reject) => {
      ffmpeg(videoPath)
        .audioCodec('pcm_s16le') // Use PCM codec (universally supported)
        .audioChannels(1)        // Mono to reduce size
        .audioFrequency(16000)   // 16kHz sample rate (good for speech)
        .noVideo()
        .output(audioPath)
        .on('end', () => {
          console.log(`Audio extracted to: ${audioPath}`);
          resolve(audioPath);
        })
        .on('error', (error) => {
          reject(new Error(`Audio extraction failed: ${error.message}`));
        })
        .run();
    });
  }

  async transcribeSingleFile(audioPath) {
    return new Promise((resolve, reject) => {
      const args = [
        this.whisperScriptPath,
        audioPath,
        '--model', this.getWhisperModel(),
        '--language', config.transcription.language
      ];

      const pythonProcess = spawn('python', args);

      let output = '';
      let errorOutput = '';

      pythonProcess.stdout.on('data', (data) => {
        output += data.toString();
      });

      pythonProcess.stderr.on('data', (data) => {
        const message = data.toString();
        console.log(`Whisper: ${message.trim()}`);
        errorOutput += message;
      });

      pythonProcess.on('close', (code) => {
        if (code === 0) {
          try {
            const transcription = JSON.parse(output);

            resolve({
              text: transcription.text,
              words: transcription.words || [],
              segments: this.createSegments(transcription.words || []),
              duration: transcription.duration
            });
          } catch (parseError) {
            reject(new Error(`Failed to parse Whisper output: ${parseError.message}`));
          }
        } else {
          reject(new Error(`Whisper process failed with code ${code}: ${errorOutput}`));
        }
      });

      pythonProcess.on('error', (error) => {
        reject(new Error(`Failed to start Whisper process: ${error.message}`));
      });
    });
  }

  getWhisperModel() {
    // Map from OpenAI API model names to local Whisper model names
    const modelMap = {
      'whisper-1': 'base'
    };

    const configModel = config.transcription.model;
    return modelMap[configModel] || configModel || 'base';
  }

  async transcribeChunkWithTimeout(audioPath, chunkNumber, chunkProcessingTimes, maxRetries = 2) {
    const startTime = Date.now();
    let currentRetry = 0;

    while (currentRetry <= maxRetries) {
      try {
        // Calculate average processing time from previous chunks
        const averageTime = chunkProcessingTimes.length > 0
          ? chunkProcessingTimes.reduce((sum, time) => sum + time, 0) / chunkProcessingTimes.length
          : null;

        const timeoutThreshold = averageTime ? averageTime * 2 : 600000; // 10 min default for first chunk (local processing can be slower)

        // Create a timeout promise
        const timeoutPromise = new Promise((_, reject) => {
          setTimeout(() => {
            reject(new Error(`Chunk ${chunkNumber} timed out after ${Math.round(timeoutThreshold / 1000)}s (2x average: ${averageTime ? Math.round(averageTime / 1000) : 'N/A'}s)`));
          }, timeoutThreshold);
        });

        // Race between transcription and timeout
        const transcriptionPromise = this.transcribeSingleFile(audioPath);
        const result = await Promise.race([transcriptionPromise, timeoutPromise]);

        // If we get here, transcription succeeded
        const processingTime = Date.now() - startTime;
        chunkProcessingTimes.push(processingTime);

        console.log(`✅ Chunk ${chunkNumber} completed in ${Math.round(processingTime / 1000)}s`);
        return result;

      } catch (error) {
        currentRetry++;
        const processingTime = Date.now() - startTime;

        console.log(`⚠️  Chunk ${chunkNumber} error (attempt ${currentRetry}/${maxRetries + 1}): ${error.message}`);

        // If we've exhausted retries, throw the error
        if (currentRetry > maxRetries) {
          console.error(`❌ Chunk ${chunkNumber} failed after ${currentRetry} attempts`);
          throw new Error(`Chunk ${chunkNumber} failed after ${currentRetry} attempts: ${error.message}`);
        }

        // Wait before retry
        const waitTime = 3000 * currentRetry; // 3s, 6s, 9s
        console.log(`⏳ Waiting ${waitTime/1000}s before retry ${currentRetry + 1}...`);
        await new Promise(resolve => setTimeout(resolve, waitTime));
      }
    }
  }


  async transcribeInChunks(audioPath) {
    // Create chunks directory
    const chunksDir = path.join(config.paths.temp, 'audio_chunks');
    await ensureDir(chunksDir);

    try {
      // Get audio duration first
      const duration = await this.getAudioDuration(audioPath);
      const chunkDuration = 10 * 60; // 10 minutes per chunk
      const bufferTime = 60; // 1 minute buffer
      const numChunks = Math.ceil(duration / chunkDuration);

      console.log(`Splitting ${Math.round(duration/60)}min audio into ${numChunks} chunks of ~10min each`);

      // Create audio chunks with buffer
      const chunkPaths = await this.createAudioChunks(audioPath, chunksDir, chunkDuration, bufferTime, numChunks);

      // Transcribe each chunk with timeout detection
      const chunkTranscriptions = [];
      const chunkProcessingTimes = [];

      for (let i = 0; i < chunkPaths.length; i++) {
        console.log(`Transcribing chunk ${i + 1}/${chunkPaths.length}...`);

        const chunkStats = fs.statSync(chunkPaths[i]);
        if (chunkStats.size > 25 * 1024 * 1024) {
          throw new Error(`Chunk ${i + 1} is still too large (${Math.round(chunkStats.size / 1024 / 1024)}MB)`);
        }

        const chunkTranscription = await this.transcribeChunkWithTimeout(chunkPaths[i], i + 1, chunkProcessingTimes);

        // Adjust timestamps for this chunk (accounting for buffer)
        const chunkStartTime = i * chunkDuration;
        this.adjustTimestamps(chunkTranscription, chunkStartTime);

        // Remove buffer overlap from all but first chunk
        if (i > 0) {
          this.removeBufferOverlap(chunkTranscription, bufferTime);
        }

        chunkTranscriptions.push(chunkTranscription);
      }

      // Combine transcriptions
      const combinedTranscription = this.combineTranscriptions(chunkTranscriptions);

      // Cleanup chunk files
      chunkPaths.forEach(chunkPath => {
        if (fs.existsSync(chunkPath)) {
          fs.unlinkSync(chunkPath);
        }
      });

      return combinedTranscription;

    } catch (error) {
      // Cleanup on error
      if (fs.existsSync(chunksDir)) {
        const files = fs.readdirSync(chunksDir);
        files.forEach(file => fs.unlinkSync(path.join(chunksDir, file)));
        fs.rmdirSync(chunksDir);
      }
      throw error;
    }
  }

  async getAudioDuration(audioPath) {
    return new Promise((resolve, reject) => {
      ffmpeg.ffprobe(audioPath, (err, metadata) => {
        if (err) {
          reject(new Error(`Failed to get audio duration: ${err.message}`));
        } else {
          resolve(metadata.format.duration);
        }
      });
    });
  }

  async createAudioChunks(audioPath, chunksDir, chunkDuration, bufferTime, numChunks) {
    const chunkPaths = [];

    for (let i = 0; i < numChunks; i++) {
      const chunkPath = path.join(chunksDir, `chunk_${i.toString().padStart(3, '0')}.wav`);
      const startTime = Math.max(0, i * chunkDuration - (i > 0 ? bufferTime : 0)); // Add buffer to all but first chunk
      const actualDuration = chunkDuration + (i > 0 ? bufferTime : 0); // Add buffer duration

      await new Promise((resolve, reject) => {
        ffmpeg(audioPath)
          .seekInput(startTime)
          .duration(actualDuration)
          .audioCodec('pcm_s16le')
          .audioChannels(1)
          .audioFrequency(16000)
          .output(chunkPath)
          .on('end', resolve)
          .on('error', reject)
          .run();
      });

      chunkPaths.push(chunkPath);
    }

    return chunkPaths;
  }

  adjustTimestamps(transcription, offsetSeconds) {
    // Adjust word timestamps
    if (transcription.words) {
      transcription.words.forEach(word => {
        word.start += offsetSeconds;
        word.end += offsetSeconds;
      });
    }

    // Adjust segment timestamps
    if (transcription.segments) {
      transcription.segments.forEach(segment => {
        segment.start += offsetSeconds;
        segment.end += offsetSeconds;

        if (segment.words) {
          segment.words.forEach(word => {
            word.start += offsetSeconds;
            word.end += offsetSeconds;
          });
        }
      });
    }
  }

  combineTranscriptions(transcriptions) {
    const combinedText = transcriptions.map(t => t.text).join(' ');
    const combinedWords = [];
    const combinedSegments = [];
    let totalDuration = 0;

    transcriptions.forEach(transcription => {
      if (transcription.words) {
        combinedWords.push(...transcription.words);
      }
      if (transcription.segments) {
        combinedSegments.push(...transcription.segments);
      }
      if (transcription.duration) {
        totalDuration += transcription.duration;
      }
    });

    return {
      text: combinedText,
      words: combinedWords,
      segments: this.createSegments(combinedWords), // Recreate segments from combined words
      duration: totalDuration
    };
  }

  removeBufferOverlap(transcription, bufferTime) {
    // Remove words and segments that fall within the buffer overlap period
    if (transcription.words) {
      transcription.words = transcription.words.filter(word => word.start >= bufferTime);
    }

    if (transcription.segments) {
      transcription.segments = transcription.segments.filter(segment => segment.start >= bufferTime);
    }

    // Update text to match filtered words
    if (transcription.words) {
      transcription.text = transcription.words.map(word => word.word).join(' ');
    }
  }
}