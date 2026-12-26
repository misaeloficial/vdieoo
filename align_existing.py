#!/usr/bin/env python3
"""Align supplied lyric lines to local Whisper word timestamps (approximate forced alignment)."""
import json, os, re, sys
from difflib import SequenceMatcher

def norm(s): return re.sub(r"[^\w']+", '', s.lower(), flags=re.UNICODE).strip("'")
def main():
    if len(sys.argv) < 3: raise RuntimeError('Uso: align_existing.py audio lyrics.json')
    audio = sys.argv[1]
    supplied = json.load(open(sys.argv[2], encoding='utf-8'))
    from faster_whisper import WhisperModel
    model_name = os.environ.get('LYRICFORGE_WHISPER_MODEL', 'base')
    model = WhisperModel(model_name, device=os.environ.get('LYRICFORGE_WHISPER_DEVICE','cpu'), compute_type=os.environ.get('LYRICFORGE_WHISPER_COMPUTE','int8'))
    segments, info = model.transcribe(audio, beam_size=5, vad_filter=True, word_timestamps=True)
    words=[]
    for seg in segments:
        for w in (getattr(seg,'words',None) or []):
            token=norm(w.word or '')
            if token: words.append({'token':token,'text':(w.word or '').strip(),'start':float(w.start),'end':float(w.end)})
    if not words: raise RuntimeError('No se detectaron palabras con tiempos en el audio.')
    target=[]; spans=[]
    for li,line in enumerate(supplied):
        toks=[norm(t) for t in re.findall(r"[\w']+", line.get('text',''), flags=re.UNICODE)]
        toks=[t for t in toks if t]
        spans.append((len(target),len(target)+len(toks)))
        target.extend(toks)
    recognized=[w['token'] for w in words]
    # Sequence alignment preserves order and tolerates words missing/added by transcription.
    matcher=SequenceMatcher(a=target,b=recognized,autojunk=False)
    mapping={}
    for block in matcher.get_matching_blocks():
        for k in range(block.size): mapping[block.a+k]=block.b+k
    # Fuzzy local fallback for lyric words that Whisper heard differently.
    for i,tok in enumerate(target):
        if i in mapping: continue
        lo=max(0, round(i/max(1,len(target))*len(words))-4); hi=min(len(words),lo+9)
        choices=[(SequenceMatcher(None,tok,recognized[j]).ratio(),j) for j in range(lo,hi)]
        if choices and max(choices)[0]>=0.72: mapping[i]=max(choices)[1]
    out=[]; last_end=0.0
    for li,line in enumerate(supplied):
        a,b=spans[li]; matched=[mapping[k] for k in range(a,b) if k in mapping]
        if matched:
            st=words[min(matched)]['start']; en=words[max(matched)]['end']
        else:
            # Keep rough original timings when there is no confident lexical match.
            st=float(line.get('start',last_end)); en=float(line.get('end',st+1))
        st=max(0.0,st); en=max(st+0.12,en); last_end=en
        word_timings=[]
        toks=[norm(t) for t in re.findall(r"[\w']+", line.get('text',''), flags=re.UNICODE)]
        toks=[t for t in toks if t]
        for wi,tok in enumerate(toks):
            idx=mapping.get(a+wi)
            if idx is not None:
                word_timings.append({'text':words[idx]['text'] or tok,'start':round(words[idx]['start'],3),'end':round(max(words[idx]['end'],words[idx]['start']+0.06),3),'aligned':True})
            else:
                # Keep missing words in sequence with a bounded estimate between the line boundaries.
                left=word_timings[-1]['end'] if word_timings else st
                remaining=max(1,len(toks)-wi)
                finish=max(left+0.08,en-(remaining-1)*0.12)
                word_timings.append({'text':re.findall(r"[\w']+", line.get('text',''), flags=re.UNICODE)[wi],'start':round(left,3),'end':round(min(en,finish),3),'aligned':False})
        out.append({'text':line.get('text',''),'start':round(st,2),'end':round(en,2),'aligned':bool(matched),'matchedWords':len(matched),'wordTimings':word_timings})
    print(json.dumps({'lyrics':out,'language':info.language,'model':model_name,'recognizedWords':len(words)},ensure_ascii=False))
if __name__=='__main__':
    try: main()
    except Exception as e:
        print(str(e),file=sys.stderr); sys.exit(1)
