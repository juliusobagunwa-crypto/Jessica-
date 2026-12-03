# 🌿 Jessica: WhatsApp Plant Assistant

Jessica is a WhatsApp chatbot built with Baileys that helps farmers, teachers, students and agricultural extension officers.

## Features
- Plant species identification from photos (PlantNet)
- Disease and pest diagnosis when a photo is sent with a caption like "leaf spots" or "disease"
- Care tips for identified plants
- Q&A on agronomy, horticulture, soil science, farm management and related fields
- Voice notes in, voice replies out (Groq Whisper and YarnGPT)
- Typing indicator
- Groq (GPT OSS) as the primary AI, OpenRouter as the fallback
- Web dashboard for scanning the QR code

## Setup

```bash
npm install
cp .env.example .env    # fill in your API keys
npm start
```

Open `http://localhost:3000` and scan the QR code with WhatsApp > Linked devices.

## Docker

```bash
docker compose up -d --build
```

Then open `http://localhost:3000` (or `http://YOUR_SERVER_IP:3000`) to scan the QR.

View logs:
```bash
docker logs -f jessica
```

## Security
- The dashboard has no login. Anyone who opens it while the bot is disconnected can link their own WhatsApp to it. Use it only for the first link and restrict access to port 3000.
- Never commit `.env` or the `auth_info` folder.
- Baileys is an unofficial library. Use a dedicated WhatsApp number.

## Environment variables

| Variable | Description |
|---|---|
| `PLANTNET_API_KEY` | PlantNet API key |
| `GROQ_API_KEY` | Groq key (primary AI and speech-to-text) |
| `OPENROUTER_API_KEY` | OpenRouter key (fallback AI) |
| `YARNGPT_API_KEY` | YarnGPT key (text-to-speech) |
| `PORT` | Dashboard port (default 3000) |
| `TEXT_MODEL` | Text model (default `openai/gpt-oss-120b`) |
| `YARNGPT_VOICE` | YarnGPT voice name (default `Idera`) |
