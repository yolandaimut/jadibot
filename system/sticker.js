// konversi gambar dan video ke stiker webp serta penyisipan metadata exif terpadu
import fs from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import crypto from 'crypto';
import ffmpeg from 'fluent-ffmpeg';
import webp from 'node-webpmux';

const uuid = () => crypto.randomBytes(10).toString('hex');
const generateTempFile = (extension) => path.join(tmpdir(), `xustk_${uuid()}.${extension}`);

// menghapus berkas sementara secara aman tanpa melempar error
function safeUnlink(filePath) {
  if (filePath && fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
    } catch {
      // abaikan error penghapusan file sementara
    }
  }
}

// menormalkan mode bentuk stiker dari string shape atau boolean isFull
function resolveStickerShape(shapeOrMeta, fallbackShape = 'full') {
  if (typeof shapeOrMeta === 'string' && shapeOrMeta.trim()) {
    return shapeOrMeta.trim().toLowerCase();
  }
  if (typeof shapeOrMeta === 'boolean') {
    return shapeOrMeta ? 'full' : 'square';
  }
  if (shapeOrMeta && typeof shapeOrMeta === 'object') {
    if (typeof shapeOrMeta.shape === 'string') return shapeOrMeta.shape.toLowerCase();
    if (typeof shapeOrMeta.isFull === 'boolean') return shapeOrMeta.isFull ? 'full' : 'square';
  }
  return fallbackShape;
}

// mengonversi buffer gambar atau video menjadi buffer stiker webp 512x512
async function convertToWebp(mediaBuffer, isVideo = false, shape = 'full') {
  const tmpFileOut = generateTempFile('webp');
  const tmpFileIn = generateTempFile(isVideo ? 'mp4' : 'jpg');

  try {
    fs.writeFileSync(tmpFileIn, mediaBuffer);

    let vfFilter = '';
    const outputOptions = ['-vcodec', 'libwebp'];

    if (shape === 'full') {
      if (isVideo) {
        vfFilter = `scale='min(512,iw)':min'(512,ih)':force_original_aspect_ratio=decrease,fps=15,pad=512:512:-1:-1:color=white@0.0,split [a][b]; [a] palettegen=reserve_transparent=on:transparency_color=ffffff [p]; [b][p] paletteuse`;
        outputOptions.push('-loop', '0', '-ss', '00:00:00', '-t', '00:00:09', '-preset', 'default', '-an', '-vsync', '0', '-q:v', '20', '-compression_level', '6');
      } else {
        vfFilter = `scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=white@0.0,split [a][b]; [a] palettegen=reserve_transparent=on:transparency_color=ffffff [p]; [b][p] paletteuse`;
        outputOptions.push('-q:v', '20', '-compression_level', '6');
      }
    } else {
      vfFilter = 'scale=512:512:force_original_aspect_ratio=increase,fps=15,crop=512:512';

      if (shape === 'circle') {
        vfFilter += `,format=rgba,geq=r='r(X\\,Y)':g='g(X\\,Y)':b='b(X\\,Y)':a='if(gt((X-W/2)*(X-W/2)+(Y-H/2)*(Y-H/2)\\,(W/2)*(W/2))\\,0\\,255)'`;
      }

      if (isVideo) {
        outputOptions.push('-loop', '0', '-ss', '00:00:00', '-t', '00:00:09', '-preset', 'default', '-an', '-vsync', '0', '-q:v', '20', '-compression_level', '6');
      } else {
        outputOptions.push('-q:v', '20', '-compression_level', '6');
      }
    }

    outputOptions.push('-vf', vfFilter);

    await new Promise((resolve, reject) => {
      ffmpeg(tmpFileIn)
        .on('error', reject)
        .on('end', () => resolve(true))
        .addOutputOptions(outputOptions)
        .toFormat('webp')
        .save(tmpFileOut);
    });

    return fs.readFileSync(tmpFileOut);
  } finally {
    safeUnlink(tmpFileIn);
    safeUnlink(tmpFileOut);
  }
}

// menyisipkan metadata exif packname dan author ke dalam buffer stiker webp
async function attachExifToWebpBuffer(webpBuffer, metadata = {}) {
  if (!metadata?.packname && !metadata?.author) {
    return webpBuffer;
  }

  const tmpFileIn = generateTempFile('webp');
  const tmpFileOut = generateTempFile('webp');

  try {
    fs.writeFileSync(tmpFileIn, webpBuffer);

    const img = new webp.Image();
    const json = {
      'sticker-pack-id': `XuCore-${uuid()}`,
      'sticker-pack-name': metadata.packname || '',
      'sticker-pack-publisher': metadata.author || '',
      emojis: Array.isArray(metadata.categories) ? metadata.categories : [''],
      'web-rest-api': 'https://instagram.com/surya_skylark05',
      'is-avatar-sticker': metadata.avatar ? 1 : 0,
      'is-ai-sticker': metadata.ai ? 1 : 0,
      premium: metadata.prem ? 1 : 0
    };

    const jsonBuff = Buffer.from(JSON.stringify(json), 'utf-8');
    const exifAttr = Buffer.from([
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
      0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x16, 0x00, 0x00, 0x00
    ]);
    const exif = Buffer.concat([exifAttr, jsonBuff]);
    exif.writeUIntLE(jsonBuff.length, 14, 4);

    await img.load(tmpFileIn);
    img.exif = exif;
    await img.save(tmpFileOut);

    return fs.readFileSync(tmpFileOut);
  } finally {
    safeUnlink(tmpFileIn);
    safeUnlink(tmpFileOut);
  }
}

// konversi gambar mentah menjadi stiker webp dengan opsi crop kotak atau padding penuh
export async function imageToWebp(media, isFull = false) {
  const rawBuffer = Buffer.isBuffer(media) ? media : media?.data;
  return convertToWebp(rawBuffer, false, resolveStickerShape(isFull, 'square'));
}

// konversi video mentah menjadi stiker animasi webp
export async function videoToWebp(media, isFull = false) {
  const rawBuffer = Buffer.isBuffer(media) ? media : media?.data;
  return convertToWebp(rawBuffer, true, resolveStickerShape(isFull, 'square'));
}

// titik masuk utama pembuat stiker webp lengkap dengan exif untuk xu bot dan private bot
export async function writeExif(media, metadata = {}, shape = undefined) {
  const resolvedShape = resolveStickerShape(shape !== undefined ? shape : metadata, 'full');
  let webpBuffer;

  if (media && media.mimetype && Buffer.isBuffer(media.data)) {
    if (/webp/i.test(media.mimetype)) {
      webpBuffer = media.data;
    } else {
      webpBuffer = await convertToWebp(media.data, /video/i.test(media.mimetype), resolvedShape);
    }
  } else if (Buffer.isBuffer(media)) {
    webpBuffer = await convertToWebp(media, false, resolvedShape);
  } else {
    webpBuffer = media;
  }

  return attachExifToWebpBuffer(webpBuffer, metadata);
}

// helper stiker gambar kompatibel dengan panggilan buffer maupun objek media
export async function writeExifImg(media, metadata = {}, shape = undefined) {
  const resolvedShape = resolveStickerShape(shape !== undefined ? shape : metadata, 'square');
  const rawBuffer = Buffer.isBuffer(media) ? media : media?.data;
  const webpBuffer = await convertToWebp(rawBuffer, false, resolvedShape);
  return attachExifToWebpBuffer(webpBuffer, metadata);
}

// helper stiker video kompatibel dengan panggilan buffer maupun objek media
export async function writeExifVid(media, metadata = {}, shape = undefined) {
  const resolvedShape = resolveStickerShape(shape !== undefined ? shape : metadata, 'square');
  const rawBuffer = Buffer.isBuffer(media) ? media : media?.data;
  const webpBuffer = await convertToWebp(rawBuffer, true, resolvedShape);
  return attachExifToWebpBuffer(webpBuffer, metadata);
}

// helper tulis exif langsung pada buffer stiker webp
export async function writeExifWebp(media, metadata = {}) {
  const rawBuffer = Buffer.isBuffer(media) ? media : media?.data;
  return attachExifToWebpBuffer(rawBuffer, metadata);
}

export default {
  imageToWebp,
  videoToWebp,
  writeExif,
  writeExifImg,
  writeExifVid,
  writeExifWebp
};