import ytdl from '@distube/ytdl-core';
import fs from 'fs';
import path from 'path';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegPath from '@ffmpeg-installer/ffmpeg';
import ffprobePath from '@ffprobe-installer/ffprobe';
import { config } from '../config.js';
import { ensureDir, sanitizeFilename } from '../utils/fileSystem.js';

// Configure ffmpeg paths
ffmpeg.setFfmpegPath(ffmpegPath.path);
ffmpeg.setFfprobePath(ffprobePath.path);

export class YouTubeDownloader {
  constructor() {
    // ytdl-core doesn't need instantiation
  }

  // Encode URL to valid filename
  encodeUrlToFilename(url) {
    // Remove protocol and convert to Base64, then replace URL-unsafe chars
    const cleanUrl = url.replace(/^https?:\/\//, '');
    return Buffer.from(cleanUrl)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=/g, '');
  }

  // Decode filename back to URL
  decodeFilenameToUrl(filename) {
    try {
      // Reverse the encoding process
      const base64 = filename
        .replace(/-/g, '+')
        .replace(/_/g, '/');

      // Add padding if needed
      const padding = 4 - (base64.length % 4);
      const paddedBase64 = padding === 4 ? base64 : base64 + '='.repeat(padding);

      const decoded = Buffer.from(paddedBase64, 'base64').toString('utf-8');

      // Add protocol back if not present
      return decoded.startsWith('www.') || decoded.startsWith('youtube.com') || decoded.startsWith('youtu.be')
        ? `https://${decoded}`
        : decoded;
    } catch (error) {
      return null; // Invalid filename
    }
  }

  // Check if a URL-based filename exists
  async checkExistingDownload(url, outputDir = config.paths.temp) {
    const encodedFilename = this.encodeUrlToFilename(url);
    const possiblePaths = [
      path.join(outputDir, `${encodedFilename}.mp4`),
      path.join(outputDir, `${encodedFilename}.mkv`),
      path.join(outputDir, `${encodedFilename}.webm`)
    ];

    for (const filePath of possiblePaths) {
      try {
        await fs.promises.access(filePath);
        const stats = await fs.promises.stat(filePath);
        if (stats.size > 1024) { // Increased minimum size from 0 to 1KB
          // Validate file integrity using ffprobe
          const isValid = await this.validateVideoFile(filePath);
          if (isValid) {
            return filePath;
          } else {
            console.warn(`🗑️ Found corrupted file, removing: ${path.basename(filePath)}`);
            await this.cleanupCorruptedFile(filePath);
          }
        }
      } catch (error) {
        // File doesn't exist, continue checking
      }
    }
    return null;
  }

  async downloadVideo(url, outputDir = config.paths.temp) {
    try {
      await ensureDir(outputDir);

      // Check if video already exists
      const existingPath = await this.checkExistingDownload(url, outputDir);
      if (existingPath) {
        console.log(`📁 Found existing download: ${path.basename(existingPath)}`);

        // Get video info to return complete metadata
        const info = await this.getVideoInfo(url);
        console.log(`✅ Using cached video: ${info.title}`);

        return {
          path: existingPath,
          title: info.title,
          duration: parseInt(info.lengthSeconds),
          description: info.description,
          uploader: info.author.name,
          fromCache: true
        };
      }

      // Get video info first
      const info = await this.getVideoInfo(url);

      // Use URL-based filename instead of title
      const encodedFilename = this.encodeUrlToFilename(url);
      const outputPath = path.join(outputDir, `${encodedFilename}.mp4`);

      console.log(`Downloading: ${info.title}`);
      console.log(`Duration: ${this.formatDuration(info.lengthSeconds)} seconds`);
      console.log(`Encoded filename: ${encodedFilename}.mp4`);

      // Try to download with separate streams for best quality
      const result = await this.downloadWithBestQuality(url, outputPath);

      return {
        path: outputPath,
        title: info.title,
        duration: parseInt(info.lengthSeconds),
        description: info.description,
        uploader: info.author.name,
        fromCache: false
      };

    } catch (error) {
      throw new Error(`YouTube download failed: ${error.message}`);
    }
  }

  async downloadWithBestQuality(url, outputPath) {
    return new Promise(async (resolve, reject) => {
      try {
        // Get available formats
        const info = await ytdl.getInfo(url, {
          requestOptions: {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
            }
          }
        });

        // Find best video format (no audio)
        const videoFormats = info.formats
          .filter(format => format.hasVideo && !format.hasAudio)
          .sort((a, b) => (b.height || 0) - (a.height || 0));

        // Find best audio format
        const audioFormats = info.formats
          .filter(format => format.hasAudio && !format.hasVideo)
          .sort((a, b) => (b.audioBitrate || 0) - (a.audioBitrate || 0));

        if (videoFormats.length > 0 && audioFormats.length > 0) {
          console.log(`📺 Best video: ${videoFormats[0].qualityLabel || videoFormats[0].height + 'p'} (${videoFormats[0].container})`);
          console.log(`🎵 Best audio: ${audioFormats[0].audioBitrate}kbps (${audioFormats[0].audioCodec})`);

          // Download and merge separate streams using ffmpeg
          await this.downloadAndMergeStreams(url, videoFormats[0], audioFormats[0], outputPath);
        } else {
          console.log('🔄 Falling back to combined stream...');
          // Fallback to combined stream if separate streams aren't available
          await this.downloadCombinedStream(url, outputPath);
        }

        resolve();
      } catch (error) {
        reject(error);
      }
    });
  }

  async downloadAndMergeStreams(url, videoFormat, audioFormat, outputPath) {
    return new Promise((resolve, reject) => {
      // Create temporary file paths for video and audio
      const tempDir = path.dirname(outputPath);
      const baseName = path.basename(outputPath, '.mp4');
      const tempVideoPath = path.join(tempDir, `${baseName}_video.webm`);
      const tempAudioPath = path.join(tempDir, `${baseName}_audio.webm`);

      let videoDownloaded = false;
      let audioDownloaded = false;
      let hasError = false;

      const checkCompletion = () => {
        if (videoDownloaded && audioDownloaded && !hasError) {
          // Both files downloaded, now merge them
          this.mergeFiles(tempVideoPath, tempAudioPath, outputPath)
            .then(() => {
              // Clean up temp files
              this.cleanupTempFiles([tempVideoPath, tempAudioPath]);
              resolve();
            })
            .catch((error) => {
              this.cleanupTempFiles([tempVideoPath, tempAudioPath, outputPath]);
              reject(error);
            });
        }
      };

      const handleError = (error) => {
        if (!hasError) {
          hasError = true;
          this.cleanupTempFiles([tempVideoPath, tempAudioPath, outputPath]);
          reject(error);
        }
      };

      // Download video stream
      const videoStream = ytdl(url, {
        format: videoFormat,
        requestOptions: {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
          }
        }
      });

      const videoWriteStream = fs.createWriteStream(tempVideoPath);
      videoStream.pipe(videoWriteStream);

      videoStream.on('error', (error) => handleError(new Error(`Video stream error: ${error.message}`)));
      videoWriteStream.on('error', (error) => handleError(new Error(`Video write error: ${error.message}`)));
      videoWriteStream.on('finish', () => {
        console.log('📺 Video stream downloaded');
        videoDownloaded = true;
        checkCompletion();
      });

      // Download audio stream
      const audioStream = ytdl(url, {
        format: audioFormat,
        requestOptions: {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
          }
        }
      });

      const audioWriteStream = fs.createWriteStream(tempAudioPath);
      audioStream.pipe(audioWriteStream);

      audioStream.on('error', (error) => handleError(new Error(`Audio stream error: ${error.message}`)));
      audioWriteStream.on('error', (error) => handleError(new Error(`Audio write error: ${error.message}`)));
      audioWriteStream.on('finish', () => {
        console.log('🎵 Audio stream downloaded');
        audioDownloaded = true;
        checkCompletion();
      });
    });
  }

  async mergeFiles(videoPath, audioPath, outputPath) {
    return new Promise((resolve, reject) => {
      console.log('🔧 Merging video and audio files...');

      const command = ffmpeg()
        .input(videoPath)
        .input(audioPath)
        .videoCodec('copy')
        .audioCodec('aac')
        .outputOptions(['-map 0:v:0', '-map 1:a:0'])
        .output(outputPath)
        .on('start', (commandLine) => {
          console.log('🔧 FFmpeg started:', commandLine);
        })
        .on('progress', (progress) => {
          if (progress.percent) {
            console.log(`⏳ Merge progress: ${Math.round(progress.percent)}%`);
          }
        })
        .on('end', async () => {
          console.log('🔧 Merge completed, validating output...');

          // Validate the merged file
          const isValid = await this.validateVideoFile(outputPath);
          if (isValid) {
            console.log('✅ Merge completed successfully');
            resolve();
          } else {
            // Clean up invalid file
            try {
              await fs.promises.unlink(outputPath);
            } catch (cleanupError) {
              console.warn('Failed to cleanup invalid merge output');
            }
            reject(new Error('Merged file validation failed - output file is corrupted'));
          }
        })
        .on('error', (error) => {
          reject(new Error(`FFmpeg merge error: ${error.message}`));
        });

      command.run();
    });
  }

  cleanupTempFiles(filePaths) {
    filePaths.forEach(filePath => {
      try {
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      } catch (error) {
        console.warn(`Warning: Could not delete temp file ${filePath}`);
      }
    });
  }

  async validateVideoFile(filePath) {
    return new Promise((resolve) => {
      ffmpeg.ffprobe(filePath, (err, metadata) => {
        if (err) {
          console.warn(`Video validation failed: ${err.message}`);
          resolve(false);
        } else {
          // Check if video has duration and at least one stream
          const hasValidDuration = metadata.format.duration && metadata.format.duration > 0;
          const hasStreams = metadata.streams && metadata.streams.length > 0;
          const hasValidFormat = metadata.format && metadata.format.format_name;

          resolve(hasValidDuration && hasStreams && hasValidFormat);
        }
      });
    });
  }

  async cleanupCorruptedFile(filePath) {
    try {
      await fs.promises.unlink(filePath);
      console.log(`✅ Cleaned up corrupted file: ${path.basename(filePath)}`);
    } catch (error) {
      console.warn(`Failed to cleanup corrupted file ${filePath}: ${error.message}`);
    }
  }

  async downloadCombinedStream(url, outputPath) {
    return new Promise((resolve, reject) => {
      const stream = ytdl(url, {
        quality: 'highest',
        filter: format => format.hasVideo && format.hasAudio,
        requestOptions: {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
          }
        }
      });

      const writeStream = fs.createWriteStream(outputPath);

      stream.pipe(writeStream);

      stream.on('error', (error) => {
        if (fs.existsSync(outputPath)) {
          fs.unlinkSync(outputPath);
        }
        reject(new Error(`Download stream error: ${error.message}`));
      });

      writeStream.on('finish', async () => {
        console.log('📦 Download completed, validating file...');

        // Validate the downloaded file
        const isValid = await this.validateVideoFile(outputPath);
        if (isValid) {
          console.log('✅ Combined stream download validated');
          resolve();
        } else {
          // Clean up invalid file
          try {
            if (fs.existsSync(outputPath)) {
              fs.unlinkSync(outputPath);
            }
          } catch (cleanupError) {
            console.warn('Failed to cleanup invalid download');
          }
          reject(new Error('Downloaded file validation failed - file is corrupted'));
        }
      });

      writeStream.on('error', (error) => {
        if (fs.existsSync(outputPath)) {
          fs.unlinkSync(outputPath);
        }
        reject(new Error(`Write stream error: ${error.message}`));
      });
    });
  }

  async getVideoInfo(url) {
    try {
      console.log('Getting video info for:', url);

      // Add better options for getInfo
      const info = await ytdl.getInfo(url, {
        requestOptions: {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
          }
        }
      });

      console.log('Video info received:', {
        title: info.videoDetails.title,
        duration: info.videoDetails.lengthSeconds
      });

      return info.videoDetails;
    } catch (error) {
      console.error('Video info error details:', error);

      // Provide more specific error messages
      if (error.message.includes('Video unavailable')) {
        throw new Error('Video is unavailable or private');
      } else if (error.message.includes('age-restricted')) {
        throw new Error('Video is age-restricted and cannot be downloaded');
      } else if (error.message.includes('Sign in to confirm')) {
        throw new Error('Video requires sign-in to view');
      }

      throw new Error(`Failed to get video info: ${error.message}`);
    }
  }

  async downloadAudioOnly(url, outputDir = config.paths.temp) {
    try {
      await ensureDir(outputDir);

      // Create unique filename for audio
      const encodedFilename = this.encodeUrlToFilename(url);
      const audioPath = path.join(outputDir, `${encodedFilename}_audio.wav`);

      // Check if audio already exists
      try {
        await fs.promises.access(audioPath);
        const stats = await fs.promises.stat(audioPath);
        if (stats.size > 0) {
          console.log(`📁 Found existing audio: ${path.basename(audioPath)}`);
          return audioPath;
        }
      } catch (error) {
        // File doesn't exist, continue with download
      }

      console.log('🎵 Downloading audio stream...');

      // Get video info to find best audio format
      const info = await ytdl.getInfo(url, {
        requestOptions: {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
          }
        }
      });

      // Find best audio format
      const audioFormats = info.formats
        .filter(format => format.hasAudio && !format.hasVideo)
        .sort((a, b) => (b.audioBitrate || 0) - (a.audioBitrate || 0));

      if (audioFormats.length === 0) {
        throw new Error('No audio-only formats available');
      }

      const bestAudio = audioFormats[0];
      console.log(`🎵 Best audio format: ${bestAudio.audioBitrate}kbps (${bestAudio.audioCodec})`);

      // Download audio stream and convert to WAV using ffmpeg
      return new Promise((resolve, reject) => {
        const audioStream = ytdl(url, {
          format: bestAudio,
          requestOptions: {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
            }
          }
        });

        const command = ffmpeg(audioStream)
          .audioCodec('pcm_s16le')
          .audioFrequency(16000)
          .audioChannels(1)
          .format('wav')
          .output(audioPath)
          .on('start', () => {
            console.log('🎵 Converting audio to WAV...');
          })
          .on('progress', (progress) => {
            if (progress.percent) {
              process.stdout.write(`\rAudio progress: ${Math.round(progress.percent)}%`);
            }
          })
          .on('end', () => {
            console.log('\n✅ Audio extraction completed');
            resolve(audioPath);
          })
          .on('error', (error) => {
            // Clean up partial file
            if (fs.existsSync(audioPath)) {
              fs.unlinkSync(audioPath);
            }
            reject(new Error(`Audio extraction failed: ${error.message}`));
          });

        audioStream.on('error', (error) => {
          reject(new Error(`Audio stream error: ${error.message}`));
        });

        command.run();
      });

    } catch (error) {
      throw new Error(`Audio download failed: ${error.message}`);
    }
  }

  formatDuration(seconds) {
    if (!seconds) return 'Unknown';
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);

    if (hours > 0) {
      return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${minutes}:${secs.toString().padStart(2, '0')}`;
  }
}