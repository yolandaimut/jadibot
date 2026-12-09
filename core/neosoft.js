// mesin ai terpadu berbasis google gemini api resmi untuk ai persona, cs ai, dan private bot
import axios from 'axios';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

// konfigurasi endpoint dan model gemini terverifikasi status 200
const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash'
];
const GEMINI_REQUEST_TIMEOUT_MS = 40000;
const GEMINI_SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_GEMINI_SESSIONS = 150;
const MAX_STORED_TURNS_PER_SESSION = 10;
// daftar api key bawaan untuk fallback otomatis jika environment kosong atau sebagai cadangan
const GEMINI_API_KEY = [
  'AIzaSyArbqeN9QZNeFOwQCtBOkuMGWuWn-vidWU',
  'AQ.Ab8RN6LTp5QB1hOyc44Sld1X7IgVZ1VcZHGKEN1ztkRpgnuDLQ',
  'AIzaSyCun5-hJVylxNsFCu3ASIMH7ivxEbgIciI',
  'AQ.Ab8RN6I79f_oq9YhqSuV4EwWOLpJULlVPSLp-RHAXMVWTz1PEw'
];

const KEY_COOLDOWN_RATE_LIMIT_MS = 60 * 1000;
const KEY_COOLDOWN_INVALID_MS = 10 * 60 * 1000;

const geminiSessions = new Map();
const apiKeyCooldownUntil = new Map();
let nextApiKeyCursor = 0;

// menggabungkan api key dari environment dan array lokal secara unik
function getConfiguredGeminiKeys() {
  const envRaw = [process.env.GEMINI_API_KEY, process.env.GOOGLE_API_KEY]
    .filter(Boolean)
    .join(',');

  const envKeys = envRaw
    .split(/[\n,]+/)
    .map((key) => key.trim())
    .filter(Boolean);

  const localKeys = Array.isArray(GEMINI_API_KEY)
    ? GEMINI_API_KEY.map((key) => String(key || '').trim()).filter(Boolean)
    : [];

  return Array.from(new Set([...envKeys, ...localKeys]));
}

// menandai api key bermasalah ke cooldown sementara agar langsung dilewati pada percobaan berikutnya
function markGeminiKeyCooldown(apiKey, durationMs, reason = '') {
  if (!apiKey) return;
  apiKeyCooldownUntil.set(apiKey, {
    until: Date.now() + Math.max(5000, Number(durationMs) || KEY_COOLDOWN_RATE_LIMIT_MS),
    reason: String(reason || '').slice(0, 120)
  });
}

// menyusun urutan api key sehat terlebih dahulu dengan rotasi adil lalu key cooldown sebagai cadangan terakhir
function buildOrderedGeminiKeyQueue(keysList = []) {
  if (!Array.isArray(keysList) || keysList.length === 0) return [];
  const nowMs = Date.now();
  const startIdx = nextApiKeyCursor % keysList.length;
  nextApiKeyCursor = (nextApiKeyCursor + 1) % keysList.length;

  const rotated = [];
  for (let offset = 0; offset < keysList.length; offset += 1) {
    rotated.push(keysList[(startIdx + offset) % keysList.length]);
  }

  const healthyKeys = [];
  const coolingKeys = [];

  for (const key of rotated) {
    const cooldownInfo = apiKeyCooldownUntil.get(key);
    if (!cooldownInfo || nowMs >= cooldownInfo.until) {
      if (cooldownInfo) apiKeyCooldownUntil.delete(key);
      healthyKeys.push(key);
    } else {
      coolingKeys.push({ key, until: cooldownInfo.until });
    }
  }

  coolingKeys.sort((a, b) => a.until - b.until);
  return [...healthyKeys, ...coolingKeys.map((item) => item.key)];
}

// menyusun urutan model gemini aktif berdasarkan environment dan daftar cadangan
function getGeminiModelFallbackList(customModel = '') {
  const envModel = String(customModel || process.env.GEMINI_MODEL || '').trim();
  const ordered = [envModel, ...DEFAULT_GEMINI_MODELS].filter(Boolean);
  return Array.from(new Set(ordered));
}

// membersihkan sesi percakapan gemini yang sudah kedaluwarsa atau melebihi batas memori
function pruneGeminiSessions() {
  const nowMs = Date.now();
  for (const [sid, entry] of geminiSessions.entries()) {
    if (!entry || nowMs - Number(entry.updatedAt || 0) > GEMINI_SESSION_TTL_MS) {
      geminiSessions.delete(sid);
    }
  }
  while (geminiSessions.size > MAX_GEMINI_SESSIONS) {
    const oldestKey = geminiSessions.keys().next().value;
    if (!oldestKey) break;
    geminiSessions.delete(oldestKey);
  }
}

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

// mengonversi input gambar berupa buffer, path file, atau data url menjadi inline_data gemini
function resolveImageToInlinePart(imageInput) {
  if (!imageInput) return null;

  if (Buffer.isBuffer(imageInput)) {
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

// mengekstrak teks jawaban bersih dari respons gemini dengan mengabaikan blok thought internal
function extractGeminiCandidateText(payload) {
  const parts = payload?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts) || parts.length === 0) return null;

  const visibleTexts = parts
    .filter((part) => part && part.thought !== true && typeof part.text === 'string' && part.text.trim())
    .map((part) => part.text);

  if (visibleTexts.length > 0) {
    return visibleTexts.join('').trim();
  }

  const fallbackTexts = parts
    .filter((part) => part && typeof part.text === 'string' && part.text.trim())
    .map((part) => part.text);

  return fallbackTexts.length > 0 ? fallbackTexts.join('').trim() : null;
}

// klien resmi google gemini rest api dengan fallback otomatis lintas api key dan lintas model
export class GeminiClient {
  constructor(cfg = {}) {
    if (Array.isArray(cfg.apiKey)) {
      this.apiKeys = cfg.apiKey.map((k) => String(k || '').trim()).filter(Boolean);
    } else if (typeof cfg.apiKey === 'string' && cfg.apiKey.trim()) {
      this.apiKeys = cfg.apiKey
        .split(/[\n,]+/)
        .map((k) => k.trim())
        .filter(Boolean);
    } else {
      this.apiKeys = [];
    }
    this.model = String(cfg.model || '').trim();
    this.temperature = typeof cfg.temperature === 'number' ? cfg.temperature : 0.7;
    this.maxOutputTokens = typeof cfg.maxOutputTokens === 'number' ? cfg.maxOutputTokens : 2048;
  }

  // mengirim permintaan generateContent dengan mencoba semua api key sehat berurutan sebelum ganti model
  async generate({ contents = [], systemInstruction = '', model = '', temperature, maxOutputTokens } = {}) {
    const rawKeys = this.apiKeys.length > 0 ? this.apiKeys : getConfiguredGeminiKeys();
    if (rawKeys.length === 0) {
      throw new Error('GEMINI_API_KEY belum diatur di environment atau array GEMINI_API_KEY.');
    }

    const orderedKeys = buildOrderedGeminiKeyQueue(rawKeys);
    const models = getGeminiModelFallbackList(model || this.model);
    const requestBody = {
      contents,
      generationConfig: {
        temperature: typeof temperature === 'number' ? temperature : this.temperature,
        maxOutputTokens: typeof maxOutputTokens === 'number' ? maxOutputTokens : this.maxOutputTokens
      }
    };

    const cleanSystem = String(systemInstruction || '').trim();
    if (cleanSystem) {
      requestBody.systemInstruction = {
        parts: [{ text: cleanSystem }]
      };
    }

    const deadKeysThisRequest = new Set();
    let lastError = null;

    for (const activeModel of models) {
      const endpointUrl = `${GEMINI_API_BASE_URL}/${encodeURIComponent(activeModel)}:generateContent`;

      for (const activeKey of orderedKeys) {
        if (deadKeysThisRequest.has(activeKey)) continue;
        const maskedKey = `${activeKey.slice(0, 6)}...${activeKey.slice(-4)}`;

        try {
          const response = await fetch(endpointUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': activeKey
            },
            body: JSON.stringify(requestBody),
            signal: AbortSignal.timeout(GEMINI_REQUEST_TIMEOUT_MS)
          });

          const data = await response.json().catch(() => ({}));
          if (!response.ok) {
            const errMsg = String(data?.error?.message || `HTTP ${response.status}`);
            const errLower = errMsg.toLowerCase();
            lastError = new Error(`[${activeModel}][${maskedKey}] ${errMsg}`);

            const isAuthOrInvalidKey =
              response.status === 401 ||
              response.status === 403 ||
              (response.status === 400 && /(api[_ ]?key|credential|unauthenticated|permission|invalid argument)/i.test(errLower));

            if (isAuthOrInvalidKey) {
              deadKeysThisRequest.add(activeKey);
              markGeminiKeyCooldown(activeKey, KEY_COOLDOWN_INVALID_MS, errMsg);
              console.warn(`[GEMINI KEY SKIP] ${maskedKey} dinonaktifkan sementara (${response.status}): ${errMsg}`);
              continue;
            }

            if (response.status === 429 || errLower.includes('quota') || errLower.includes('resource_exhausted')) {
              markGeminiKeyCooldown(activeKey, KEY_COOLDOWN_RATE_LIMIT_MS, errMsg);
              console.warn(`[GEMINI RATE LIMIT] ${maskedKey} kena limit di ${activeModel}, fallback ke key berikutnya.`);
              continue;
            }

            console.warn(`[GEMINI FALLBACK] ${maskedKey} gagal (${response.status}) di ${activeModel}, mencoba key berikutnya.`);
            continue;
          }

          const replyText = extractGeminiCandidateText(data);
          if (replyText) {
            apiKeyCooldownUntil.delete(activeKey);
            return { text: replyText, model: activeModel, raw: data };
          }

          lastError = new Error(`[${activeModel}][${maskedKey}] Respons Gemini kosong.`);
        } catch (fetchErr) {
          lastError = new Error(`[${activeModel}][${maskedKey}] ${fetchErr?.message || fetchErr}`);
          console.warn(`[GEMINI NETWORK FALLBACK] ${maskedKey} error di ${activeModel}: ${fetchErr?.message || fetchErr}`);
        }
      }
    }

    throw lastError || new Error('Seluruh API key dan model Gemini gagal merespons.');
  }
}

// kelas cadangan deteksi gambar vision menggunakan askme bila gemini api key belum dipasang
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

  const geminiText = extractGeminiCandidateText(data);
  if (geminiText) return geminiText;

  const candidates = [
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
    data.data?.text,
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
    data.sessionId ||
    data.session_id ||
    data.sid ||
    data.result?.sessionId ||
    data.data?.sessionId ||
    null
  );
}

// mengirim pertanyaan ke gemini api dengan pelacakan riwayat percakapan per sessionId
export async function askAI(prompt, sessionId = null, opts = {}) {
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) return { reply: null, sessionId: sessionId || null };

  pruneGeminiSessions();

  const useSessionHistory = opts.stateless !== true;
  const cleanSid = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : '';
  const existingSession = useSessionHistory && cleanSid ? geminiSessions.get(cleanSid) : null;
  const activeSid = existingSession ? cleanSid : `gem_${crypto.randomBytes(6).toString('hex')}`;
  const history = existingSession ? [...existingSession.contents] : [];

  const userParts = [{ text: cleanPrompt }];
  const imagePart = resolveImageToInlinePart(opts.imageBuffer || opts.imagePath || null);
  if (imagePart) {
    userParts.push(imagePart);
  }

  const contents = [...history, { role: 'user', parts: userParts }];

  try {
    const client = new GeminiClient({
      apiKey: opts.apiKey || '',
      model: opts.model || '',
      temperature: opts.temperature,
      maxOutputTokens: opts.maxOutputTokens
    });

    const result = await client.generate({
      contents,
      systemInstruction: opts.systemInstruction || ''
    });

    if (!result?.text) {
      return { reply: null, sessionId: existingSession ? activeSid : null };
    }

    if (useSessionHistory) {
      const nextHistory = [
        ...history,
        { role: 'user', parts: [{ text: cleanPrompt.slice(0, 1800) }] },
        { role: 'model', parts: [{ text: result.text.slice(0, 1800) }] }
      ].slice(-MAX_STORED_TURNS_PER_SESSION);

      geminiSessions.set(activeSid, {
        contents: nextHistory,
        updatedAt: Date.now()
      });
    }

    return {
      reply: result.text,
      sessionId: useSessionHistory ? activeSid : null,
      model: result.model
    };
  } catch (geminiErr) {
    console.error('[GEMINI API ERROR]', geminiErr?.message || geminiErr);
    return { reply: null, sessionId: existingSession ? activeSid : null };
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

// gerbang utama permintaan teks ai terpusat melalui gemini api untuk ai persona, cs ai, dan private bot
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

// memproses balasan ai private bot dengan dukungan gambar multimodal bawaan gemini api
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
  if (!global.aiSessions[senderJid]) {
    global.aiSessions[senderJid] = { history: [], neoSessionId: null };
  }
  const session = global.aiSessions[senderJid];

  const ownerContext = `\nSTATUS USER:\n- User yang berbicara ini BUKAN ${username}.\n- Panggil user dengan namanya (${userName}) atau kata ganti santai.\n`;
  const historyText = session.history.slice(-8).join('\n') || '-';
  const rawTemplate = String(customPrompt || '').trim() || DEFAULT_PRIVATE_AI_PROMPT;
  const userInputLabel = cleanText || '[Mengirim Gambar]';

  const buildPromptWithImageContext = (imgCtx) => {
    let rendered = renderAiPromptTemplate(rawTemplate, {
      ainame,
      botName: ainame,
      username,
      userName,
      ownerContext,
      imageContext: imgCtx,
      historyText,
      userMessage: userInputLabel
    });
    if (!rawTemplate.includes('{userMessage}')) {
      rendered += `\n\n${imgCtx ? `${imgCtx}\n` : ''}RIWAYAT PERCAKAPAN:\n${historyText}\n\nUser (${userName}): ${userInputLabel}\n${ainame}:`;
    }
    return rendered;
  };

  let aiResult = null;

  if (mediaBuffer) {
    const directImageNote = '\nKONTEKS GAMBAR: User melampirkan gambar langsung pada pesan ini, lihat dan tanggapi gambarnya sesuai instruksi.\n';
    aiResult = await askAI(buildPromptWithImageContext(directImageNote), null, {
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
      aiResult = await askAI(buildPromptWithImageContext(fallbackImageContext), null, { stateless: true });
    }
  } else {
    aiResult = await askAI(buildPromptWithImageContext(''), null, { stateless: true });
  }

  if (aiResult?.reply) {
    session.history.push(`User: ${userInputLabel}`);
    session.history.push(`${ainame}: ${aiResult.reply}`);
    if (session.history.length > 10) session.history = session.history.slice(-10);
    return aiResult.reply;
  }

  return 'Duh, sistemku lagi agak ngelag nih bentar ya 😅';
}