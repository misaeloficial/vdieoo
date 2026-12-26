#!/usr/bin/env python3
"""Local transcription using faster-whisper. First run downloads the selected model."""
import json, os, sys

def main():
    if len(sys.argv) < 2:
        raise RuntimeError('Falta la ruta del audio.')
    try:
        from faster_whisper import WhisperModel
    except ImportError as exc:
        raise RuntimeError('faster-whisper no está instalado. Ejecuta: python -m pip install -r server/requirements.txt') from exc
    model_name = os.environ.get('LYRICFORGE_WHISPER_MODEL', 'base')
    model = WhisperModel(model_name, device='cpu', compute_type='int8')
    segments, info = model.transcribe(sys.argv[1], beam_size=5, vad_filter=True, word_timestamps=True)
    lyrics = []
    for seg in segments:
        words = getattr(seg, 'words', None) or []
        if words:
            # Group words into readable phrases while preserving Whisper's word timestamps.
            group = []
            for word in words:
                group.append(word)
                token = (word.word or '').strip()
                if token.endswith(('.', ',', '!', '?', ';', ':')) or len(group) >= 7:
                    text = ''.join((w.word or '') for w in group).strip()
                    if text:
                        lyrics.append({'text': text, 'start': round(max(0, group[0].start), 2), 'end': round(max(group[-1].end, group[0].start + .1), 2)})
                    group = []
            if group:
                text = ''.join((w.word or '') for w in group).strip()
                if text:
                    lyrics.append({'text': text, 'start': round(max(0, group[0].start), 2), 'end': round(max(group[-1].end, group[0].start + .1), 2)})
        else:
            text = (seg.text or '').strip()
            if text:
                lyrics.append({'text': text, 'start': round(max(0, seg.start), 2), 'end': round(max(seg.end, seg.start + .1), 2)})
    print(json.dumps({'lyrics': lyrics, 'language': info.language, 'model': model_name}, ensure_ascii=False))

if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print(str(e), file=sys.stderr)
        sys.exit(1)
