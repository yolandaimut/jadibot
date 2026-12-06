import fetch from 'node-fetch';
import FormData from 'form-data';
import filetype from 'file-type';
const { fromBuffer } = filetype;
import axios from 'axios';
import * as cheerio from 'cheerio';
import mime from 'mime-types';
import crypto from 'crypto';

// Fungsi bantuan
const generateRandomString = (length = 8) => crypto.randomBytes(length).toString('hex');
const getExtMime = async (buffer) => {
    const fileInfo = await fromBuffer(buffer);
    return fileInfo || { ext: 'bin', mime: 'application/octet-stream' };
};

// 1. IKYY UPLOADER (HuggingFace Space)
export const ikyyUpload = async (buffer) => {
    try {
        const { ext, mime: mimeType } = await getExtMime(buffer);
        const filename = `${generateRandomString()}.${ext}`;
        
        const formData = new FormData();
        formData.append("file", buffer, { filename, contentType: mimeType });

        const response = await axios.post("https://ikyy-upload-file.hf.space/upload", formData, {
            headers: formData.getHeaders()
        });

        return response.data.fileUrl;
    } catch (e) {
        throw new Error("Error mengunggah ke ikyy: " + e.message);
    }
};

// 2. TOP4TOP
export const uploadToTop4Top = async (buffer) => {
    const { ext } = await getExtMime(buffer);
    const data = new FormData();
    
    data.append('file_1_', buffer, { filename: `v-${Date.now()}.${ext}` });
    data.append('submitr', '[ رفع الملفات ]');
    
    const r = await fetch('https://top4top.io/index.php', { method: 'POST', body: data });
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    
    const html = await r.text();
    const $ = cheerio.load(html);
    const downloadUrl = $('input[readonly="readonly"][class="all_boxes"]')
        .map((i, el) => $(el).val()).get().find(v => v.endsWith(ext));
    
    if (!downloadUrl) throw new Error('Error saat mendapatkan link Top4Top.');
    return downloadUrl;
};

// 3. ZENZXZ UPLOADER
export const uploadToZen = async (buffer) => {
    const { ext } = await getExtMime(buffer);
    const form = new FormData();
    
    form.append('file', buffer, `v-${Date.now()}.${ext}`);
    const res = await fetch('https://uploader.zenzxz.dpdns.org/upload', {
        method: 'POST',
        body: form,
        headers: {
            ...form.getHeaders(),
            'User-Agent': 'Mozilla/5.0',
            'Origin': 'https://uploader.zenzxz.dpdns.org',
            'Referer': 'https://uploader.zenzxz.dpdns.org/'
        }
    });
    
    const html = await res.text();
    const match = html.match(/href="(https?:\/\/uploader\.zenzxz\.dpdns\.org\/uploads\/[^"]+)"/);
    if (!match) throw new Error('Error saat mendapatkan link dari zenzxz.');
    return match[1];
};

// 4. POMF CDN
export const pomfCDN = async (buffer) => {
    const { ext } = await getExtMime(buffer);
    const mimeType = mime.lookup(ext) || 'application/octet-stream';
    const formData = new FormData();
    
    formData.append('files[]', buffer, { filename: `v-${Date.now()}.${ext}`, contentType: mimeType });

    const response = await axios.post('https://pomf.lain.la/upload.php', formData, {
        headers: formData.getHeaders(),
    });
    
    if (!response.data?.files?.[0]) throw new Error('Respons PomfCDN tidak valid.');
    return response.data.files[0].url;
};

// 5. FILE.IO
export const fileIO = async (buffer) => {
    const { ext } = await getExtMime(buffer);
    const formData = new FormData();
    
    formData.append('file', buffer, { filename: `v-${Date.now()}.${ext}` });
    const response = await axios.post('https://file.io/?expires=1d', formData, {
        headers: formData.getHeaders(),
    });
    
    if (!response.data?.success) throw new Error('File upload failed.');
    return response.data.link;
};

// 6. TELEGRAPH
export const Telegraph = async (buffer) => {
    const { ext } = await getExtMime(buffer);
    let form = new FormData();
    
    form.append("images", buffer, { filename: `v-${Date.now()}.${ext}` });

    let { data: uploads } = await axios.post("https://telegraph.zorner.men/upload", form, {
        headers: form.getHeaders()
    });
    
    if (!uploads?.links?.[0]) throw new Error('Respons Telegraph tidak valid.');
    return uploads.links[0];
};

// 7. NEKOHIME (PERMANEN)
export const uploadPermanent = async (buffer) => {
    const { ext } = await getExtMime(buffer);
    const randomName = `${generateRandomString()}.${ext}`;
    const formData = new FormData();
    
    formData.append('file', buffer, { filename: randomName });
    
    const response = await axios.post('https://cdn.nekohime.site/upload', formData, {
        headers: formData.getHeaders(),
    });
    
    if (!response.data?.files?.[0]) throw new Error('CDN Response is invalid or empty');
    return response.data.files[0].url;
};

// 8. IKYYXD (SEMENTARA)
export const uploadTemporary = async (buffer) => {
    const { ext, mime: mimeType } = await getExtMime(buffer);
    const randomName = `${generateRandomString()}.${ext}`;
    const form = new FormData();
    
    form.append('file', buffer, { filename: randomName, contentType: mimeType });

    const res = await axios.post('https://cdnn.ikyyxd.my.id/api/upload.php', form, {
        headers: form.getHeaders()
    });

    if (!res.data?.url) throw new Error('CDN Response does not have a URL');
    return res.data.url;
};

// 9. OWS CDN
const OWSCDN_API = 'https://cdn.owens.my.id/api.php';
export const uploadOws = async (buffer, { expire = 'never' } = {}) => {
    const { ext } = await getExtMime(buffer);
    const randomName = `${generateRandomString()}.${ext}`;
    const fd = new FormData();
    
    fd.append('action', 'upload');
    fd.append('expire', expire);
    fd.append('files[]', buffer, { filename: randomName });

    const res = await axios.post(OWSCDN_API, fd, { headers: fd.getHeaders() });
    return res.data;
};

export const listFilesOws = async (cookie = '') => {
    const res = await axios.get(`${OWSCDN_API}?action=list`, {
        headers: cookie ? { 'Cookie': cookie } : {}
    });
    return res.data;
};

export const deleteFileOws = async (key, deleteToken) => {
    const data = new URLSearchParams();
    data.append('key', key);
    data.append('token', deleteToken);

    const res = await axios.post(`${OWSCDN_API}?action=delete`, data.toString(), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });
    return res.data;
};

export const getStorageInfoOws = async (cookie = '') => {
    const res = await axios.get(`${OWSCDN_API}?action=storage`, {
        headers: cookie ? { 'Cookie': cookie } : {}
    });
    return res.data;
};

// 10. ZASS UPLOADER
export const uploadZass = async (buffer) => {
    const { ext } = await getExtMime(buffer);
    const formData = new FormData();
    formData.append('file', buffer, { filename: `v-${Date.now()}.${ext}` });

    const response = await fetch('https://cdn.zass.in/upload', {
        method: 'POST',
        body: formData,
        headers: formData.getHeaders()
    });
    return await response.json();
};
