# Lokalni ASR i automatski prijevod

QNC koristi lokalni `whisper.cpp` za prepoznavanje govora i lokalni Ollama
`translategemma:4b` za prijevod. Audio i transkript ne šalju se van računala.
Python nije potreban.

## Windows instalacija

U PowerShellu iz korijena projekta:

```powershell
.\scripts\setup-asr.ps1 -Model large-v3-turbo-q5_0
.\scripts\setup-translation.ps1
```

Prva skripta dohvaća zadnji službeni Windows x64 `whisper.cpp` paket,
multilingual model i Silero VAD. Druga instalira Ollama i preuzima
TranslateGemma 4B. Za hrvatski nemoj koristiti `.en` Whisper modele. Zadani
kvantizirani `large-v3-turbo` daje bitno bolju kvalitetu od `small`, uz razumnu
potrošnju memorije; `small` je brži, ali manje precizan.

Nakon instalacije ponovno pokreni host:

```powershell
.\run_host.ps1
```

QNC automatski pronalazi:

- `tools/whisper/whisper-cli.exe`
- `models/ggml-large-v3-turbo-q5_0.bin` (ili drugi podržani model)
- `models/ggml-silero-v6.2.0.bin`
- Ollama i lokalni model `translategemma:4b`

## Ručna konfiguracija

Runtime se može držati izvan repozitorija:

```powershell
$env:QNC_WHISPER_CLI = "D:\AI\whisper.cpp\whisper-cli.exe"
$env:QNC_WHISPER_MODEL = "D:\AI\models\ggml-small.bin"
$env:QNC_WHISPER_VAD_MODEL = "D:\AI\models\ggml-silero-v6.2.0.bin"
$env:QNC_TRANSLATE_CLI = "C:\Users\korisnik\AppData\Local\Programs\Ollama\ollama.exe"
$env:QNC_TRANSLATE_MODEL = "translategemma:4b"
$env:QNC_AI_ENABLED = "1"
.\run_host.ps1
```

Opcionalno:

- `QNC_WHISPER_THREADS` — broj CPU threadova
- `QNC_WHISPER_NO_GPU=1` — prisili CPU
- `QNC_ASR_TIMEOUT_SEC` — timeout jednog klipa; zadano 3600 s
- `QNC_TRANSLATE_CLI` — putanja do `ollama.exe`
- `QNC_TRANSLATE_MODEL` — Ollama prevoditeljski model; zadano `translategemma:4b`
- `QNC_SYSTEM_LANGUAGE` — ručno zadani ciljni jezik, npr. `hr-HR`; bez ove
  varijable koristi se jezik korisničkog operacijskog sustava

Ako `QNC_AI_ENABLED` nije postavljen, ASR se automatski aktivira kada su CLI, model i FFmpeg dostupni. AI/transkripcija mora biti uključena i u postavkama projekta.

## Provjera

```powershell
Invoke-RestMethod http://127.0.0.1:8001/api/asr/health
Invoke-RestMethod http://127.0.0.1:8001/api/shell/runtime
```

`/api/asr/health` mora vratiti `ready: true`, `translation_ready: true` i
`system_language: "hr"` na hrvatskom sustavu. Transkripti i statusi spremaju se
u projektni SQLite; UI ih ne čuva kao paralelno trajno stanje.

## API

- `GET /api/asr/health` — spremnost backenda i konfiguracije
- `POST /api/ai-search/transcribe-stream` — transkripcija jednog `clip_id`; opcionalni `start_sec` i `end_sec` ograničavaju obradu na IN–OUT raspon; odgovor je SSE
- `GET/POST /api/media-pool/transcript` — čitanje i spremanje trajnog transkripta

Ulazni proxy FFmpeg normalizira glasnoću i pretvara zvuk u 16 kHz mono PCM WAV.
Silero VAD uklanja tišinu, `whisper-cli` automatski prepoznaje jezik govornika i
generira vremenski označene segmente, a TranslateGemma svaki segment prevodi na
jezik operacijskog sustava. Trajno se čuvaju prevedeni tekst, izvorni tekst,
izvorni jezik i ciljni jezik. Kod IN–OUT transkripcije vremenske oznake ostaju u
apsolutnom vremenu izvornog klipa.
