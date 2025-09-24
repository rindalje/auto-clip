import ffmpeg from 'fluent-ffmpeg';
import ffmpegPath from '@ffmpeg-installer/ffmpeg';
import path from 'path';
import fs from 'fs/promises';
import { config } from '../config.js';
import { ensureDir, sanitizeFilename, createShortName } from '../utils/fileSystem.js';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Set the ffmpeg path
ffmpeg.setFfmpegPath(ffmpegPath.path);

export class VideoProcessor {
  constructor() {
    this.outputDir = config.paths.output;
  }

  async createClips(videoPath, clips, videoMetadata, transcription = null, analysis = null) {
    try {
      await ensureDir(this.outputDir);

      console.log(`Creating ${clips.length} clips from video...`);

      const results = [];

      for (let i = 0; i < clips.length; i++) {
        const clip = clips[i];

        if (!clip.actual_start || !clip.actual_end) {
          console.warn(`Skipping clip ${i + 1}: Missing timestamp data`);
          continue;
        }

        try {
          const result = await this.createSingleClipWithRetry(videoPath, clip, i + 1, videoMetadata);
          if (result) {
            // Create folder structure for this clip
            await this.createClipFolder(result, videoMetadata, transcription, analysis, clip);
            results.push(result);
            console.log(`Created clip ${i + 1}/${clips.length}: ${result.filename}`);
          }
        } catch (error) {
          console.error(`Failed to create clip ${i + 1}:`, error.message);
        }
      }

      return results;
    } catch (error) {
      throw new Error(`Video processing failed: ${error.message}`);
    }
  }

  async createSingleClipWithRetry(videoPath, clip, index, videoMetadata, maxRetries = 3) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        console.log(`Creating clip ${index} (attempt ${attempt}/${maxRetries})...`);
        const result = await this.createSingleClip(videoPath, clip, index, videoMetadata, attempt);

        // Validate the created clip
        const isValid = await this.validateClip(result.path);
        if (isValid) {
          return result;
        } else {
          console.warn(`Clip ${index} validation failed (attempt ${attempt}/${maxRetries})`);
          if (attempt === maxRetries) {
            throw new Error(`Clip ${index} failed validation after ${maxRetries} attempts`);
          }
          // Clean up invalid file before retry
          await this.cleanupFile(result.path);
          await new Promise(resolve => setTimeout(resolve, 1000)); // Wait 1s before retry
        }
      } catch (error) {
        console.error(`Attempt ${attempt} failed for clip ${index}:`, error.message);
        
        // If it's a complex filter error, the next attempt will use simpler filter
        if (error.message.includes('complex filters') || error.message.includes('Invalid argument')) {
          console.log(`  → Will retry with simpler filter on attempt ${attempt + 1}`);
        }
        
        if (attempt === maxRetries) {
          throw error;
        }
        await new Promise(resolve => setTimeout(resolve, 2000)); // Wait 2s before retry
      }
    }
    return null;
  }

  async createSingleClip(videoPath, clip, index, videoMetadata, attempt = 1) {
    return new Promise(async (resolve, reject) => {
      try {
        // Add 0.25s buffer to beginning and end
        const buffer = 0.25;
        const startTime = Math.max(0, clip.actual_start - buffer);
        const endTime = clip.actual_end + buffer;
        const duration = endTime - startTime;

        const shortVideoName = createShortName(videoMetadata.title);
        const filename = `${shortVideoName}_c${index}`;

        // Create directory structure: final clips/ShortName/ShortName_cX/
        const videoDir = path.join(this.outputDir, shortVideoName);
        const clipFolderPath = path.join(videoDir, filename);
        await ensureDir(videoDir);
        await ensureDir(clipFolderPath);

        const outputPath = path.join(clipFolderPath, `${filename}.mp4`);

        // Get video info to determine optimal cropping
        const videoInfo = await this.getVideoInfo(videoPath);
        const cropFilter = this.calculateCropFilter(videoInfo);

        console.log(`Processing clip ${index} with ${cropFilter.description}...`);

        // Get the title suggestion from clip data
        const titleText = clip.title_suggestion || `Clip ${index}`;

        const command = ffmpeg(videoPath)
          .seekInput(startTime)
          .duration(duration)
          .videoCodec('libx264')
          .audioCodec('aac')
          .videoBitrate('2000k')
          .audioBitrate('128k')
          .fps(30);

        // Apply enhanced filter with overlays, with progressive simplification on retries
        if (cropFilter.filter) {
          const imagePath = path.join(__dirname, '../../assets/cropped_circle_image.png');
          
          // Use progressively simpler approaches based on attempt number
          if (attempt === 1) {
            // First attempt: Try complex filter with image and text
            try {
              await fs.access(imagePath);
              const complexFilter = this.buildComplexFilter(cropFilter, titleText, config.video.targetWidth, config.video.targetHeight);

              // Validate the filter before using it
              if (!complexFilter || complexFilter.includes('undefined') || complexFilter.includes('null')) {
                throw new Error('Complex filter contains invalid values');
              }

              // Add the image as a second input
              command.input(imagePath);

              // Apply the complex filter - use outputOptions instead of complexFilter + map
              command.outputOptions([
                '-filter_complex', complexFilter,
                '-map', '[final]',
                '-map', '0:a'
              ]);
              console.log(`Attempt ${attempt}: Using complex filter with image and text`);
            } catch (imageError) {
              console.warn(`Attempt ${attempt}: Complex filter failed, falling back to simple crop`);
              command.outputOptions([
                '-vf', `${cropFilter.filter},pad=${config.video.targetWidth}:${config.video.targetHeight}:0:${cropFilter.overlayHeight}:black`
              ]);
            }
          } else if (attempt === 2) {
            // Second attempt: Simple crop with image but no text
            try {
              await fs.access(imagePath);
              command.input(imagePath);
              command.outputOptions([
                '-filter_complex', `[0:v]${cropFilter.filter},pad=${config.video.targetWidth}:${config.video.targetHeight}:0:${cropFilter.overlayHeight}:black[content];[1:v]scale=120:120[logo];[content][logo]overlay=10:85[final]`,
                '-map', '[final]',
                '-map', '0:a'
              ]);
              console.log(`Attempt ${attempt}: Using simple filter with image only`);
            } catch (imageError) {
              console.warn(`Attempt ${attempt}: Image filter failed, using crop only`);
              command.outputOptions([
                '-vf', `${cropFilter.filter},pad=${config.video.targetWidth}:${config.video.targetHeight}:0:${cropFilter.overlayHeight}:black`
              ]);
            }
          } else {
            // Third attempt: Just basic crop, no overlays
            console.log(`Attempt ${attempt}: Using basic crop only`);
            command.outputOptions([
              '-vf', `${cropFilter.filter},pad=${config.video.targetWidth}:${config.video.targetHeight}:0:${cropFilter.overlayHeight}:black`
            ]);
          }
        } else {
          // Fallback for when no crop filter is available
          console.warn('Warning: No crop filter available, using default scaling');
          command.outputOptions([
            '-vf', `scale=${config.video.targetWidth}:${config.video.targetHeight}:force_original_aspect_ratio=decrease,pad=${config.video.targetWidth}:${config.video.targetHeight}:(ow-iw)/2:(oh-ih)/2:black`
          ]);
        }

        command
          .output(outputPath)
          .on('start', (commandLine) => {
            console.log(`Processing clip ${index}: ${commandLine.split(' ').slice(-1)[0]}`);
          })
          .on('progress', (progress) => {
            if (progress.percent) {
              process.stdout.write(`\rClip ${index} progress: ${Math.round(progress.percent)}%`);
            }
          })
          .on('end', () => {
            console.log(`\nClip ${index} completed`);
            resolve({
              filename: `${filename}.mp4`,
              path: outputPath,
              folderPath: clipFolderPath,
              duration: duration,
              clip_data: clip
            });
          })
          .on('error', (error) => {
            // Check if it's a complex filter error and retry with simpler approach
            if (error.message.includes('complex filters') || error.message.includes('Invalid argument')) {
              console.warn(`Complex filter failed for clip ${index}, this will be retried with simpler filter`);
            }
            reject(new Error(`FFmpeg error for clip ${index}: ${error.message}`));
          })
          .run();

      } catch (error) {
        reject(error);
      }
    });
  }

  async validateClip(clipPath) {
    try {
      // Check if file exists
      const stats = await fs.stat(clipPath);

      // Check file size (should be > 1KB for a valid video)
      const minFileSize = 1024; // 1KB minimum
      if (stats.size < minFileSize) {
        console.warn(`Clip validation failed: File size too small (${stats.size} bytes)`);
        return false;
      }

      // Verify it's a valid video file using ffprobe
      return new Promise((resolve) => {
        ffmpeg.ffprobe(clipPath, (err, metadata) => {
          if (err) {
            console.warn(`Clip validation failed: FFprobe error - ${err.message}`);
            resolve(false);
          } else {
            // Check if video has duration and video stream
            const hasValidDuration = metadata.format.duration && metadata.format.duration > 0;
            const hasVideoStream = metadata.streams.some(stream => stream.codec_type === 'video');

            if (!hasValidDuration || !hasVideoStream) {
              console.warn(`Clip validation failed: Invalid video metadata`);
              resolve(false);
            } else {
              console.log(`✅ Clip validated: ${Math.round(stats.size / 1024)}KB, ${Math.round(metadata.format.duration)}s`);
              resolve(true);
            }
          }
        });
      });
    } catch (error) {
      console.warn(`Clip validation failed: ${error.message}`);
      return false;
    }
  }

  async cleanupFile(filePath) {
    try {
      await fs.unlink(filePath);
      console.log(`🗑️ Cleaned up invalid file: ${path.basename(filePath)}`);
    } catch (error) {
      console.warn(`Failed to cleanup file ${filePath}: ${error.message}`);
    }
  }

  calculateCropFilter(videoInfo) {
    const targetAspectRatio = config.video.targetHeight / config.video.targetWidth; // 9/16 = 1.777... (height/width for 9:16)
    const targetWidth = config.video.targetWidth;
    const targetHeight = config.video.targetHeight;
    const cropStrategy = config.video.cropStrategy;

    // Reserve space for overlay content (image + title + padding) - increased for zoomed out effect
    const overlayHeight = 400; // Height reserved for image and title at top (increased from 300 to give more space)
    const contentHeight = targetHeight - overlayHeight; // Remaining height for video content
    const contentWidth = targetWidth;

    if (!videoInfo.video) {
      return {
        filter: `scale=${contentWidth}:${contentHeight}:force_original_aspect_ratio=decrease,pad=${contentWidth}:${contentHeight}:(ow-iw)/2:(oh-ih)/2`,
        description: 'default scaling (no video info)',
        overlayHeight: overlayHeight
      };
    }

    const sourceWidth = videoInfo.video.width;
    const sourceHeight = videoInfo.video.height;
    const sourceAspectRatio = sourceWidth / sourceHeight; // width/height (correct aspect ratio)
    const contentAspectRatio = contentWidth / contentHeight; // width/height for content area

    console.log(`📐 Source: ${sourceWidth}x${sourceHeight} (aspect ratio: ${sourceAspectRatio.toFixed(3)})`);
    console.log(`🎯 Content area: ${contentWidth}x${contentHeight} (aspect ratio: ${contentAspectRatio.toFixed(3)})`);
    console.log(`📍 Crop strategy: ${cropStrategy}`);

    // Scale video to fit within content area with slight zoom for better mobile visibility
    // Use a zoom factor to make content more prominent on mobile screens
    const zoomFactor = 1.15; // 15% zoom in for better visibility
    let scaleWidth, scaleHeight;
    
    // Calculate scale to fit within content area with zoom applied
    if (sourceAspectRatio > contentAspectRatio) {
      // Source is wider than content area, scale by width
      scaleWidth = Math.round(contentWidth * zoomFactor);
      scaleHeight = Math.round(scaleWidth / sourceAspectRatio);
    } else {
      // Source is taller than content area (or same), scale by height
      scaleHeight = Math.round(contentHeight * zoomFactor);
      scaleWidth = Math.round(scaleHeight * sourceAspectRatio);
    }

    // Ensure dimensions don't exceed content area (safety check)
    if (scaleWidth > contentWidth) {
      scaleWidth = contentWidth;
      scaleHeight = Math.round(contentWidth / sourceAspectRatio);
    }
    if (scaleHeight > contentHeight) {
      scaleHeight = contentHeight;
      scaleWidth = Math.round(contentHeight * sourceAspectRatio);
    }

    // Center the zoomed video within the content area
    // With zoom factor, we may have negative padding which creates a crop effect
    const padX = Math.round((contentWidth - scaleWidth) / 2);
    const padY = Math.round((contentHeight - scaleHeight) / 2);

    // For zoomed content, negative padding is expected and creates the crop effect
    // Only use force_original_aspect_ratio if dimensions are severely mismatched
    if (scaleWidth < contentWidth * 0.5 || scaleHeight < contentHeight * 0.5) {
      console.log(`⚠️  Content too small (${scaleWidth}x${scaleHeight}), using force_original_aspect_ratio`);
      return {
        filter: `scale=${contentWidth}:${contentHeight}:force_original_aspect_ratio=decrease,pad=${contentWidth}:${contentHeight}:(ow-iw)/2:(oh-ih)/2:black`,
        description: `auto-scaled to fit content area (${contentWidth}x${contentHeight})`,
        overlayHeight: overlayHeight,
        contentArea: { width: contentWidth, height: contentHeight }
      };
    }

    const zoomDescription = zoomFactor > 1 ? ` with ${Math.round((zoomFactor - 1) * 100)}% zoom` : '';
    return {
      filter: `scale=${scaleWidth}:${scaleHeight},pad=${contentWidth}:${contentHeight}:${padX}:${padY}:black`,
      description: `fitted content (${scaleWidth}x${scaleHeight} in ${contentWidth}x${contentHeight})${zoomDescription}`,
      overlayHeight: overlayHeight,
      contentArea: { width: contentWidth, height: contentHeight }
    };
  }

  calculateHorizontalCropPosition(sourceWidth, cropWidth, strategy) {
    switch (strategy) {
      case 'left':
        return 0;
      case 'right':
        return sourceWidth - cropWidth;
      case 'center':
      default:
        return Math.floor((sourceWidth - cropWidth) / 2);
    }
  }

  calculateVerticalCropPosition(sourceHeight, cropHeight, strategy) {
    switch (strategy) {
      case 'top':
        return 0;
      case 'bottom':
        return sourceHeight - cropHeight;
      case 'center':
      default:
        return Math.floor((sourceHeight - cropHeight) / 2);
    }
  }

  async extractAudio(videoPath) {
    return new Promise((resolve, reject) => {
      const audioPath = path.join(config.paths.temp, 'audio.wav');

      ffmpeg(videoPath)
        .output(audioPath)
        .audioCodec('pcm_s16le')
        .audioFrequency(16000)
        .audioChannels(1)
        .on('end', () => {
          resolve(audioPath);
        })
        .on('error', (error) => {
          reject(new Error(`Audio extraction failed: ${error.message}`));
        })
        .run();
    });
  }

  async createClipFolder(clipResult, videoMetadata, transcription, analysis, clipData) {
    try {
      if (!clipResult.folderPath) return;

      // Save complete transcription as JSON for QA
      if (transcription) {
        const transcriptionPath = path.join(clipResult.folderPath, 'full_transcription.json');
        await fs.writeFile(transcriptionPath, JSON.stringify(transcription, null, 2));
      }

      // Save LLM analysis
      if (analysis) {
        const analysisPath = path.join(clipResult.folderPath, 'llm_analysis.json');
        await fs.writeFile(analysisPath, JSON.stringify(analysis, null, 2));
      }

      // Save clip-specific metadata
      const clipMetadata = {
        video_source: videoMetadata,
        clip_data: clipData,
        timestamps: {
          start: clipData.actual_start,
          end: clipData.actual_end,
          duration: clipData.actual_end - clipData.actual_start
        },
        created_at: new Date().toISOString()
      };

      const metadataPath = path.join(clipResult.folderPath, 'clip_metadata.json');
      await fs.writeFile(metadataPath, JSON.stringify(clipMetadata, null, 2));

      console.log(`📁 Created folder structure for ${clipResult.filename}`);
    } catch (error) {
      console.warn(`Warning: Failed to create folder structure for ${clipResult.filename}: ${error.message}`);
    }
  }

  async getVideoInfo(videoPath) {
    return new Promise((resolve, reject) => {
      ffmpeg.ffprobe(videoPath, (err, metadata) => {
        if (err) {
          reject(new Error(`Failed to get video info: ${err.message}`));
        } else {
          const videoStream = metadata.streams.find(stream => stream.codec_type === 'video');
          const audioStream = metadata.streams.find(stream => stream.codec_type === 'audio');

          resolve({
            duration: metadata.format.duration,
            size: metadata.format.size,
            bitrate: metadata.format.bit_rate,
            video: videoStream ? {
              width: videoStream.width,
              height: videoStream.height,
              fps: eval(videoStream.r_frame_rate),
              codec: videoStream.codec_name
            } : null,
            audio: audioStream ? {
              channels: audioStream.channels,
              sample_rate: audioStream.sample_rate,
              codec: audioStream.codec_name
            } : null
          });
        }
      });
    });
  }

  // Helper function to wrap text for FFmpeg
  wrapText(text, maxWidth = 30) {
    if (text.length <= maxWidth) return text;

    const words = text.split(' ');
    const lines = [];
    let currentLine = '';

    for (const word of words) {
      if ((currentLine + word).length <= maxWidth) {
        currentLine += (currentLine ? ' ' : '') + word;
      } else {
        if (currentLine) lines.push(currentLine);
        currentLine = word;
      }
    }

    if (currentLine) lines.push(currentLine);

    // Join lines with proper FFmpeg newline character for drawtext
    // Use \\n for proper line breaks in FFmpeg drawtext
    return lines.join('\\n');
  }

  // Simple text sanitization for basic FFmpeg filters (fallback)
  sanitizeSimpleText(text) {
    return text
      .replace(/\\/g, '\\\\') // Escape backslashes
      .replace(/'/g, "\\'") // Escape single quotes
      .replace(/"/g, '\\"') // Escape double quotes
      .replace(/:/g, '\\:') // Escape colons
      .replace(/=/g, '\\=') // Escape equals
      .replace(/\[/g, '\\[') // Escape square brackets
      .replace(/\]/g, '\\]') // Escape square brackets
      .substring(0, 100); // Limit length for safety
  }

  buildComplexFilter(cropFilter, titleText, targetWidth, targetHeight) {
    // Debug logging
    console.log('Original title text:', titleText);
    
    // Ultra-simple sanitization - no wrapping for now, just basic cleanup
    const sanitizedTitle = titleText
      .replace(/'/g, "") // Remove single quotes entirely
      .replace(/"/g, "") // Remove double quotes entirely  
      .replace(/[^a-zA-Z0-9\s\-.,!?]/g, "") // Keep only safe characters
      .replace(/\s+/g, " ") // Normalize whitespace
      .trim()
      .substring(0, 60); // Keep it short for single line
    
    console.log('Sanitized title:', sanitizedTitle);

    const overlayHeight = cropFilter.overlayHeight || 300;
    const contentHeight = targetHeight - overlayHeight;

    // Positioning constants
    const imageSize = 120; // Circle image size
    const imageX = 10; // 10px buffer from left edge
    const imageY = 85; // Shifted down by 25px from 60 to 85
    const anonWireX = imageX + imageSize + 20; // Start AnonWire text 20px to the right of the image

    // Build complex filter chain with simplified and more robust syntax
    const filterChain = [
      // Step 1: Apply content cropping and scaling - cropFilter already handles padding to content area
      // Then pad to full target dimensions with overlay space at top
      `[0:v]${cropFilter.filter},pad=${targetWidth}:${targetHeight}:0:${overlayHeight}:black[content]`,

      // Step 2: Scale the circular image to proper size
      `[1:v]scale=${imageSize}:${imageSize}[logo]`,

      // Step 3: Add the logo at left-aligned position with proper buffers
      `[content][logo]overlay=${imageX}:${imageY}[with_logo]`,

      // Step 4: Add @AnonWire text to the right of the circle image (simple text) - reduced size by 20pts
      `[with_logo]drawtext=text=@AnonWire:fontsize=52:fontcolor=white:x=${anonWireX}:y=${imageY + Math.floor(imageSize/2) - 26}[with_wire]`
    ];

    // Only add title text if it's not too complex
    if (sanitizedTitle && sanitizedTitle.length > 0 && sanitizedTitle.length < 100) {
      filterChain.push(
        `[with_wire]drawtext=text=${sanitizedTitle}:fontsize=32:fontcolor=white:x=(w-text_w)/2:y=${imageY + imageSize + 30}[final]`
      );
    } else {
      // If title is problematic, skip it and just use the logo
      filterChain.push(`[with_wire]null[final]`);
    }

    const finalFilter = filterChain.join(';');
    
    // Log the filter for debugging but truncate if too long
    const logFilter = finalFilter.length > 200 ? finalFilter.substring(0, 200) + '...' : finalFilter;
    console.log('Generated complex filter:', logFilter);
    
    // Validate the filter doesn't contain obvious syntax errors
    if (finalFilter.includes('undefined') || finalFilter.includes('null') || finalFilter.includes('NaN')) {
      console.warn('Warning: Complex filter may contain invalid values');
    }
    
    return finalFilter;
  }
}