# Auto Clip - Lightweight Video Clip Automation Pipeline

A lightweight, open-source pipeline for automatically extracting viral-worthy clips from YouTube videos using AI-powered content analysis.

## Features

- ✅ **YouTube Video Downloads** - Download videos with optimal quality
- ✅ **Speech-to-Text with Timestamps** - Word-level precision using OpenAI Whisper
- ✅ **AI Content Analysis** - LLM-powered identification of viral clips
- ✅ **Automatic Video Trimming** - Precise clip extraction with FFmpeg
- ✅ **Caption Generation** - SRT, VTT, and JSON caption formats
- ✅ **Social Media Optimization** - 9:16 aspect ratio for TikTok/Instagram

## Quick Start

### Prerequisites

- Node.js 18+
- FFmpeg (automatically installed via package)
- OpenAI API key

### Installation

1. Clone or copy the project files
2. Install dependencies:
```bash
npm install
```

3. Set up environment variables:
```bash
cp .env.example .env
```

4. Edit `.env` and add your OpenAI API key:
```
OPENAI_API_KEY=your_openai_api_key_here
```

### Usage

Process a YouTube video:
```bash
npm start "https://www.youtube.com/watch?v=VIDEO_ID"
```

## How It Works

1. **Download** - Downloads the YouTube video using yt-dlp
2. **Transcribe** - Converts audio to text with word-level timestamps
3. **Analyze** - AI identifies 3-7 viral-worthy clips (15-60 seconds each)
4. **Extract** - Creates clips with social media optimization
5. **Caption** - Generates SRT, VTT, and JSON caption files

## Output Structure

```
output/
├── VideoTitle_clip_1.mp4        # Video clip
├── VideoTitle_clip_1.srt        # SRT captions
├── VideoTitle_clip_1.vtt        # VTT captions
├── VideoTitle_clip_1_data.json  # Metadata & timing data
└── ... (additional clips)
```

## Dependencies

- **yt-dlp-wrap**: YouTube video downloading
- **@ffmpeg-installer/ffmpeg**: Video processing
- **fluent-ffmpeg**: FFmpeg Node.js interface
- **openai**: AI transcription and content analysis
- **dotenv**: Environment variable management

## Configuration

### Environment Variables
Edit `.env` to customize:

```bash
OPENAI_API_KEY=your_openai_api_key_here
CLIPS_OUTPUT_DIR=./output
TEMP_DIR=./temp
CLIP_COUNT=3-7  # Can be a range (3-7) or exact number (5)
```

### Prompt Engineering
The AI analysis prompt is fully customizable in `prompts/content-analysis.md`. Edit this file to:

- Change clip selection criteria
- Modify platform targeting
- Add custom content types
- Adjust quality thresholds
- Customize output format

The prompt uses template variables like `{{clipCount}}`, `{{title}}`, and `{{transcript}}` that are automatically filled in.

### Code Configuration
Edit `src/config.js` to customize:

- Video quality settings
- Clip duration limits (15-60 seconds)
- Output directories
- Transcription parameters
- Prompt file location

## Limitations

- Requires OpenAI API key (paid service)
- YouTube videos only (currently)
- English language optimized
- Respects fair use - no copyright violation detection

## Next Steps

To extend the pipeline:
- Add Spotify podcast support
- Implement background music integration
- Add platform-specific optimization
- Include automated publishing
- Add batch processing for multiple videos

## License

MIT License - Feel free to modify and extend!