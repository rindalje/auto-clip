#!/usr/bin/env python3
"""
Local Whisper transcription service
Processes audio files using OpenAI's Whisper model locally
"""

import sys
import json
import whisper
import argparse
import os
from pathlib import Path
import torch

# Set ffmpeg path for Whisper
current_dir = Path(__file__).parent.parent
ffmpeg_path = current_dir / "node_modules" / "@ffmpeg-installer" / "win32-x64" / "ffmpeg.exe"
if ffmpeg_path.exists():
    os.environ["PATH"] = str(ffmpeg_path.parent) + os.pathsep + os.environ.get("PATH", "")

# Optimize CPU usage
os.environ["OMP_NUM_THREADS"] = "8"  # Use 8 threads for OpenMP
os.environ["MKL_NUM_THREADS"] = "8"  # Intel MKL threads

def get_device():
    """Determine the best device for Whisper processing"""
    if torch.cuda.is_available():
        return "cuda"
    else:
        return "cpu"

def transcribe_audio(audio_path, model_name="base", language="en"):
    """
    Transcribe audio file using local Whisper

    Args:
        audio_path (str): Path to audio file
        model_name (str): Whisper model to use (tiny, base, small, medium, large)
        language (str): Language code (en, es, fr, etc.)

    Returns:
        dict: Transcription result with text, words, and segments
    """
    try:
        # Load model
        device = get_device()
        print(f"Loading Whisper model '{model_name}' on device: {device}", file=sys.stderr)
        model = whisper.load_model(model_name, device=device)

        # Transcribe with optimizations
        print(f"Transcribing: {audio_path}", file=sys.stderr)
        result = model.transcribe(
            audio_path,
            language=language,
            word_timestamps=True,
            verbose=False,
            # Optimize for speed
            fp16=False,  # Use FP32 for better compatibility
            temperature=0.0,  # Deterministic output
            beam_size=1,  # Faster decoding
            best_of=1,  # Single pass
        )

        # Format the result to match OpenAI API structure
        formatted_result = {
            "text": result["text"],
            "language": result["language"],
            "duration": result.get("segments", [])[-1]["end"] if result.get("segments") else 0,
            "words": [],
            "segments": []
        }

        # Extract word-level timestamps
        if "segments" in result:
            for segment in result["segments"]:
                # Add segment
                formatted_result["segments"].append({
                    "start": segment["start"],
                    "end": segment["end"],
                    "text": segment["text"],
                    "words": []
                })

                # Add words from segment
                if "words" in segment:
                    for word_info in segment["words"]:
                        word_data = {
                            "word": word_info["word"],
                            "start": word_info["start"],
                            "end": word_info["end"]
                        }
                        formatted_result["words"].append(word_data)
                        formatted_result["segments"][-1]["words"].append(word_data)

        return formatted_result

    except Exception as e:
        print(f"Error transcribing audio: {str(e)}", file=sys.stderr)
        raise

def main():
    parser = argparse.ArgumentParser(description='Local Whisper transcription')
    parser.add_argument('audio_path', help='Path to audio file')
    parser.add_argument('--model', default='base', help='Whisper model (tiny, base, small, medium, large)')
    parser.add_argument('--language', default='en', help='Language code')
    parser.add_argument('--output', help='Output JSON file path (optional)')

    args = parser.parse_args()

    # Check if audio file exists and normalize path
    audio_path = os.path.normpath(os.path.abspath(args.audio_path))
    if not os.path.exists(audio_path):
        print(f"Error: Audio file not found: {audio_path}", file=sys.stderr)
        sys.exit(1)

    args.audio_path = audio_path

    try:
        # Transcribe
        result = transcribe_audio(args.audio_path, args.model, args.language)

        # Output result
        if args.output:
            with open(args.output, 'w', encoding='utf-8') as f:
                json.dump(result, f, indent=2, ensure_ascii=False)
            print(f"Transcription saved to: {args.output}", file=sys.stderr)
        else:
            print(json.dumps(result, indent=2, ensure_ascii=False))

    except Exception as e:
        print(f"Transcription failed: {str(e)}", file=sys.stderr)
        sys.exit(1)

if __name__ == "__main__":
    main()