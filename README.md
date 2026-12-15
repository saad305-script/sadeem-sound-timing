# sadeem-sound-timing — توقيت المقاطع المسموعة

ارفع تسجيلًا صوتيًا لحاله، والأداة تطلع لك **متى يبدأ وينتهي كل جزء مسموع** على توقيت المقطع الأصلي، بصيغة JSON بالمللي ثانية. بلا نص، بلا تقص يدوي، وبلا إنترنت: كل المعالجة على جهازك.

## ماذا تفعل وماذا لا تفعل

- **تفعل:** تحدد بداية ونهاية الأجزاء المسموعة (رصد طاقة الصوت بإطارات ١٠ مللي ثانية).
- **لا تفعل:** لا تفرّق بين أصوات متداخلة في الوقت نفسه، ولا تحدد نوع الصوت (كلام، مؤثر، موسيقى)، ولا تطلع توقيت الكلمات. الحدود تقديرية وتعتمد على حدة بداية الصوت.

## التشغيل من المتصفح (الجوال أو الكمبيوتر)

افتح `web/index.html` في كروم، اضغط «اختر مقطعًا صوتيًا»، وستظهر لك الأجزاء في جدول مع زر لتنزيل JSON. الصفحة تعمل دون اتصال ولا ترفع ملفك لأي مكان.

- ملفات **WAV** و**m4a** تُعالج على دفعات، فتناسب التسجيلات الطويلة.
- الصيغ الأخرى (mp3 وogg وغيرها) تُفك كاملة في الذاكرة، فتعتمد على سعة الجهاز.
- جرّب أولًا بـ«مقطع تجريبي مدمج» للتأكد أن الصفحة تعمل على جهازك.

## التشغيل من سطر الأوامر

```bash
python3 sadeem_sound_timing.py recording.wav --out timing.json
```

- بايثون 3 فقط، بلا تثبيت حزم. ملفات WAV تعمل مباشرة؛ بقية الصيغ تحتاج ffmpeg مثبتًا.
- `--sensitivity 8` حساسية عالية (تلتقط الهمس)، `13` متوسطة (الافتراضي)، `18` للأصوات الواضحة فقط.

تحقق من التثبيت بالمثال المرفق:

```bash
python3 sadeem_sound_timing.py examples/demo.wav
# يجب أن يرجع نفس الأجزاء في examples/demo.expected.json
```

## شكل النتيجة

```json
{"version": 1, "unit": "ms", "source_duration_ms": 7000, "regions": [
  {"start_ms": 1000, "end_ms": 2500, "duration_ms": 1500}
]}
```

## الحدود المعروفة

- الأصوات الأخفض من ضجيج التسجيل نفسه قد تُفوت؛ الحساسية توازن بين فوات الهمس وإنذارات الضجيج.
- دقة الإطار ١٠ مللي ثانية؛ في اختباراتنا كانت الحدود مطابقة تمامًا للمقاطع المركّبة، ووصل الفرق إلى نحو ٠.١٢ ثانية عند حواف كلام حقيقي ناعمة.
- ملفات mp3/ogg الطويلة جدًا قد تتجاوز ذاكرة الجهاز في المتصفح؛ استخدم WAV أو m4a للتسجيلات الطويلة.

## الرخصة

كود هذه الأداة: MIT (انظر LICENSE). لا تعتمد على أي مكتبات خارجية عند التشغيل.

---

# sadeem-sound-timing (English)

Upload an audio recording by itself; the tool returns the **start and end of each audible section** on the original timeline, as JSON in milliseconds. No transcript, no manual splitting, no network: all processing happens on your device.

It detects audible regions (10 ms frame energy). It does not separate overlapping sounds, label sound types, or time words. Boundaries are estimates.

- **Browser:** open `web/index.html` in Chrome (works offline, nothing uploads). WAV and m4a stream in chunks for long recordings; other formats decode fully in memory.
- **CLI:** `python3 sadeem_sound_timing.py recording.wav --out timing.json` — Python 3 stdlib only; non-WAV formats need ffmpeg. Verify with `examples/demo.wav` against `examples/demo.expected.json`.

License: MIT (see LICENSE). No runtime dependencies.
