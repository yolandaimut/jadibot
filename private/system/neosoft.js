import axios from 'axios';
import fs from 'fs';

// CLASS ASKME UNTUK DETEKSI GAMBAR (VISION)
export class AskMe {
    constructor() {
        this.askmeUrl = "https://askme.matlubapps.com/ask-me";
        this.askmeKey = "ak8asda9$5kpq";
        this.askmeModel = "gpt_4__1_nano";
        this.history = [];
    }

    async resolveMedia(input) {
        if (!input) return "";
        if (Buffer.isBuffer(input)) return input.toString("base64");
        
        if (typeof input === "string") {
            if (input.startsWith("http://") || input.startsWith("https://")) {
                const { data } = await axios.get(input, { responseType: "arraybuffer", timeout: 30000 });
                return Buffer.from(data).toString("base64");
            }
            if (input.startsWith("data:")) return input.split(",")[1];
            if (fs.existsSync(input)) return fs.readFileSync(input).toString("base64");
            return input;
        }
        return "";
    }

    async chatImage(prompt, image) {
        const b64 = await this.resolveMedia(image);
        if (!b64) throw new Error("Gambar gagal dikonversi ke base64");

        this.history.push({ role: "user", content: prompt, data: b64 });
        const { data } = await axios.post(
            this.askmeUrl, 
            { history: this.history, isPremium: false, modelname: this.askmeModel }, 
            { headers: { "Content-Type": "application/json", key: this.askmeKey }, timeout: 60000 }
        );

        const reply = data?.msg || data?.text || data?.result?.answer || data?.result;
        if (!reply) throw new Error("Empty response from server");

        this.history.push({ role: "assistant", content: String(reply), data: "" });
        return { code: 200, msg: String(reply), source: "askme" };
    }

    async chat(prompt, { image } = {}) {
        if (image) return this.chatImage(prompt || "deskripsikan gambar ini secara detail", image);
        return null;
    }
}

// API NEOSOFT UNTUK TEKS / OBROLAN
export function extractAIReply(data) {
    if (!data) return null;
    if (typeof data === 'string') return data.trim() || null;
    
    const candidates = [
        data.answer, data.text, data.msg, data.response, data.reply,
        data.result?.answer, data.result?.text, data.result?.msg, data.result?.response, data.result?.reply,
        data.data?.answer, data.data?.text, data.data?.msg, data.data?.response, data.data?.reply,
        typeof data.result === 'string' ? data.result : null,
        typeof data.data === 'string' ? data.data : null
    ];
    for (const value of candidates) {
        if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return null;
}

export function extractSessionId(data) {
    if (!data || typeof data !== 'object') return null;
    return (data.sessionId || data.session_id || data.sid || data.result?.sessionId || data.result?.session_id || data.result?.sid || data.data?.sessionId || data.data?.session_id || data.data?.sid || null);
}

export async function askAI(prompt, sessionId = null) {
    try {
        const params = { text: prompt };
        if (sessionId) params.sessionId = sessionId;

        const response = await axios.get('https://api.neosoft.best/api/ai/gemini', {
            params,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/151.0.0.0 Mobile Safari/537.36',
                Accept: 'application/json, text/plain, */*'
            },
            timeout: 60000,
            validateStatus: status => status >= 200 && status < 500
        });

        if (response.status >= 400) return { reply: null, sessionId: null };

        const reply = extractAIReply(response.data);
        const newSessionId = extractSessionId(response.data);

        if (!reply) return { reply: null, sessionId: newSessionId || sessionId || null };
        return { reply, sessionId: newSessionId || sessionId || null };
    } catch (e) {
        return { reply: null, sessionId: null };
    }
}
