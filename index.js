import 'dotenv/config';
import http from 'node:http';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import QRCode from 'qrcode';
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
  normalizeMessageContent,
} from '@whiskeysockets/baileys';

/* ---------------- CONFIG ---------------- */
const BOT = 'Jessica';
const {
  PLANTNET_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY, YARNGPT_API_KEY,
} = process.env;
const TEXT_MODEL = process.env.TEXT_MODEL || 'openai/gpt-oss-120b';
const GROQ_VISION = process.env.GROQ_VISION_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct';
const OR_VISION = process.env.OPENROUTER_VISION_MODEL || 'google/gemini-2.0-flash-001';
const VOICE = process.env.YARNGPT_VOICE || 'Idera';

const SYSTEM_PROMPT = `You are ${BOT}, a friendly expert plant assistant for farmers, teachers, students and agricultural extension officers.
You ONLY answer questions about plants and related fields: agronomy, horticulture, crop science, soil science and soil/farm management, plant pathology, entomology (plant pests), irrigation, fertilizers, forestry, agroforestry, post-harvest handling, and gardening.
If a question is outside these fields, politely decline in one or two sentences and invite a plant-related question.
Style: clear, practical, concise (under 250 words unless asked for detail). Format for WhatsApp: use *bold* for headings and "•" for bullets. No markdown tables or headers with #.
Never invent facts. If unsure, say so and suggest consulting a local extension officer.`;

const GREETING = /^\s*(hi+|hey+|hello+|hola|howdy|yo|sup|greetings|good\s*(morning|afternoon|evening|day))(\s+jessica)?[\s!.,?]*$/i;
const DISEASE_WORDS = /\b(diseases?|diseased|sick|ill|infect\w*|pests?|blight|rots?|rotting|rust|mildew|mou?ld|spots?|wilt\w*|yellow\w*|curl\w*|problems?|conditions?|symptoms?|dying|dead|damage\w*|fung\w*|virus|viral|bacteria\w*|insects?|lesions?|disorders?|deficien\w*|burn\w*|brown\w*|holes?)\b/i;

/* ---------------- STATE ---------------- */
const history = new Map(); // jid -> [{role, content}]
const lastSpecies = new Map(); // jid -> species name
const remember = (jid, role, content) => {
  const h = history.get(jid) || [];
  h.push({ role, content });
  history.set(jid, h.slice(-8));
};

/* ---------------- DASHBOARD ---------------- */
const PORT = process.env.PORT || 3000;
const dash = { status: 'starting', qr: null, number: null };

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Jessica Bot</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
       font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f0f7f1;color:#1b3a24;padding:16px}
  .card{background:#fff;border-radius:20px;padding:28px 24px;width:100%;max-width:380px;
        text-align:center;box-shadow:0 8px 30px rgba(0,0,0,.08)}
  h1{margin:0 0 4px;font-size:24px}
  .sub{margin:0 0 20px;color:#5b7a64;font-size:14px}
  .badge{display:inline-block;padding:6px 14px;border-radius:999px;font-size:13px;font-weight:600;margin-bottom:18px}
  .ok{background:#d9f5e0;color:#17702f}.wait{background:#fff3cd;color:#8a6500}.bad{background:#fde0e0;color:#a12626}
  img{width:100%;max-width:300px;border-radius:12px;border:1px solid #e3ece5}
  ol{text-align:left;font-size:14px;color:#42604b;padding-left:20px;margin:16px 0 0}
  .big{font-size:56px;margin:8px 0}
</style>
</head>
<body>
<div class="card">
  <h1>🌿 Jessica</h1>
  <p class="sub">WhatsApp Plant Assistant</p>
  <div id="view"></div>
</div>
<script>
  var view = document.getElementById('view');
  function render(d) {
    if (d.status === 'connected') {
      view.innerHTML = '<span class="badge ok">● Connected</span><div class="big">✅</div>' +
        '<p>Jessica is online' + (d.number ? ' as <b>+' + d.number + '</b>' : '') + '.</p>';
    } else if (d.status === 'waiting_for_scan' && d.qr) {
      view.innerHTML = '<span class="badge wait">● Waiting for scan</span><br>' +
        '<img src="' + d.qr + '" alt="QR code">' +
        '<ol><li>Open WhatsApp on your phone</li><li>Tap Menu or Settings, then <b>Linked devices</b></li>' +
        '<li>Tap <b>Link a device</b> and scan this code</li></ol>';
    } else if (d.status === 'logged_out') {
      view.innerHTML = '<span class="badge bad">● Logged out</span>' +
        '<p>Delete the <code>auth_info</code> folder (or volume) and restart the bot.</p>';
    } else {
      view.innerHTML = '<span class="badge wait">● ' + (d.status === 'disconnected' ? 'Reconnecting...' : 'Starting...') + '</span>' +
        '<p>Please wait a moment.</p>';
    }
  }
  function poll() {
    fetch('/api/status').then(function (r) { return r.json(); }).then(render).catch(function () {});
  }
  poll(); setInterval(poll, 2000);
</script>
</body>
</html>`;

http.createServer(async (req, res) => {
  if (req.url === '/api/status') {
    const qr = dash.qr ? await QRCode.toDataURL(dash.qr, { width: 320, margin: 2 }) : null;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ status: dash.status, number: dash.number, qr }));
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(PAGE);
}).listen(PORT, () => console.log(`🖥️  Dashboard: http://localhost:${PORT}`));

/* ---------------- LLM (Groq primary, OpenRouter fallback) ---------------- */
async function chatCompletion(url, key, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${url} -> ${res.status} ${await res.text()}`);
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('Empty AI response');
  return text;
}

async function askAI(messages, { image, imageMime = 'image/jpeg' } = {}) {
  let msgs = messages;
  if (image) {
    // GPT OSS is text-only, so photo analysis uses a vision model
    const last = messages[messages.length - 1];
    msgs = [
      ...messages.slice(0, -1),
      {
        role: 'user',
        content: [
          { type: 'text', text: last.content },
          { type: 'image_url', image_url: { url: `data:${imageMime};base64,${image.toString('base64')}` } },
        ],
      },
    ];
  }

  const providers = [
    {
      name: 'Groq',
      run: () => chatCompletion('https://api.groq.com/openai/v1/chat/completions', GROQ_API_KEY, {
        model: image ? GROQ_VISION : TEXT_MODEL,
        messages: msgs,
        temperature: 0.4,
        max_tokens: 1200,
        ...(image ? {} : { reasoning_effort: 'low' }),
      }),
    },
    {
      name: 'OpenRouter',
      run: () => chatCompletion('https://openrouter.ai/api/v1/chat/completions', OPENROUTER_API_KEY, {
        model: image ? OR_VISION : TEXT_MODEL,
        messages: msgs,
        temperature: 0.4,
        max_tokens: 1200,
      }),
    },
  ];

  let lastErr;
  for (const p of providers) {
    try { return await p.run(); }
    catch (e) { lastErr = e; console.error(`[${p.name}] failed:`, e.message); }
  }
  throw lastErr;
}

const chat = (jid, userText, opts) =>
  askAI([{ role: 'system', content: SYSTEM_PROMPT }, ...(history.get(jid) || []), { role: 'user', content: userText }], opts);

/* ---------------- PLANTNET ---------------- */
async function identifySpecies(buffer, mime = 'image/jpeg') {
  const form = new FormData();
  form.append('images', new Blob([buffer], { type: mime }), 'plant.jpg');
  form.append('organs', 'auto');
  const url = `https://my-api.plantnet.org/v2/identify/all?api-key=${PLANTNET_API_KEY}&lang=en&nb-results=3&include-related-images=false`;
  const res = await fetch(url, { method: 'POST', body: form });
  if (res.status === 404) return []; // species not found
  if (!res.ok) throw new Error(`PlantNet ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return (data.results || []).slice(0, 3).map((r) => ({
    sci: r.species.scientificNameWithoutAuthor,
    common: (r.species.commonNames || []).slice(0, 3).join(', '),
    family: r.species.family?.scientificNameWithoutAuthor,
    score: Math.round(r.score * 100),
  }));
}

/* ---------------- SPEECH: Groq Whisper (STT) + YarnGPT (TTS) ---------------- */
async function transcribe(buffer, mime = 'audio/ogg') {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mime }), 'voice.ogg');
  form.append('model', 'whisper-large-v3-turbo');
  form.append('language', 'en');
  const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${GROQ_API_KEY}` },
    body: form,
  });
  if (!res.ok) throw new Error(`STT ${res.status}: ${await res.text()}`);
  return (await res.json()).text?.trim();
}

async function textToSpeech(text) {
  const clean = text
    .replace(/[*_~`#>]/g, '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/•/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1500);
  const res = await fetch('https://yarngpt.ai/api/v1/tts', {
    method: 'POST',
    headers: { Authorization: `Bearer ${YARNGPT_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: clean, voice: VOICE, response_format: 'mp3' }),
  });
  if (!res.ok) throw new Error(`YarnGPT ${res.status}: ${await res.text()}`);
  return Buffer.from(await res.arrayBuffer());
}

/* ---------------- MESSAGES ---------------- */
const greetingText = (name) => `Hey ${name}! 👋

I'm *${BOT}*, your AI plant assistant 🌿

*What I can do:*
📸 *Identify plants* – send a photo of any plant
🦠 *Diagnose diseases & pests* – send a photo with a caption like "leaf spots" or "disease"
🌱 *Care tips* – watering, light, soil, fertilizer and more
💬 *Answer plant questions* – agronomy, horticulture, soil science, farm management and related fields
🎙️ *Voice notes* – send a voice note and I'll reply with voice too

*How to use me:*
• Snap or upload a plant photo to identify it
• Add a caption (e.g. "yellow leaves problem") to check for disease
• Or just type your plant question

_Plants only, please. Let's grow together!_ 🌾`;

async function handleImage(jid, buffer, mime, caption) {
  const wantsDisease = DISEASE_WORDS.test(caption || '');
  let species = [];
  try { species = await identifySpecies(buffer, mime); }
  catch (e) { console.error('[PlantNet]', e.message); }

  const top = species[0];
  if (top) lastSpecies.set(jid, `${top.sci}${top.common ? ` (${top.common})` : ''}`);

  const speciesBlock = top
    ? `*🌿 Plant Identification*\n` +
      species.map((s, i) =>
        `${i + 1}. *${s.sci}*${s.common ? ` – ${s.common}` : ''}\n   Family: ${s.family || 'N/A'} • Confidence: ${s.score}%`).join('\n')
    : '';

  if (wantsDisease) {
    const ctx = top ? `The plant appears to be ${top.sci} (${top.common || 'no common name'}).` : 'Species unknown.';
    const prompt = `${ctx}\nUser caption: "${caption}"\nExamine the photo and give: *Likely problem* (name and confidence), *Visible symptoms*, *Possible causes*, *Treatment* (cultural, organic, chemical), and *Prevention*. If the image is not a plant or is unclear, say so and ask for a clearer photo of the affected part.`;
    const answer = await chat(jid, prompt, { image: buffer, imageMime: mime });
    remember(jid, 'user', `[Photo of ${top?.sci || 'a plant'}] ${caption}`);
    remember(jid, 'assistant', answer);
    return `${speciesBlock ? speciesBlock + '\n\n' : ''}*🦠 Disease Diagnosis*\n${answer}\n\n_AI diagnosis from a photo is a guide. Confirm with a local extension officer for serious outbreaks._`;
  }

  if (!top) {
    const answer = await chat(jid,
      `The user sent a plant photo${caption ? ` with caption: "${caption}"` : ''}. PlantNet could not identify it. Describe what you see, give your best guess of what plant it might be, and tell them how to take a better photo (leaf, flower, fruit, close-up, good light). If it is not a plant, say so.`,
      { image: buffer, imageMime: mime });
    return answer;
  }

  const q = caption?.trim() ? `Also answer the user's caption: "${caption}".` : '';
  const tips = await chat(jid,
    `Plant identified: ${top.sci} (${top.common || 'no common name'}), family ${top.family}. Give a short profile and *Care tips*: light, water, soil, fertilizer, temperature, common pests/diseases, and one interesting use or fact. ${q}`);
  remember(jid, 'user', `[Photo identified as ${top.sci}] ${caption || ''}`);
  remember(jid, 'assistant', tips);
  return `${speciesBlock}\n\n${tips}${top.score < 30 ? '\n\n_⚠️ Low confidence. Try a clear close-up of a leaf, flower or fruit._' : ''}`;
}

/* ---------------- BOT ---------------- */
async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_info');
  const { version } = await fetchLatestBaileysVersion();
  const logger = pino({ level: 'silent' });

  const sock = makeWASocket({ version, auth: state, logger, browser: ['Jessica Bot', 'Chrome', '1.0'] });
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      dash.qr = qr;
      dash.status = 'waiting_for_scan';
      console.log('Scan the QR on the dashboard (or below):');
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'connecting' && !dash.qr) dash.status = 'connecting';
    if (connection === 'open') {
      dash.status = 'connected';
      dash.qr = null;
      dash.number = sock.user?.id?.split(':')[0]?.split('@')[0] || null;
      console.log(`✅ ${BOT} is online`);
    }
    if (connection === 'close') {
      dash.qr = null;
      dash.number = null;
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        dash.status = 'logged_out';
        console.log('Logged out. Delete the auth_info folder and restart.');
      } else {
        dash.status = 'disconnected';
        console.log('Connection closed, reconnecting...');
        start();
      }
    }
  });

  // Typing indicator helper
  const withPresence = async (jid, type, fn) => {
    await sock.sendPresenceUpdate(type, jid);
    const timer = setInterval(() => sock.sendPresenceUpdate(type, jid).catch(() => {}), 7000);
    try { return await fn(); }
    finally { clearInterval(timer); await sock.sendPresenceUpdate('paused', jid).catch(() => {}); }
  };

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      const jid = msg.key.remoteJid;
      if (!msg.message || msg.key.fromMe || !jid || jid.endsWith('@g.us') || jid === 'status@broadcast') continue;

      const content = normalizeMessageContent(msg.message);
      const name = msg.pushName || 'there';
      const caption = content.imageMessage?.caption || '';
      const text = content.conversation || content.extendedTextMessage?.text || caption;
      const isImage = !!content.imageMessage;
      const isAudio = !!content.audioMessage;

      try {
        await sock.readMessages([msg.key]);

        // Greeting
        if (!isImage && !isAudio && text && GREETING.test(text)) {
          await withPresence(jid, 'composing', () => new Promise((r) => setTimeout(r, 1200)));
          await sock.sendMessage(jid, { text: greetingText(name) }, { quoted: msg });
          continue;
        }

        // Photo
        if (isImage) {
          const reply = await withPresence(jid, 'composing', async () => {
            const buf = await downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
            return handleImage(jid, buf, content.imageMessage.mimetype || 'image/jpeg', caption);
          });
          await sock.sendMessage(jid, { text: reply }, { quoted: msg });
          continue;
        }

        // Voice note
        if (isAudio) {
          const { reply, audio } = await withPresence(jid, 'recording', async () => {
            const buf = await downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
            const heard = await transcribe(buf, content.audioMessage.mimetype?.split(';')[0] || 'audio/ogg');
            if (!heard) return { reply: "I couldn't hear that clearly. Please try again. 🎙️" };
            const ctx = lastSpecies.get(jid) ? `(Last plant discussed: ${lastSpecies.get(jid)}) ` : '';
            const answer = await chat(jid, ctx + heard);
            remember(jid, 'user', heard);
            remember(jid, 'assistant', answer);
            const out = { reply: `🎙️ _You said:_ "${heard}"\n\n${answer}` };
            try { out.audio = await textToSpeech(answer); } catch (e) { console.error('[TTS]', e.message); }
            return out;
          });
          await sock.sendMessage(jid, { text: reply }, { quoted: msg });
          if (audio) await sock.sendMessage(jid, { audio, mimetype: 'audio/mpeg', ptt: false });
          continue;
        }

        // Text question
        if (text) {
          const answer = await withPresence(jid, 'composing', async () => {
            const ctx = lastSpecies.get(jid) ? `(Last plant discussed: ${lastSpecies.get(jid)}) ` : '';
            const a = await chat(jid, ctx + text);
            remember(jid, 'user', text);
            remember(jid, 'assistant', a);
            return a;
          });
          await sock.sendMessage(jid, { text: answer }, { quoted: msg });
        }
      } catch (err) {
        console.error('Handler error:', err);
        await sock.sendMessage(jid, { text: `Sorry ${name}, I ran into a problem. Please try again in a moment. 🌱` }).catch(() => {});
      }
    }
  });
}

start();
