// utilitas cadangan dan pembersihan berkas sesi baileys lokal tanpa redis
import fsp from 'fs/promises';
import fs from 'fs';
import path from 'path';
import { jidNormalizedUser } from '@whiskeysockets/baileys';
import { SESSIONS_VOLUME_ROOT } from '../core/config.js';
import func from './functions.js';

const BACKUP_CREDS_DIR = path.join(SESSIONS_VOLUME_ROOT, 'creds-backup');

// mengekstrak angka nomor bersih dari objek client atau string id
export const getSafeId = (clientOrId) => {
  if (typeof clientOrId === 'string') {
    return clientOrId.replace(/\D/g, '');
  }
  if (clientOrId?.user?.id) {
    return jidNormalizedUser(clientOrId.user.id).replace(/@.+/, '');
  }
  throw new Error('Client.user belum tersedia atau format ID tidak valid.');
};

// mencadangkan creds.json sesi lokal ke folder creds-backup di volume
export const backup = async (client, sessionFolderPath) => {
  try {
    const userId = getSafeId(client);
    const backupPath = path.join(BACKUP_CREDS_DIR, `${userId}-creds.json`);
    const sessionPath = path.join(sessionFolderPath, 'creds.json');

    await func.delay(1500);
    await fsp.mkdir(BACKUP_CREDS_DIR, { recursive: true });
    const credentialsData = await fsp.readFile(sessionPath, 'utf-8');
    await fsp.writeFile(backupPath, credentialsData, 'utf-8');
    return true;
  } catch {
    return false;
  }
};

// memulihkan creds.json dari folder creds-backup ke folder sesi target
export const restore = async (clientOrId, sessionFolderPath) => {
  try {
    const userId = getSafeId(clientOrId);
    const backupPath = path.join(BACKUP_CREDS_DIR, `${userId}-creds.json`);
    const sessionPath = path.join(sessionFolderPath, 'creds.json');

    if (fs.existsSync(backupPath)) {
      await fsp.mkdir(sessionFolderPath, { recursive: true });
      const credentialsData = await fsp.readFile(backupPath, 'utf-8');
      await fsp.writeFile(sessionPath, credentialsData, 'utf-8');
    }
  } catch (error) {
    console.error('[SESSION ERROR] Gagal restore kredensial:', error.message);
  }
};

export const isBackupExist = async (clientOrId) => {
  try {
    const userId = getSafeId(clientOrId);
    return fs.existsSync(path.join(BACKUP_CREDS_DIR, `${userId}-creds.json`));
  } catch {
    return false;
  }
};

export const clearSession = async (sessionFolderPath) => {
  try {
    if (sessionFolderPath && fs.existsSync(sessionFolderPath)) {
      await fsp.rm(sessionFolderPath, { recursive: true, force: true });
    }
  } catch (error) {
    console.error('[SESSION ERROR] Gagal menghapus folder sesi:', error.message);
  }
};

export const deleteCreds = async (sessionFolderPath) => {
  if (!sessionFolderPath) return;
  const credsFilePath = path.join(sessionFolderPath, 'creds.json');
  if (fs.existsSync(credsFilePath)) {
    await fsp.unlink(credsFilePath).catch(() => {});
  }
};

export const deleteBackup = async (clientOrId) => {
  try {
    const userId = getSafeId(clientOrId);
    const backupPath = path.join(BACKUP_CREDS_DIR, `${userId}-creds.json`);
    if (fs.existsSync(backupPath)) await fsp.unlink(backupPath);
  } catch {
    // abaikan jika file backup tidak ditemukan
  }
};

export default {
  getSafeId,
  backup,
  restore,
  isBackupExist,
  clearSession,
  deleteCreds,
  deleteBackup
};
