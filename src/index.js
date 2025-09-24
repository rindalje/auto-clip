import { YouTubeDownloader } from './services/youtube.js';
import { TranscriptionService } from './services/transcription.js';
import { ContentAnalysisService } from './services/contentAnalysis.js';
import { VideoProcessor } from './services/videoProcessor.js';
import { CaptionGenerator } from './services/captionGenerator.js';
import { config } from './config.js';
import { ensureDir, cleanupTempFiles } from './utils/fileSystem.js';
import path from 'path';
import fs from 'fs/promises';

export class AutoClipPipeline {
  constructor() {
    this.youtube = new YouTubeDownloader();
    this.transcription = new TranscriptionService();
    this.contentAnalysis = new ContentAnalysisService();
    this.videoProcessor = new VideoProcessor();
    this.captionGenerator = new CaptionGenerator();
  }

  async processLocalVideo(filePath) {
    // Check if file exists
    try {
      await fs.access(filePath);
    } catch (error) {
      throw new Error(`File not found: ${filePath}`);
    }

    // Get file stats and metadata
    const stats = await fs.stat(filePath);
    const fileName = path.basename(filePath, path.extname(filePath));

    return {
      path: filePath,
      title: fileName,
      duration: null, // Will be determined by video processor if needed
      fileSize: stats.size,
      isLocal: true
    };
  }

  async processVideo(input) {
    console.log('🎬 Starting Auto Clip Pipeline...\n');

    try {
      // Ensure directories exist
      await ensureDir(config.paths.temp);
      await ensureDir(config.paths.output);

      let videoData, transcription, analysis;

      // Check if input is a file path or YouTube URL
      if (input.includes('youtube.com') || input.includes('youtu.be')) {
        // Optimized parallel processing for YouTube videos
        console.log('📥 Step 1: Starting optimized parallel processing...');

        const results = await this.processYouTubeVideoOptimized(input);
        videoData = results.videoData;
        transcription = results.transcription;
        analysis = results.analysis;

        console.log(`✅ Downloaded: ${videoData.title}`);
        console.log(`✅ Transcribed ${transcription.words?.length || 0} words`);
        console.log(`✅ Found ${analysis.clips.length} potential clips\n`);
      } else {
        // Step 1: Process local video file (sequential for local files)
        console.log('📁 Step 1: Processing local video file...');
        videoData = await this.processLocalVideo(input);
        console.log(`✅ Processing: ${videoData.title}\n`);

        // Step 2: Transcribe video
        console.log('🎤 Step 2: Transcribing audio...');
        transcription = await this.transcription.transcribeVideo(videoData.path);
        console.log(`✅ Transcribed ${transcription.words?.length || 0} words\n`);

        // Step 3: Analyze content for clips
        console.log('🧠 Step 3: Analyzing content...');
        analysis = await this.contentAnalysis.analyzeContent(transcription, videoData);
        console.log(`✅ Found ${analysis.clips.length} potential clips\n`);
      }

      // Step 4: Create video clips
      console.log('✂️  Step 4: Creating video clips...');
      const clips = await this.videoProcessor.createClips(videoData.path, analysis.clips, videoData, transcription, analysis);
      console.log(`✅ Created ${clips.length} video clips\n`);

      // Step 5: Generate captions
      console.log('📝 Step 5: Generating captions...');
      const captions = await this.captionGenerator.generateCaptions(transcription, analysis.clips, videoData);
      console.log(`✅ Generated captions for ${captions.length} clips\n`);

      // Summary
      console.log('🎉 Pipeline completed successfully!');
      console.log('📊 Summary:');
      console.log(`   • Source video: ${videoData.title}`);
      console.log(`   • Duration: ${Math.round(videoData.duration)} seconds`);
      console.log(`   • Clips created: ${clips.length}`);
      console.log(`   • Overall viral score: ${analysis.overall_score}/10`);
      console.log(`   • Content type: ${analysis.content_type}`);
      console.log(`   • Output directory: ${config.paths.output}\n`);

      // Cleanup temp files
      await cleanupTempFiles(config.paths.temp);

      return {
        video: videoData,
        transcription,
        analysis,
        clips,
        captions
      };

    } catch (error) {
      console.error('❌ Pipeline failed:', error.message);
      throw error;
    }
  }

  async processYouTubeVideoOptimized(url) {
    console.log('🚀 Starting parallel processing for maximum speed...\n');

    // Start video download and audio extraction in parallel
    const videoDownloadPromise = this.youtube.downloadVideo(url);
    const audioExtractionPromise = this.youtube.downloadAudioOnly(url);

    // Wait for audio to be ready and start transcription immediately
    console.log('🎵 Extracting audio...');
    const audioPath = await audioExtractionPromise;
    console.log('✅ Audio extracted, starting transcription...\n');

    // Start transcription while video is still downloading
    console.log('🎤 Step 2: Transcribing audio (while video downloads)...');
    const transcriptionPromise = this.transcription.transcribeVideo(audioPath);

    // Wait for transcription to complete and start analysis
    const transcription = await transcriptionPromise;
    console.log(`🎤 Transcription completed: ${transcription.words?.length || 0} words\n`);

    // Get basic video metadata for analysis (we need this info)
    const videoInfo = await this.youtube.getVideoInfo(url);
    const basicVideoData = {
      title: videoInfo.title,
      duration: parseInt(videoInfo.lengthSeconds),
      description: videoInfo.description,
      uploader: videoInfo.author.name
    };

    // Start content analysis immediately after transcription
    console.log('🧠 Step 3: Analyzing content (while video downloads)...');
    const analysisPromise = this.contentAnalysis.analyzeContent(transcription, basicVideoData);

    // Now wait for both video download and analysis to complete
    console.log('⏳ Waiting for video download and analysis to complete...\n');
    const [videoData, analysis] = await Promise.all([
      videoDownloadPromise,
      analysisPromise
    ]);

    // Clean up the temporary audio file
    try {
      await fs.unlink(audioPath);
    } catch (error) {
      console.warn('Warning: Could not cleanup temp audio file');
    }

    return {
      videoData,
      transcription,
      analysis
    };
  }
}

// CLI interface
async function main() {
  const args = process.argv.slice(2);

  if (args.length === 0) {
    console.log('Usage: npm start <youtube-url-or-file-path>');
    console.log('Examples:');
    console.log('  YouTube: npm start "https://www.youtube.com/watch?v=dQw4w9WgXcQ"');
    console.log('  Local file: npm start "temp clips/my-video.mp4"');
    console.log('  Local file: npm start "C:/path/to/video.mp4"');
    process.exit(1);
  }

  const input = args[0];

  try {
    const pipeline = new AutoClipPipeline();
    await pipeline.processVideo(input);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

// Run the main function
main();