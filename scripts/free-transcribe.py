"""Offline audio transcription for development. No downloads or cloud fallback.

Run python -I -X utf8 scripts/free-transcribe.py INPUT [--model small].
Uses only pre-existing faster-whisper weights. Never pass a URL to the decoder.
"""
import argparse
import os
from pathlib import Path
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", type=Path)
    parser.add_argument("--model", choices=("tiny", "base", "small", "medium", "large-v3"), default="small")
    args = parser.parse_args()
    os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false")
    if str(args.audio).startswith(("//", "\\\\")) or not args.audio.is_file():
        print("Local audio file required.", file=sys.stderr)
        return 1
    try:
        # CTranslate2 imports Torch for optional model conversion. Its Windows
        # OpenMP DLL conflicts with Torch's. Only this inference process opts out.
        if sys.platform == "win32":
            sys.modules.setdefault("torch", None)
        from faster_whisper import WhisperModel
        model = WhisperModel(args.model, device="cpu", compute_type="int8", cpu_threads=4, local_files_only=True)
    except (ImportError, OSError, RuntimeError, ValueError):
        print("Local faster-whisper or cached model unavailable.", file=sys.stderr)
        return 2
    with args.audio.open("rb") as source:
        segments, _ = model.transcribe(source, beam_size=3)
        count = 0
        for segment in segments:
            if segment.text.strip():
                print(segment.text.strip())
                count += 1
    return 0 if count else 2


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        print("Transcription failed. Discard any partial output.", file=sys.stderr)
        sys.exit(1)
