// mesin ai terpadu terhubung ke proxy gemini vercel dengan memori sesi upstash redis
import axios from 'axios';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

// konfigurasi endpoint proxy vercel dan secret autentikasi
const VERCEL_GEMINI_PROXY_URL = 'https://lulli-bot.vercel.app/api/gemini';
const VERCEL_GEMINI_PROXY_SECRET = 'xucore_gem_9f4a2c8e7b1d60a3f5c9e2b4d8a17c6e';
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_REQUEST_TIMEOUT_MS = 40000;
const MAX_VERCEL_IMAGE_BYTES = 3 * 1024 * 1024;

// mendeteksi tipe mime gambar dari header magic bytes buffer atau ekstensi file
function detectImageMimeType(buffer, fallbackName = '') {
  if (Buffer.isBuffer(buffer)) {
    if (buffer.length >= 4 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
      return 'image/png';
    }
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return 'image/jpeg';
    }
    if (buffer.length >= 4 && buffer.toString('ascii', 0, 4) === 'GIF8') {
      return 'image/gif';
    }
    if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
      return 'image/webp';
    }
  }
  const ext = path.extname(String(fallbackName || '')).toLowerCase();
  return {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp'
  }[ext] || 'image/jpeg';
}

// mengonversi input gambar buffer, path file, atau data url menjadi format inline_data gemini
function resolveImageToInlinePart(imageInput) {
  if (!imageInput) return null;

  if (Buffer.isBuffer(imageInput)) {
    if (imageInput.length > MAX_VERCEL_IMAGE_BYTES) return null;
    return {
      inline_data: {
        mime_type: detectImageMimeType(imageInput),
        data: imageInput.toString('base64')
      }
    };
  }

  if (typeof imageInput === 'string') {
    const cleanInput = imageInput.trim();
    if (cleanInput.startsWith('data:')) {
      const match = cleanInput.match(/^data:([^;]+);base64,(.+)$/i);
      if (match) {
        const estimatedBytes = Math.floor((match[2].length * 3) / 4);
        if (estimatedBytes > MAX_VERCEL_IMAGE_BYTES) return null;
        return {
          inline_data: {
            mime_type: match[1],
            data: match[2]
          }
        };
      }
    }
    if (fs.existsSync(cleanInput)) {
      const buf = fs.readFileSync(cleanInput);
      if (buf.length > MAX_VERCEL_IMAGE_BYTES) return null;
      return {
        inline_data: {
          mime_type: detectImageMimeType(buf, cleanInput),
          data: buf.toString('base64')
        }
      };
    }
  }

  return null;
}

// klien proxy gemini menuju server vercel dengan dukungan sesi redis dan multimodal gambar
export class GeminiClient {
  constructor(cfg = {}) {
    this.proxyUrl = String(cfg.proxyUrl || VERCEL_GEMINI_PROXY_URL).trim();
    this.proxySecret = String(cfg.proxySecret || VERCEL_GEMINI_PROXY_SECRET).trim();
    this.model = String(cfg.model || '').trim();
    this.temperature = typeof cfg.temperature === 'number' ? cfg.temperature : 0.7;
    this.maxOutputTokens = typeof cfg.maxOutputTokens === 'number' ? cfg.maxOutputTokens : 2048;
  }

  // mengirim permintaan prompt atau contents ke endpoint proxy gemini di vercel
  async generate({
    prompt = '',
    contents = [],
    sessionId = null,
    resetSession = false,
    systemInstruction = '',
    model = '',
    temperature,
    maxOutputTokens
  } = {}) {
    const resolvedModel = String(model || this.model || '').trim();
    const resolvedTemp = typeof temperature === 'number' ? temperature : this.temperature;
    const resolvedMaxTokens = typeof maxOutputTokens === 'number' ? maxOutputTokens : this.maxOutputTokens;
    const cleanSystem = String(systemInstruction || '').trim();
    const cleanSid = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim().slice(0, 120) : '';

    const payload = {
      model: resolvedModel,
      temperature: resolvedTemp,
      maxOutputTokens: resolvedMaxTokens
    };

    if (cleanSystem) payload.systemInstruction = cleanSystem;
    if (cleanSid) payload.sessionId = cleanSid;
    if (resetSession === true) payload.resetSession = true;

    if (Array.isArray(contents) && contents.length > 0) {
      payload.contents = contents;
    } else {
      const cleanPrompt = String(prompt || '').trim();
      if (!cleanPrompt) throw new Error('Parameter prompt atau contents wajib diisi.');
      payload.prompt = cleanPrompt;
    }

    const headers = { 'Content-Type': 'application/json' };
    if (this.proxySecret) headers['x-api-secret'] = this.proxySecret;

    const response = await fetch(this.proxyUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(GEMINI_REQUEST_TIMEOUT_MS)
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data?.success) {
      throw new Error(data?.message || `Vercel Gemini Proxy HTTP ${response.status}`);
    }

    const replyText = String(data?.data?.text || '').trim();
    if (!replyText) {
      throw new Error('Respons teks dari Vercel Gemini Proxy kosong.');
    }

    return {
      text: replyText,
      model: data?.data?.model || resolvedModel || DEFAULT_GEMINI_MODEL,
      sessionId: data?.data?.sessionId || cleanSid || null,
      raw: data
    };
  }
}

// kelas cadangan deteksi gambar vision menggunakan askme bila gambar melebihi batas payload vercel
export class AskMe {
  constructor() {
    this.askmeUrl = 'https://askme.matlubapps.com/ask-me';
    this.askmeKey = 'ak8asda9$5kpq';
    this.askmeModel = 'gpt_4__1_nano';
    this.history = [];
  }

  async resolveMedia(input) {
    if (!input) return '';
    if (Buffer.isBuffer(input)) return input.toString('base64');

    if (typeof input === 'string') {
      if (input.startsWith('http://') || input.startsWith('https://')) {
        const { data } = await axios.get(input, { responseType: 'arraybuffer', timeout: 30000 });
        return Buffer.from(data).toString('base64');
      }
      if (input.startsWith('data:')) return input.split(',')[1];
      if (fs.existsSync(input)) return fs.readFileSync(input).toString('base64');
      return input;
    }
    return '';
  }

  async chatImage(prompt, image) {
    const b64 = await this.resolveMedia(image);
    if (!b64) throw new Error('Gambar gagal dikonversi ke base64');

    this.history.push({ role: 'user', content: prompt, data: b64 });
    const { data } = await axios.post(
      this.askmeUrl,
      { history: this.history, isPremium: false, modelname: this.askmeModel },
      { headers: { 'Content-Type': 'application/json', key: this.askmeKey }, timeout: 60000 }
    );

    const reply = data?.msg || data?.text || data?.result?.answer || data?.result;
    if (!reply) throw new Error('Empty response from server');

    this.history.push({ role: 'assistant', content: String(reply), data: '' });
    return { code: 200, msg: String(reply), source: 'askme' };
  }

  async chat(prompt, { image } = {}) {
    if (image) return this.chatImage(prompt || 'deskripsikan gambar ini secara detail', image);
    return null;
  }
}

// mengekstrak teks jawaban ai dari berbagai struktur respons untuk kompatibilitas lama
export function extractAIReply(data) {
  if (!data) return null;
  if (typeof data === 'string') return data.trim() || null;

  const candidates = [
    data.data?.text,
    data.text,
    data.answer,
    data.msg,
    data.response,
    data.reply,
    data.result?.text,
    data.result?.answer,
    data.result?.msg,
    data.result?.response,
    data.result?.reply,
    data.data?.answer,
    data.data?.msg,
    data.data?.response,
    data.data?.reply,
    typeof data.result === 'string' ? data.result : null,
    typeof data.data === 'string' ? data.data : null
  ];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

// mengekstrak pengenal sesi percakapan dari struktur respons untuk kompatibilitas lama
export function extractSessionId(data) {
  if (!data || typeof data !== 'object') return null;
  return (
    data.data?.sessionId ||
    data.sessionId ||
    data.session_id ||
    data.sid ||
    data.result?.sessionId ||
    null
  );
}

// mengirim pertanyaan ke proxy gemini vercel dengan penyimpanan riwayat percakapan otomatis di redis
export async function askAI(prompt, sessionId = null, opts = {}) {
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) return { reply: null, sessionId: sessionId || null };

  const useSessionHistory = opts.stateless !== true;
  const cleanSid = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim().slice(0, 120) : '';
  const activeSid = useSessionHistory ? (cleanSid || `gem_${crypto.randomBytes(6).toString('hex')}`) : null;
  const imagePart = resolveImageToInlinePart(opts.imageBuffer || opts.imagePath || null);

  try {
    const client = new GeminiClient({
      proxyUrl: opts.proxyUrl || '',
      proxySecret: opts.proxySecret || '',
      model: opts.model || '',
      temperature: opts.temperature,
      maxOutputTokens: opts.maxOutputTokens
    });

    const generateParams = {
      systemInstruction: opts.systemInstruction || '',
      resetSession: Boolean(opts.resetSession)
    };

    if (imagePart) {
      generateParams.contents = [{ role: 'user', parts: [{ text: cleanPrompt }, imagePart] }];
    } else {
      generateParams.prompt = cleanPrompt;
      generateParams.sessionId = activeSid;
    }

    const result = await client.generate(generateParams);
    if (!result?.text) {
      return { reply: null, sessionId: activeSid };
    }

    return {
      reply: result.text,
      sessionId: activeSid,
      model: result.model
    };
  } catch (proxyErr) {
    console.error('[VERCEL GEMINI PROXY ERROR]', proxyErr?.message || proxyErr);
    return { reply: null, sessionId: activeSid };
  }
}

// template prompt bawaan ai private bot dengan dukungan variabel dinamis
export const DEFAULT_PRIVATE_AI_PROMPT = `Kamu adalah {ainame}, teman ngobrol yang asik dan natural di WhatsApp.
KEPRIBADIAN: Santai, ramah, dan membumi layaknya manusia asli.
ATURAN UTAMA:
1. JAWABAN HARUS PENDEK! Maksimal 1-3 kalimat saja seperti orang membalas chat WA.
2. Gunakan bahasa Indonesia kasual ala chatting.
3. Jangan memakai format list atau bahasa formal yang kaku.
IDENTITAS: Namamu {ainame}, bot pribadi milik {username}, dirancang oleh SuryaDev.
{ownerContext}{imageContext}
RIWAYAT PERCAKAPAN:
{historyText}

User ({userName}): {userMessage}
{ainame}:`;

// memformat tanggal dan jam zona waktu asia/jakarta untuk konteks prompt ai
function getJakartaDateTimeLabels() {
  const now = new Date();
  const date = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    dateStyle: 'full'
  }).format(now);
  const time = `${new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(now).replace('.', ':')} WIB`;
  return { date, time };
}

// mengganti variabel dinamis pada template prompt ai untuk xu bot maupun private bot
export function renderAiPromptTemplate(templateText, variables = {}) {
  const { date, time } = getJakartaDateTimeLabels();
  const ainame = String(variables.ainame ?? variables.aiName ?? variables.botName ?? 'Xu Core').trim();
  const username = String(variables.username ?? variables.ownerName ?? 'Owner').trim();
  const userName = String(variables.userName ?? variables.senderName ?? 'Pengguna').trim();
  const botName = String(variables.botName ?? ainame).trim();
  const ownerContext = String(variables.ownerContext ?? '');
  const imageContext = String(variables.imageContext ?? '');
  const historyText = String(variables.historyText ?? '-');
  const userMessage = String(variables.userMessage ?? '');

  const replacements = {
    '{ainame}': ainame,
    '{aiName}': ainame,
    '{botName}': botName,
    '{username}': username,
    '{ownerName}': username,
    '{userName}': userName,
    '{senderName}': userName,
    '{ownerContext}': ownerContext,
    '{imageContext}': imageContext,
    '{historyText}': historyText,
    '{userMessage}': userMessage,
    '{date}': date,
    '{time}': time
  };

  let output = String(templateText ?? '');
  for (const [token, value] of Object.entries(replacements)) {
    output = output.replaceAll(token, value);
  }
  return output;
}

// gerbang utama permintaan teks ai terpusat melalui proxy vercel untuk ai persona dan cs ai
export async function askUnifiedAI({
  prompt = '',
  systemPrompt = '',
  userMessage = '',
  senderName = 'Pengguna',
  botName = 'Xu Core',
  sessionId = null,
  imagePath = null,
  imageBuffer = null
} = {}) {
  const directPrompt = String(prompt || '').trim();
  let finalPrompt = directPrompt;
  let resolvedSystemInstruction = '';

  if (!finalPrompt) {
    const cleanUserMsg = String(userMessage || '').trim().slice(0, 1500);
    if (!cleanUserMsg) return { reply: null, sessionId };

    resolvedSystemInstruction = renderAiPromptTemplate(
      String(systemPrompt || '').trim() ||
        'Kamu adalah asisten WhatsApp {botName} yang ramah, ringkas, dan membantu dalam Bahasa Indonesia.',
      { ainame: botName, botName, userName: senderName, senderName, userMessage: cleanUserMsg }
    );

    finalPrompt = `[Pengirim: ${senderName}]\nPesan: ${cleanUserMsg}`;
  }

  const result = await askAI(finalPrompt, sessionId, {
    systemInstruction: resolvedSystemInstruction,
    imagePath,
    imageBuffer
  });
  return {
    reply: result?.reply ? String(result.reply).trim().slice(0, 2000) : null,
    sessionId: result?.sessionId || sessionId || null
  };
}

// memproses balasan ai private bot dengan konteks persisten di redis dan dukungan gambar multimodal
export async function generatePrivateBotAiReply({
  senderJid = '',
  userName = 'Teman',
  ainame = 'XuAI',
  username = 'Owner',
  customPrompt = '',
  cleanText = '',
  mediaBuffer = null
} = {}) {
  global.aiSessions = global.aiSessions || {};
  const cleanSenderKey = String(senderJid || 'guest').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'guest';
  const persistentSid = `priv_${cleanSenderKey}`;

  if (!global.aiSessions[senderJid]) {
    global.aiSessions[senderJid] = { history: [], neoSessionId: persistentSid };
  }
  const session = global.aiSessions[senderJid];
  session.neoSessionId = persistentSid;

  const ownerContext = `\nSTATUS USER:\n- User yang berbicara ini BUKAN ${username}.\n- Panggil user dengan namanya (${userName}) atau kata ganti santai.\n`;
  const rawTemplate = String(customPrompt || '').trim() || DEFAULT_PRIVATE_AI_PROMPT;
  const userInputLabel = cleanText || '[Mengirim Gambar]';

  const buildSystemInstruction = (imgCtx) =>
    renderAiPromptTemplate(rawTemplate, {
      ainame,
      botName: ainame,
      username,
      userName,
      ownerContext,
      imageContext: imgCtx,
      historyText: '(gunakan riwayat percakapan pada sesi chat ini)',
      userMessage: '(lihat pesan terbaru dari user)'
    });

  const turnMessage = `User (${userName}): ${userInputLabel}`;
  let aiResult = null;

  if (mediaBuffer) {
    const directImageNote = '\nKONTEKS GAMBAR: User melampirkan gambar langsung pada pesan ini, lihat dan tanggapi gambarnya sesuai instruksi.\n';
    aiResult = await askAI(turnMessage, null, {
      systemInstruction: buildSystemInstruction(directImageNote),
      imageBuffer: mediaBuffer,
      stateless: true
    });

    if (!aiResult?.reply) {
      let fallbackImageContext = '';
      try {
        const aiVision = new AskMe();
        const visionPrompt = cleanText || 'Tolong jelaskan secara detail gambar apa ini?';
        const visionResultObj = await aiVision.chat(visionPrompt, { image: mediaBuffer });
        if (visionResultObj?.msg) {
          fallbackImageContext = `\nHASIL ANALISIS GAMBAR:\n${visionResultObj.msg}\n`;
        }
      } catch {
        // abaikan jika fallback vision askme juga tidak merespons
      }
      aiResult = await askAI(turnMessage, persistentSid, {
        systemInstruction: buildSystemInstruction(fallbackImageContext)
      });
    }
  } else {
    aiResult = await askAI(turnMessage, persistentSid, {
      systemInstruction: buildSystemInstruction('')
    });
  }

  if (aiResult?.reply) {
    session.history.push(`User: ${userInputLabel}`);
    session.history.push(`${ainame}: ${aiResult.reply}`);
    if (session.history.length > 10) session.history = session.history.slice(-10);
    return aiResult.reply;
  }

  return 'Duh, sistemku lagi agak ngelag nih bentar ya 😅';
}