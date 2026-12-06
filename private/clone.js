// mesin kloning sesi whatsapp lokal berbasis modul system terpadu tanpa redis
import {
  default as makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  jidNormalizedUser,
  Browsers,
  proto,
  delay
} from '@whiskeysockets/baileys';
import NodeCache from 'node-cache';
import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import pino from 'pino';
import Spinnies from 'spinnies';

import { registerExtra } from '../system/extra.js';
import serialize from '../system/serialize.js';
import * as session from '../system/session.js';
import store from '../system/store.js';
import socket from '../system/socket.js';
import { processedMessages } from '../system/mapping.js';
import database from '../system/database.js';
import lid from '../system/lid.js';
import privateClientHandler from './client.js';
// mengimpor konfigurasi terpusat dari core/config.js tanpa config.json
import config from '../core/config.js';

class WhatsAppBot {
  constructor(options = {}) {
    this.msgRetryCounterCache = new NodeCache();
    this.spinnies = new Spinnies({
      spinner: {
        interval: 200,
        frames: ['∙∙∙', '●∙∙', '∙●∙', '∙∙●', '∙∙∙']
      }
    });
    this.lastMessageTime = 0;
    this.clone = options || {};
    this.owner = config.owner;
    this.emoticon = config.emoticon || ['❤️', '✨', '🔥'];
    this.client = null;
  }

  checkNumberType(input) {
    if (typeof input === 'string') return input.replace(/\D/g, '');
    if (typeof input === 'number') return String(input);
    return false;
  }

  isSpam(currentTime) {
    if (currentTime - this.lastMessageTime < 5000) return true;
    this.lastMessageTime = currentTime;
    return false;
  }

  // menghubungkan sesi kloning menggunakan local auth state tanpa redis
  async connect() {
    const { state, saveCreds } = await useMultiFileAuthState(this.clone.session);
    const { version } = await fetchLatestWaWebVersion();

    const getMessage = async (key) => {
      if (store.cek(key.id)) {
        return (await store.loadMessage(key.id) || {}).message || undefined;
      }
      return proto.Message.fromObject({});
    };

    this.client = makeWASocket({
      logger: pino({ level: 'silent' }),
      markOnlineOnConnect: false,
      printQRInTerminal: !(this.clone && this.clone.number),
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' }))
      },
      browser: Browsers.ubuntu('Chrome'),
      msgRetryCounterCache: this.msgRetryCounterCache,
      generateHighQualityLinkPreview: true,
      getMessage,
      version
    });

    registerExtra(this.client, store);

    if (this.clone.status && this.clone.number && !this.client.authState.creds.registered) {
      const number = this.checkNumberType(this.clone.number);
      if (!number) {
        console.log(chalk.redBright.bold('Invalid number, tipe data tidak dikenali.'));
        this.client.ws?.close();
        return;
      }

      if (fs.existsSync(path.join(process.cwd(), this.clone.session, 'creds.json'))) {
        console.log(chalk.yellowBright.bold('[ WARNING ]'), chalk.white('Session rusak, masukkan ulang pairing kode.'));
        await this.clearSessionAndClose(this.clone.session);
        return;
      }

      setTimeout(async () => {
        try {
          if (this.client.ws?.readyState === 2 || this.client.ws?.readyState === 3) return;
          let code = await this.client.requestPairingCode(number, config.privateDefaults?.pairingCode || 'SURYADEV');
          code = code.match(/.{1,4}/g)?.join('-') || code;
          const currentTime = Date.now();

          if (!this.isSpam(currentTime)) {
            console.log(chalk.black(chalk.bgGreen(' Your Pairing Code [CLONE] : ')), chalk.black(chalk.white(code)));
          } else {
            console.log(chalk.redBright.bold('Pairing Code Spam! Membersihkan sesi...'));
            await this.clearSessionAndClose(this.clone.session);
          }
        } catch (error) {
          console.log(chalk.redBright('[CLONE] Gagal request pairing code:'), error?.output?.payload?.message || error.message);
        }
      }, 3000);
    }

    this.client.ev.on('creds.update', saveCreds);
    this.handleConnectionUpdate();
    this.handleMessages(store);
  }

  // memantau status koneksi dan mencadangkan creds lokal saat terhubung
  handleConnectionUpdate() {
    this.client.ev.on('connection.update', async (update) => {
      const { lastDisconnect, connection } = update;

      if (connection === 'connecting') {
        console.log(chalk.yellowBright('[CLONE] Connecting . . .'));
      } else if (connection === 'open') {
        const botname = this.client.user?.name || this.client.user?.verifiedName || 'WhatsApp Bot';
        console.log(chalk.cyanBright(`[CLONE] Connected, you login as ${botname}`));

        this.client.user.uptime = Date.now();
        const number = jidNormalizedUser(this.client.user?.jid || this.client.user?.id || '');
        this.client.user.jid = number;

        const index = (global.db?.jadibot || []).findIndex((x) => x.number === number);
        const settings = global.db?.setting?.[number];

        if (index !== -1) global.db.jadibot[index].botname = botname;
        if (settings && settings.botname === '~') settings.botname = botname;

        socket.set(number, this.client);
        session.backup(this.client, this.clone.session);
      } else if (connection === 'close') {
        const number = jidNormalizedUser(this.client?.user?.jid || this.client?.user?.id || '');
        if (number) socket.delete(number);
        await this.handleDisconnect(lastDisconnect);
      }
    });
  }

  async handleDisconnect(lastDisconnect) {
    this.client.ev.removeAllListeners();

    const reason = lastDisconnect?.error?.output?.statusCode;
    if (!reason) return;

    switch (reason) {
      case DisconnectReason.badSession:
      case 405:
        console.log(chalk.redBright(`[CLONE] Bad session / method (${reason})`));
        await session.deleteCreds(this.clone.session);
        await this.restartSession(this.clone.session);
        break;
      case DisconnectReason.connectionClosed:
      case DisconnectReason.connectionLost:
      case DisconnectReason.restartRequired:
      case DisconnectReason.timedOut:
      case DisconnectReason.unavailableService:
      case 503:
        console.log(chalk.redBright('[CLONE] Connection error, reconnecting . . .'));
        this.connect().catch(() => this.connect());
        break;
      case DisconnectReason.connectionReplaced:
        console.log(chalk.redBright('[CLONE] Session running on another server'));
        this.client.ws?.close();
        break;
      case DisconnectReason.loggedOut:
      case DisconnectReason.multideviceMismatch:
        console.log(chalk.redBright('[CLONE] Device logged out / Mismatch'));
        await this.clearSessionAndClose(this.clone.session);
        break;
      default:
        console.log(chalk.redBright(`[CLONE] Connection error. (Reason: ${reason})`));
        await session.clearSession(this.clone.session);
    }
  }

  async clearSessionAndClose(sessionFile) {
    const sessionFilePath = path.join(process.cwd(), sessionFile);
    if (fs.existsSync(sessionFilePath)) {
      fs.rmSync(sessionFilePath, { recursive: true, force: true });
    }
    try {
      this.client?.end(undefined);
      this.client?.ws?.close();
    } catch {
      // abaikan error penutupan soket
    }
  }

  async restartSession(sessionFile) {
    const backupExists = await session.isBackupExist(this.client);
    if (backupExists) {
      await session.restore(this.client, sessionFile);
      await delay(1500);
      this.connect().catch(() => this.connect());
    }
  }

  // menangani pesan masuk, auto-read status, anti-call lid/pn, dan sinkronisasi kontak
  handleMessages(activeStore) {
    this.client.ev.on('messages.upsert', async (update) => {
      try {
        if (!update.messages || update.type !== 'notify') return;
        this.client.sendPresenceUpdate('unavailable').catch(() => {});

        for (const messages of update.messages) {
          database(this.client, messages);

          if (!messages.message) continue;
          if (/^\d.*(@g\.us)$/.test(messages.key.remoteJid) && processedMessages.has(messages.key.id)) continue;
          processedMessages.add(messages.key.id);

          serialize(this.client, messages, activeStore);
          activeStore.assertMessageList(messages);

          await privateClientHandler(this.client, messages, activeStore);

          if (global.db?.setting?.[this.owner]?.maintenance) continue;

          const botJid = jidNormalizedUser(this.client?.user?.jid || this.client?.user?.id || '');
          const settings = global.db?.setting?.[botJid];
          if (!settings) continue;

          if (settings.autoreadsw && messages.key.remoteJid === 'status@broadcast') {
            if (messages.message?.protocolMessage || [this.owner].includes(messages.key?.participant)) continue;
            await this.client.readMessages([messages.key]).catch(() => {});

            if (settings.autoreact && messages.mtype !== 'reactionMessage' && !messages.key.fromMe) {
              const maxTime = 5 * 60 * 1000;
              const timeDiff = Date.now() - (Number(messages.messageTimestamp || 0) * 1000);
              if (timeDiff <= maxTime) {
                const key = messages.key;
                const participant = key.participant || key.remoteJid;
                if (participant && !participant.startsWith('status')) {
                  const randomEmoji = this.emoticon[Math.floor(Math.random() * this.emoticon.length)] || '❤️';
                  await this.client.sendMessage(
                    key.remoteJid,
                    {
                      react: {
                        text: randomEmoji,
                        key: { id: key.id, participant, remoteJid: key.remoteJid }
                      }
                    },
                    { statusJidList: [participant] }
                  ).catch(() => {});
                  await delay(1000);
                }
              }
            }
          }
        }
      } catch (e) {
        console.log(chalk.red('[CLONE] Error in messages.upsert:'), e);
      }
    });

    this.client.ev.on('call', async ([event]) => {
      const { callerPn, from, id, status } = event || {};
      try {
        if (!event || global.db?.setting?.[this.owner]?.maintenance) return;
        const botId = jidNormalizedUser(this.client.user?.id || this.client.user?.jid || '');
        const settings = global.db?.setting?.[botId];
        if (!settings || status !== 'offer' || !settings.anticall) return;

        const allowedCallers = Array.isArray(settings.caller) ? settings.caller : [];
        let checkLid = from;
        let checkPn = callerPn || from;

        if (lid.isLidUser(from)) {
          checkPn = lid.get(from) || checkPn;
        } else {
          checkLid = lid.getLid(from) || checkLid;
        }

        const isCallerAllowed = allowedCallers.includes(checkLid) || allowedCallers.includes(checkPn);
        if (!isCallerAllowed) {
          await this.client.rejectCall(id, from).catch(() => {});
        }
      } catch (error) {
        console.log('[CLONE CALL ERROR]', error.message);
      }
    });

    this.client.ev.on('contacts.update', (contacts) => {
      contacts.forEach((contact) => {
        const id = jidNormalizedUser(contact.id);
        activeStore.addContact(id, { id, name: contact.notify });
      });
    });

    this.client.ev.on('contacts.upsert', (contacts) => {
      contacts.forEach((contact) => {
        const id = jidNormalizedUser(contact.id);
        activeStore.addContact(id, { ...(contact || {}) });
      });
    });
  }
}

export default WhatsAppBot;
