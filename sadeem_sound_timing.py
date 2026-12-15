#!/usr/bin/env python3
"""Sadeem sound-region timing: list start/end of audible sections in a recording.

No transcription, no sound classification, no separation of overlapping sounds.
WAV natively (stdlib); other formats via ffmpeg when installed. No network.

Usage: python3 sadeem_sound_timing.py AUDIO [--sensitivity 8|13|18] [--out result.json]
"""
import argparse, json, math, struct, subprocess, sys, wave
from pathlib import Path

FRAME_MS = 10

def frames_db(samples, rate):
    per = max(1, round(rate * FRAME_MS / 1000))
    dbs = []
    for i in range(0, len(samples), per):
        chunk = samples[i:i + per]
        if not chunk:
            break
        rms = math.sqrt(sum(s * s for s in chunk) / len(chunk))
        dbs.append(20 * math.log10(rms + 1e-9))
    return dbs

def read_wav(path):
    with wave.open(str(path), 'rb') as f:
        rate, ch, width = f.getframerate(), f.getnchannels(), f.getsampwidth()
        if f.getcomptype() != 'NONE' or width not in (2, 3, 4):
            raise ValueError('Unsupported WAV (need uncompressed 16/24/32-bit PCM).')
        raw = f.readframes(f.getnframes())
    out = []
    if width == 2:
        vals = struct.iter_unpack('<h', raw)
        per_frame = ch
        flat = [v[0] / 32768.0 for v in vals]
    elif width == 3:
        flat = []
        for i in range(0, len(raw) - 2, 3):
            x = raw[i] | (raw[i + 1] << 8) | (raw[i + 2] << 16)
            if x & 0x800000:
                x -= 1 << 24
            flat.append(x / 8388608.0)
    else:
        flat = [v[0] / 2147483648.0 for v in struct.iter_unpack('<i', raw)]
    for f in range(0, len(flat) - ch + 1, ch):
        out.append(sum(flat[f:f + ch]) / ch)
    return out, rate

def read_via_ffmpeg(path):
    p = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(path), '-f', 's16le',
                        '-ac', '1', '-ar', '16000', '-'], capture_output=True, timeout=600)
    if p.returncode:
        raise ValueError('ffmpeg could not decode this file.')
    return [v[0] / 32768.0 for v in struct.iter_unpack('<h', p.stdout)], 16000

def detect(dbs, offset_db=13, hangover_ms=250, merge_gap_ms=300, min_region_ms=50):
    s = sorted(dbs)
    floor = s[int(0.10 * len(s))] if s else -80.0
    floor = min(-30.0, max(-80.0, floor))
    peak = s[-1] if s else -80.0
    open_db = min(-20.0, max(-75.0, min(floor + offset_db, peak - 15)))
    close_db = open_db - 6
    hang = max(1, round(hangover_ms / FRAME_MS))
    merge = max(0, round(merge_gap_ms / FRAME_MS))
    minlen = max(1, round(min_region_ms / FRAME_MS))
    regions, start, last, opened = [], 0, 0, False
    for i, db in enumerate(dbs):
        if not opened:
            if db >= open_db:
                opened, start, last = True, i, i
        else:
            if db >= close_db:
                last = i
            if i - last > hang:
                regions.append([start, last + 1])
                opened = False
    if opened:
        regions.append([start, last + 1])
    merged = []
    for r in regions:
        if merged and r[0] - merged[-1][1] <= merge:
            merged[-1][1] = r[1]
        else:
            merged.append(list(r))
    merged = [g for g in merged if g[1] - g[0] >= minlen]
    total = len(dbs) * FRAME_MS
    return round(floor, 1), [{'start_ms': g[0] * FRAME_MS, 'end_ms': min(total, g[1] * FRAME_MS),
                              'duration_ms': min(total, g[1] * FRAME_MS) - g[0] * FRAME_MS} for g in merged]

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('audio', type=Path)
    ap.add_argument('--sensitivity', type=int, default=13, choices=(8, 13, 18),
                    help='8=high (quiet sounds), 13=medium, 18=clear sounds only')
    ap.add_argument('--out', type=Path)
    a = ap.parse_args()
    try:
        if a.audio.suffix.lower() in ('.wav', '.wave'):
            samples, rate = read_wav(a.audio)
        else:
            samples, rate = read_via_ffmpeg(a.audio)
        dbs = frames_db(samples, rate)
        floor, regions = detect(dbs, a.sensitivity)
        result = {
            'version': 1, 'unit': 'ms', 'source': a.audio.name,
            'source_duration_ms': len(dbs) * FRAME_MS, 'noise_floor_db': floor,
            'method': 'energy_regions_10ms_frames',
            'warning': 'Audible-section starts/ends only; no separation of overlapping sounds, '
                       'no sound-type labels, no word timing. Boundaries are estimates.',
            'regions': regions,
        }
    except (ValueError, OSError, subprocess.TimeoutExpired, FileNotFoundError) as e:
        sys.exit(f'Timing not generated: {e}')
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if a.out:
        a.out.write_text(text + '\n', encoding='utf-8')
        print(f'{len(regions)} audible sections in {result["source_duration_ms"]} ms. Saved {a.out}')
    else:
        print(text)

if __name__ == '__main__':
    main()
