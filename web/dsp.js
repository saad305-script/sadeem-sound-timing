/* Sadeem sound-region timing: per-frame energy + hysteresis VAD.
   Shared between the browser page and the offline Node test suite.
   No network, no dependencies. */
(function (root) {
  'use strict';

  // Accumulates mono PCM (any rate) into per-frame dBFS values (default 10 ms frames).
  function makeAccumulator(frameMs) {
    frameMs = frameMs || 10;
    return {
      frameMs: frameMs,
      dbs: [],
      sum: 0,
      count: 0,
      perFrame: 0,
      rate: 0,
      pushedSamples: 0,
      // samples: Float32Array mono; rate: sample rate of this chunk.
      push: function (samples, rate) {
        if (this.rate && rate !== this.rate) throw new Error('sample rate changed mid-stream');
        this.rate = rate;
        this.perFrame = Math.max(1, Math.round(rate * frameMs / 1000));
        for (var i = 0; i < samples.length; i++) {
          var s = samples[i];
          this.sum += s * s;
          this.count++;
          if (this.count === this.perFrame) {
            this.dbs.push(20 * Math.log10(Math.sqrt(this.sum / this.count) + 1e-9));
            this.sum = 0;
            this.count = 0;
          }
        }
        this.pushedSamples += samples.length;
      },
      finish: function () {
        if (this.count > 0) {
          this.dbs.push(20 * Math.log10(Math.sqrt(this.sum / this.count) + 1e-9));
          this.sum = 0;
          this.count = 0;
        }
        return this.dbs;
      }
    };
  }

  function percentile(sorted, p) {
    if (!sorted.length) return -80;
    var i = Math.min(sorted.length - 1, Math.floor(p * sorted.length));
    return sorted[i];
  }

  // dbs: array of per-frame dBFS. opts: offsetDb, hangoverMs, mergeGapMs, minRegionMs, frameMs.
  // Returns { floorDb, openDb, regions: [{start_ms, end_ms}] } with monotonic, in-bounds spans.
  function detectRegions(dbs, opts) {
    opts = opts || {};
    var frameMs = opts.frameMs || 10;
    var offsetDb = opts.offsetDb == null ? 13 : opts.offsetDb;
    var hangoverFrames = Math.max(1, Math.round((opts.hangoverMs == null ? 250 : opts.hangoverMs) / frameMs));
    var mergeGapFrames = Math.max(0, Math.round((opts.mergeGapMs == null ? 300 : opts.mergeGapMs) / frameMs));
    var minRegionFrames = Math.max(1, Math.round((opts.minRegionMs == null ? 50 : opts.minRegionMs) / frameMs));

    var sorted = dbs.slice().sort(function (a, b) { return a - b; });
    var floor = percentile(sorted, 0.10);
    floor = Math.min(-30, Math.max(-80, floor));
    var peak = sorted[sorted.length - 1];
    // Noise-floor-relative threshold; when the whole file is loud the floor is high,
    // so also stay at least 15 dB under the peak. Absolute clamp keeps silence silent.
    var openDb = Math.min(-20, Math.max(-75, Math.min(floor + offsetDb, peak - 15)));
    var closeDb = openDb - 6;

    var regions = [];
    var open = false, start = 0, lastAbove = 0;
    for (var i = 0; i < dbs.length; i++) {
      var db = dbs[i];
      if (!open) {
        if (db >= openDb) { open = true; start = i; lastAbove = i; }
      } else {
        if (db >= closeDb) lastAbove = i;
        if (i - lastAbove > hangoverFrames) {
          regions.push([start, lastAbove + 1]);
          open = false;
        }
      }
    }
    if (open) regions.push([start, lastAbove + 1]);

    // Merge regions separated by short gaps.
    var merged = [];
    for (var r = 0; r < regions.length; r++) {
      var cur = regions[r];
      if (merged.length && cur[0] - merged[merged.length - 1][1] <= mergeGapFrames) {
        merged[merged.length - 1][1] = cur[1];
      } else {
        merged.push([cur[0], cur[1]]);
      }
    }
    // Drop tiny blips.
    merged = merged.filter(function (g) { return g[1] - g[0] >= minRegionFrames; });

    var total = dbs.length * frameMs;
    return {
      floorDb: Math.round(floor * 10) / 10,
      openDb: Math.round(openDb * 10) / 10,
      regions: merged.map(function (g) {
        return { start_ms: g[0] * frameMs, end_ms: Math.min(total, g[1] * frameMs) };
      })
    };
  }

  /* ---------- WAV (PCM) streaming parser ---------- */
  // Parses a WAV from a Blob/File using slices; calls onChunk(Float32Array mono, rate).
  function parseWavStream(blob, onChunk) {
    var pos = 0;
    function read(n) { return blob.slice(pos, pos + n).arrayBuffer().then(function (b) { pos += n; return b; }); }
    var fmt = null, rate = 0, channels = 0, bits = 0, dataLeft = 0;
    return read(12).then(function (head) {
      var tag = new TextDecoder().decode(new Uint8Array(head, 0, 4));
      var riff = new TextDecoder().decode(new Uint8Array(head, 8, 4));
      if (tag !== 'RIFF' && tag !== 'RIFX') throw new Error('not-wav');
      if (riff !== 'WAVE') throw new Error('not-wav');
      return nextChunk();
    });
    function nextChunk() {
      if (pos + 8 > blob.size) return finish();
      return read(8).then(function (h) {
        var dv = new DataView(h);
        var id = new TextDecoder().decode(new Uint8Array(h, 0, 4));
        var size = dv.getUint32(4, true);
        if (id === 'fmt ') {
          return read(size + (size % 2)).then(function (b) {
            var d = new DataView(b);
            fmt = d.getUint16(0, true);
            channels = d.getUint16(2, true);
            rate = d.getUint32(4, true);
            bits = d.getUint16(14, true);
            if (!(fmt === 1 || fmt === 3 || fmt === 65534)) throw new Error('wav-format');
            if (!(bits === 16 || bits === 24 || bits === 32)) throw new Error('wav-format');
            if (fmt === 3 && bits !== 32) throw new Error('wav-format');
            return nextChunk();
          });
        }
        if (id === 'data') {
          if (!fmt) throw new Error('wav-format');
          dataLeft = size;
          return pump();
        }
        return read(size + (size % 2)).then(nextChunk);
      });
    }
    function pump() {
      if (dataLeft <= 0) return finish();
      var bytesPerSample = bits / 8;
      var framesWanted = 16000; // 1 s at 16 kHz; scaled to actual rate below
      var frames = Math.min(Math.ceil(dataLeft / (channels * bytesPerSample)), Math.max(rate, framesWanted));
      var n = Math.min(dataLeft, frames * channels * bytesPerSample);
      n -= n % (channels * bytesPerSample);
      return read(n).then(function (b) {
        dataLeft -= n;
        onChunk(pcmToMonoFloat(new Uint8Array(b), fmt, bits, channels), rate);
        return pump();
      });
    }
    function finish() { return Promise.resolve(); }
  }

  function pcmToMonoFloat(bytes, fmt, bits, channels) {
    var bytesPerSample = bits / 8;
    var frames = Math.floor(bytes.length / (channels * bytesPerSample));
    var out = new Float32Array(frames);
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (var f = 0; f < frames; f++) {
      var acc = 0;
      for (var c = 0; c < channels; c++) {
        var o = (f * channels + c) * bytesPerSample;
        var v;
        if (fmt === 3) v = dv.getFloat32(o, true);
        else if (bits === 16) v = dv.getInt16(o, true) / 32768;
        else if (bits === 24) {
          var x = bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16);
          if (x & 0x800000) x |= ~0xffffff;
          v = x / 8388608;
        } else v = dv.getInt32(o, true) / 2147483648;
        acc += v;
      }
      out[f] = acc / channels;
    }
    return out;
  }

  /* ---------- Minimal MP4/M4A demuxer (AAC in stbl) ---------- */
  // Returns { codec, description, timescale, samples: [{offset, size, tsSec, durSec}] }.
  function parseMp4Aac(buf) {
    var dv = new DataView(buf);
    var bytes = new Uint8Array(buf);
    function tag(off) { return String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]); }
    function boxAt(off, end) { // returns {size, type, dataOff}
      var size = dv.getUint32(off);
      var type = tag(off + 4);
      var head = 8;
      if (size === 1) { size = Number(dv.getBigUint64(off + 8)); head = 16; }
      if (size === 0) size = end - off;
      if (size < head || off + size > end) throw new Error('mp4-structure');
      return { size: size, type: type, dataOff: off + head, end: off + size };
    }
    function children(off, end, cb) {
      while (off + 8 <= end) {
        var b = boxAt(off, end);
        cb(b);
        off = b.end;
      }
    }
    var stbl = null, handler = '';
    function findStbl(off, end, pathType) {
      children(off, end, function (b) {
        if (stbl) return;
        if (b.type === 'moov' || b.type === 'trak' || b.type === 'mdia' || b.type === 'minf') {
          findStbl(b.dataOff, b.end, b.type);
        } else if (b.type === 'stbl') {
          stbl = b;
        } else if (b.type === 'hdlr') {
          handler = tag(b.dataOff + 8);
        }
      });
    }
    findStbl(0, buf.byteLength, '');
    if (!stbl) throw new Error('mp4-no-stbl');
    var desc = null, codec = null, stts = null, stsc = null, stsz = null, stco = null, co64 = null;
    children(stbl.dataOff, stbl.end, function (b) {
      if (b.type === 'stsd') {
        var entryOff = b.dataOff + 8;
        var e = boxAt(entryOff, b.end);
        if (e.type !== 'mp4a' && e.type !== 'enca') return; // not AAC audio; leave codec null
        // Inside mp4a entry: 28-byte audio sample entry header, then child boxes.
        children(e.dataOff + 28, e.end, function (c) {
          if (c.type === 'esds') {
            desc = extractAsc(bytes, c.dataOff, c.end);
          }
        });
        if (desc) codec = 'mp4a.40.' + (desc[0] >> 3);
      } else if (b.type === 'stts') stts = b;
      else if (b.type === 'stsc') stsc = b;
      else if (b.type === 'stsz') stsz = b;
      else if (b.type === 'stco') stco = b;
      else if (b.type === 'co64') co64 = b;
    });
    if (!codec || !stts || !stsc || !stsz || (!stco && !co64)) throw new Error('mp4-not-aac');
    var timescale = 0;
    findStbl(0, buf.byteLength, '');
    (function () { // mdhd timescale for the audio track: walk again to find first mdhd under mdia
      var found = 0;
      (function walk(off, end) {
        children(off, end, function (b) {
          if (found) return;
          if (b.type === 'mdhd') {
            var ver = bytes[b.dataOff];
            found = ver === 1 ? dv.getUint32(b.dataOff + 20) : dv.getUint32(b.dataOff + 12);
          } else if (b.type === 'moov' || b.type === 'trak' || b.type === 'mdia') walk(b.dataOff, b.end);
        });
      })(0, buf.byteLength);
      timescale = found;
    })();
    if (!timescale) throw new Error('mp4-structure');

    function tableOf(box, cb) {
      var n = dv.getUint32(box.dataOff + 4);
      var off = box.dataOff + 8;
      for (var i = 0; i < n; i++) { cb(off, i); off += cb._w || 8; }
    }
    // stts
    var sttsCount = dv.getUint32(stts.dataOff + 4), sttsOff = stts.dataOff + 8;
    var sttsArr = [];
    for (var i = 0; i < sttsCount; i++) { sttsArr.push([dv.getUint32(sttsOff), dv.getUint32(sttsOff + 4)]); sttsOff += 8; }
    // stsc
    var stscCount = dv.getUint32(stsc.dataOff + 4), stscOff = stsc.dataOff + 8;
    var stscArr = [];
    for (i = 0; i < stscCount; i++) { stscArr.push([dv.getUint32(stscOff), dv.getUint32(stscOff + 4), dv.getUint32(stscOff + 8)]); stscOff += 12; }
    // stsz
    var stszCount = dv.getUint32(stsz.dataOff + 8), stszOff = stsz.dataOff + 12;
    var sizes = new Uint32Array(stszCount);
    var uniform = dv.getUint32(stsz.dataOff + 4);
    if (uniform) { for (i = 0; i < stszCount; i++) sizes[i] = uniform; }
    else for (i = 0; i < stszCount; i++) { sizes[i] = dv.getUint32(stszOff); stszOff += 4; }
    // chunk offsets
    var chunkBox = stco || co64;
    var chunkCount = dv.getUint32(chunkBox.dataOff + 4), chunkOff = chunkBox.dataOff + 8;
    var chunkOffsets = new Array(chunkCount);
    for (i = 0; i < chunkCount; i++) {
      chunkOffsets[i] = stco ? dv.getUint32(chunkOff) : Number(dv.getBigUint64(chunkOff));
      chunkOff += stco ? 4 : 8;
    }
    // Walk samples chunk by chunk.
    var samples = [];
    var sampleIndex = 0;
    var sttsPos = 0, sttsLeft = sttsArr[0][0], curDelta = sttsArr[0][1], ts = 0;
    var scPos = 0;
    for (var chunk = 1; chunk <= chunkCount; chunk++) {
      while (scPos + 1 < stscArr.length && stscArr[scPos + 1][0] <= chunk) scPos++;
      var perChunk = stscArr[scPos][1];
      var off = chunkOffsets[chunk - 1];
      for (var s = 0; s < perChunk && sampleIndex < stszCount; s++) {
        samples.push({ offset: off, size: sizes[sampleIndex], tsSec: ts / timescale, durSec: curDelta / timescale });
        off += sizes[sampleIndex];
        ts += curDelta;
        sampleIndex++;
        if (--sttsLeft === 0 && sttsPos + 1 < sttsArr.length) { sttsPos++; sttsLeft = sttsArr[sttsPos][0]; curDelta = sttsArr[sttsPos][1]; }
      }
    }
    return { codec: codec, description: desc, timescale: timescale, samples: samples };
  }

  function extractAsc(bytes, off, end) {
    // esds box payload: version/flags then descriptor hierarchy to tag 0x05.
    var p = off + 4;
    function readTag(p) {
      var t = bytes[p], size = 0, n = 1;
      for (var i = 0; i < 4; i++) {
        var b = bytes[p + n]; n++;
        size = (size << 7) | (b & 0x7f);
        if (!(b & 0x80)) break;
      }
      return { tag: t, size: size, data: p + n, end: p + n + size };
    }
    var es = readTag(p); // 0x03 ES_Descriptor
    if (es.tag !== 3) throw new Error('esds');
    var q = es.data + 3; // ES_ID(2) + flags(1) (flags 0x80/0x40 have extras; rare in files we accept)
    var dc = readTag(q); // 0x04 DecoderConfigDescriptor
    if (dc.tag !== 4) throw new Error('esds');
    var ds = readTag(dc.data + 13); // 0x05 DecSpecificInfo after 13 fixed bytes
    if (ds.tag !== 5) throw new Error('esds');
    return bytes.slice(ds.data, ds.end);
  }

  /* ---------- WebCodecs AAC streaming decode ---------- */
  // Streams AAC frames from blob to decoder; onChunk(Float32Array mono, rate).
  function decodeAacStream(blob, onChunk, onProgress) {
    if (typeof AudioDecoder === 'undefined') return Promise.reject(new Error('no-webcodecs'));
    return blob.arrayBuffer().then(function (buf) {
      var info = parseMp4Aac(buf);
      var acc = { queue: 0, done: false, err: null };
      var decoder = new AudioDecoder({
        output: function (frame) {
          try {
            var size = frame.allocationSize({ format: 'f32-planar' });
            var tmp = new Float32Array(size / 4);
            frame.copyTo(tmp, { format: 'f32-planar' });
            var ch = frame.numberOfChannels, n = frame.numberOfFrames;
            var mono = new Float32Array(n);
            for (var c = 0; c < ch; c++) {
              var off = c * n;
              for (var i = 0; i < n; i++) mono[i] += tmp[off + i];
            }
            for (i = 0; i < n; i++) mono[i] /= ch;
            frame.close();
            onChunk(mono, frame.sampleRate);
          } catch (e) { acc.err = e; }
        },
        error: function (e) { acc.err = e; }
      });
      decoder.configure({ codec: info.codec, description: info.description });
      var group = [], groupBytes = 0, i = 0;
      function feed() {
        if (acc.err) throw acc.err;
        while (i < info.samples.length && groupBytes < 1048576) {
          var s = info.samples[i++];
          group.push(s);
          groupBytes += s.size;
        }
        if (!group.length) return decoder.flush().then(function () { decoder.close(); });
        var parts = [];
        group.forEach(function (s) { parts.push(new Uint8Array(buf, s.offset, s.size)); });
        var first = group[0];
        var data = new Uint8Array(groupBytes);
        var at = 0;
        parts.forEach(function (p) { data.set(p, at); at += p.length; });
        // Emit each sample separately for accurate timestamps.
        group.forEach(function (s) { });
        var offset = 0;
        group.forEach(function (s) {
          decoder.decode(new EncodedAudioChunk({
            type: 'key', timestamp: Math.round(s.tsSec * 1e6), duration: Math.round(s.durSec * 1e6),
            data: new Uint8Array(buf, s.offset, s.size)
          }));
          offset += s.size;
        });
        group = [];
        groupBytes = 0;
        if (onProgress) onProgress(i / info.samples.length);
        // Yield so output callbacks and UI run; avoid decode queue overflow.
        while (decoder.decodeQueueSize > 32) {
          return new Promise(function (r) { setTimeout(r, 10); }).then(feed);
        }
        return Promise.resolve().then(feed);
      }
      return feed();
    });
  }

  /* ---------- decodeAudioData fallback (whole file) ---------- */
  function decodeWholeFile(blob, onChunk) {
    var AC = root.OfflineAudioContext ? null : null;
    return blob.arrayBuffer().then(function (buf) {
      var Ctx = root.AudioContext || root.webkitAudioContext;
      var ctx = new Ctx();
      return ctx.decodeAudioData(buf).then(function (audio) {
        var ch = audio.numberOfChannels, n = audio.length, rate = audio.sampleRate;
        var block = rate * 5;
        for (var off = 0; off < n; off += block) {
          var len = Math.min(block, n - off);
          var mono = new Float32Array(len);
          for (var c = 0; c < ch; c++) {
            var data = audio.getChannelData(c).subarray(off, off + len);
            for (var i = 0; i < len; i++) mono[i] += data[i];
          }
          for (i = 0; i < len; i++) mono[i] /= ch;
          onChunk(mono, rate);
        }
        return ctx.close();
      });
    });
  }

  var api = {
    makeAccumulator: makeAccumulator,
    detectRegions: detectRegions,
    parseWavStream: parseWavStream,
    pcmToMonoFloat: pcmToMonoFloat,
    parseMp4Aac: parseMp4Aac,
    decodeAacStream: decodeAacStream,
    decodeWholeFile: decodeWholeFile
  };
  root.SadeemTiming = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
