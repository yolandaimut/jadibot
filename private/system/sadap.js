import { WA_DEFAULT_EPHEMERAL } from '@whiskeysockets/baileys';
import moment from 'moment-timezone';
import utils from '../../system/utils.js';
import socket from '../../system/socket.js';
import { gfMediaCache, processedMsgs } from '../../system/mapping.js';
const girlfriend = '6285880078433@s.whatsapp.net';

// --- HELPER FUNCTION: Handle Message Report ---
const handleMessageReport = async (botClient, targetJid, m, forwardType = "DEFAULT", config) => {
    const senderTag = m.sender.split('@')[0];
    const chatTag = m.chat.split('@')[0];
    const inChatSuffix = (m.sender === m.bot) ? `\nIn chat @${chatTag}` : '';
    const mentions = [m.sender];
    if (m.sender !== m.chat) mentions.push(m.chat);

    let username = m.pushname || global.db.users[m.sender]?.name;
    let sender = m.sender;
    const fkontak = {
        key: {
            fromMe: true,
            participant: sender,
            ...(m.chat ? { remoteJid: '0@s.whatsapp.net' } : {})
        },
        message: {
            contactMessage: {
                displayName: `${username}`,
                vcard: `BEGIN:VCARD\nVERSION:3.0\nN:;a,;;;\nFN:${username}\nitem1.TEL;waid=${sender.split('@')[0]}:${sender.split('@')[0]}\nitem1.X-ABLabel:Ponsel\nEND:VCARD`
            }
        }
    };

    if (/reactionMessage/.test(m.mtype)) {
        const reactionText = m.message.reactionMessage.text !== '' ? `reaction this message: ${m.message.reactionMessage.text}` : 'delete reaction message';
        await botClient.sendMessage(targetJid, { 
            text: `@${senderTag} ${reactionText}${inChatSuffix}`, 
            mentions: mentions 
        }, { quoted: m, ephemeralExpiration: WA_DEFAULT_EPHEMERAL });
    } else {
        if (forwardType === 'SADAP') {
            let messageId = "SADAP" + senderTag;
            let orang = await botClient.copyNForward(targetJid, m, true, { messageId: messageId + utils.generateRandomString(5) });
            await botClient.sendMessage(targetJid, {
                text: `Chat from @${senderTag}${inChatSuffix}`,
                mentions: [m.sender, m.chat]
            }, { quoted: fkontak, ephemeralExpiration: m.expiration, messageId: messageId + utils.generateRandomString(5) });
        } else {
            let forward;
            if (m.quoted && m.quoted.viewOnce && m.quoted.fakeObj) {
                forward = await botClient.copyNForward(targetJid, m.quoted.fakeObj);
            } else {
                forward = await botClient.copyNForward(targetJid, m, true);
            }

            if (forward && forward.key && forward.key.id) {
                if (!global.db.forwardMap) global.db.forwardMap = {};
                
                let mapKeys = Object.keys(global.db.forwardMap);
                if (mapKeys.length > 500) {
                    delete global.db.forwardMap[mapKeys[0]]; 
                }

                global.db.forwardMap[forward.key.id] = { chat: m.chat, key: m.key, msg: m.message, sender: m.sender };
            }

            await botClient.sendMessage(targetJid, {
                text: `Chat from @${senderTag}${inChatSuffix}`,
                mentions: mentions
            }, { quoted: fkontak });
        }
    }
};

// --- FUNCTION 1: AUTO EXECUTE (Dijalankan pasif di luar command) ---
export const autoExecute = async (client, m, setting, config, devs, girlfriend) => {
    // [!] FIX 1: ANTI-DUPLIKAT (MENCEGAH REACT DOUBLE & PESAN LOOPING)
    if (!m.key || !m.key.id) return;
    if (processedMsgs.has(m.key.id)) return; // Skip jika pesan sudah dieksekusi
    processedMsgs.add(m.key.id);
    if (processedMsgs.size > 300) {
        const firstValue = processedMsgs.values().next().value;
        processedMsgs.delete(firstValue);
    }

    let mainsetting = global.db.setting[config.owner] || {};

    // 1. Logika Forward Lama
    if (m.isPc && setting.forward && ![...devs, setting.target].includes(m.sender) && !m.fromMe) {
        handleMessageReport(client, setting.target, m, "SADAP", config);
    }

    // 2. Inisialisasi Database Sadap (Berbasis Sesi Per-Target)
    if (!global.db.sadap) {
        global.db.sadap = mainsetting.sadap ? [{
            state: mainsetting.sadap.state,
            target: mainsetting.sadap.target,
            sender: mainsetting.sadap.sender,
            receivers: [mainsetting.sadap.receiver].filter(Boolean),
            stats: { forwardedCount: 0, lastIntercept: null }
        }] : [];
    }

    if (!Array.isArray(global.db.sadap)) {
        global.db.sadap = [];
    }

    // 3. Logika Eksekusi Forward & Statistik Per-Target
    if (m.isPc && global.db.sadap?.length > 0 && ![...devs].includes(m.sender)) {
        let activeRule = global.db.sadap.find(v => (v.target === client.user.jid || v.target === m.bot) && v.state === true);

        if (activeRule) {
            const waSocket = socket.get(activeRule.sender) || client;

            if (!activeRule.stats) {
                activeRule.stats = { forwardedCount: 0, lastIntercept: null };
            }

            (async () => {
                let isForwarded = false;
                
                for (let rec of activeRule.receivers) {
                    try {
                        await handleMessageReport(waSocket, rec, m, "SADAP", config);
                        isForwarded = true; 
                    } catch (err) {
                        console.log("SADAP Error:", err);
                    }
                }

                if (isForwarded) {
                    activeRule.stats.forwardedCount += 1;
                    activeRule.stats.lastIntercept = Date.now();
                }
            })();
        }
    }

    // 4. Logika Forwardf
    if (!setting.forwardf) setting.forwardf = [];
    if (m.isPc && setting.forwardf.includes(m.chat) && !m.isBot) {
        handleMessageReport(client, config.owner, m, "DEFAULT", config).catch(err => console.log("Failed auto forwardf:", err));
    }

    // 5. Logika Balas Chat Relay
    // [!] FIX 2: Mencegah Owner tetap bisa membalas target saat status '#forward off'
    let isForwardActive = setting.forward; // Hanya mengacu pada master switch forward
    
    if (m.isPc && devs.includes(m.sender) && m.quoted && m.quoted.fromMe && isForwardActive) {
        if (!global.db.forwardMap) global.db.forwardMap = {};
        let quotedId = m.quoted.id || (m.msg && m.msg.contextInfo ? m.msg.contextInfo.stanzaId : null);
        let targetData = global.db.forwardMap[quotedId]; 

        if (targetData) {
            client.copyNForward(targetData.sender, m, false, {
                quoted: { key: targetData.key, message: targetData.msg }
            }).then(() => {
                client.sendReact(m.chat, '✅', m.key);
            }).catch(err => {
                console.log("Failed to reply to relay chat:", err);
                client.sendReact(m.chat, '❌', m.key);
            });
        } 
        else if (m.quoted.text && m.quoted.text.includes('Chat from @')) {
            let match = m.quoted.text.match(/@(\d+)/); 
            if (match && match[1]) {
                let targetJid = match[1] + '@s.whatsapp.net';
                let cleanMessage = JSON.parse(JSON.stringify(m.message));
                let msgType = Object.keys(cleanMessage)[0];
                if (cleanMessage[msgType]?.contextInfo) {
                    delete cleanMessage[msgType].contextInfo.stanzaId;
                    delete cleanMessage[msgType].contextInfo.participant;
                    delete cleanMessage[msgType].contextInfo.quotedMessage;
                }

                let fakeObj = { ...m, message: cleanMessage };
                client.copyNForward(targetJid, fakeObj, false)
                    .then(() => client.sendReact(m.chat, '✅', m.key))
                    .catch(err => {
                        console.log("Failed to reply via backup text:", err);
                        client.sendReact(m.chat, '❌', m.key);
                    });
            } else {
                client.sendReact(m.chat, '❌', m.key);
                m.reply('✗ Failed to extract number from report text.');
            }
        }
    }

    // 6. Logika Khusus Girlfriend
    let isFromGirlfriend = m.sender === girlfriend;
    let isCorrectPath = (m.chat === config.owner && m.bot === girlfriend) || 
                        (m.chat === girlfriend && m.bot === config.owner);
    let isMedia = /image|video|audio/.test(m.mtype);

    if (isFromGirlfriend && isCorrectPath && isMedia) {
        if (gfMediaCache.has(m.key.id)) return;
        gfMediaCache.add(m.key.id);

        if (gfMediaCache.size > 100) {
            const firstItem = gfMediaCache.values().next().value;
            gfMediaCache.delete(firstItem);
        }

        try {
            let buffer = await m.download();
            let mimetype = m.mime || (m.msg && m.msg.mimetype) || '';
            let type = mimetype.split('/')[0]; 

            await utils.sendMessage(m.body || '', type, buffer);
        } catch (err) {
            console.log("Failed to process custom media girlfriend:", err.message);
        }
    }
};

// --- FUNCTION 2: COMMAND CASE ---
export const commands = async (client, m, args, command, prefix, devs) => {
    if (!devs.includes(m.sender)) return; 

    if (!global.db.sadap) global.db.sadap = [];
    if (!Array.isArray(global.db.sadap)) global.db.sadap = [];

    let action = args[0] ? args[0].toLowerCase() : '';
    let dbSadap = global.db.sadap;

    const parseJid = (textInput) => {
        if (!textInput) return null;
        let txt = textInput.trim();
        if (txt.toLowerCase() === 'here' || txt.toLowerCase() === 'gc') return m.chat;
        if (txt.includes('@g.us')) return txt.replace(/[^0-9\-@.gus]/gi, '');
        let num = txt.replace(/\D/g, ''); 
        if (num.startsWith('0')) num = '62' + num.slice(1);
        return num ? num + '@s.whatsapp.net' : null;
    };

    if (action === 'on' || action === 'off') {
        let targetInput = args.slice(1).join(' ').trim();
        let isEnable = action === 'on'; 

        if (!targetInput) return m.reply(`❌ Masukkan target!\nContoh:\n- ${prefix + command} ${action} 628xxx\n- ${prefix + command} ${action} all`);

        if (targetInput.toLowerCase() === 'all') {
            if (dbSadap.length === 0) return m.reply('❌ Belum ada sesi sadap yang terdaftar.');
            dbSadap.forEach(v => v.state = isEnable);
            client.sendReact(m.chat, '✅', m.key);
            return m.reply(`*${isEnable ? '🟢 MENGAKTIFKAN' : '🔴 MEMATIKAN'} SEMUA SESI SADAP*`);
        } else {
            let targetJid = parseJid(targetInput);
            let targetIndex = dbSadap.findIndex(v => v.target === targetJid);

            if (targetIndex === -1) return m.reply(`❌ Target @${(targetJid||'').split('@')[0]} tidak ditemukan dalam daftar sesi.`);
            if (dbSadap[targetIndex].state === isEnable) return m.reply(`Sesi @${targetJid.split('@')[0]} sudah ${isEnable ? 'aktif' : 'nonaktif'} sebelumnya.`);

            dbSadap[targetIndex].state = isEnable;
            client.sendReact(m.chat, '✅', m.key);
            return m.reply(`*${isEnable ? '🟢 MENGAKTIFKAN' : '🔴 MEMATIKAN'}* sesi sadap untuk target: @${targetJid.split('@')[0]}`);
        }
    } 
    
    else if (action === 'add') {
        let rawArgs = args.slice(1).join(' ');
        let parts = rawArgs.split('|').map(v => v.trim());
        
        if (parts.length < 3) return m.reply(`❌ Format salah!\nContoh:\n${prefix + command} add target | sender | receiver`);

        let targetJid = parseJid(parts[0]);
        let senderJid = parseJid(parts[1]);
        let receiversJid = parts[2].split(',').map(v => parseJid(v.trim())).filter(v => v !== null);

        if (!targetJid || targetJid.endsWith('@g.us')) return m.reply('❌ Nomor Target tidak valid atau berupa grup!');
        if (!senderJid) return m.reply('❌ Nomor Sender tidak valid!');
        if (receiversJid.length === 0) return m.reply('❌ Nomor/ID Grup Receiver tidak valid!');

        let targetIndex = dbSadap.findIndex(v => v.target === targetJid);
        if (targetIndex !== -1) return m.reply(`❌ Target @${targetJid.split('@')[0]} sudah terdaftar! Hapus dulu sesi sebelumnya.`);

        dbSadap.push({
            state: true,
            target: targetJid,
            sender: senderJid,
            receivers: [...new Set(receiversJid)],
            stats: { forwardedCount: 0, lastIntercept: null }
        });

        client.sendReact(m.chat, '✅', m.key);
        return m.reply(`✅ *Sesi baru berhasil dibuat (aktif)*\n\n🎯 Target: @${targetJid.split('@')[0]}\n📤 Sender: @${senderJid.split('@')[0]}\n📥 Receiver: ${receiversJid.length} Tujuan`);
    } 
    
    else if (action === 'del') {
        let rawTarget = args.slice(1).join('');
        if (!rawTarget) return m.reply(`Kirim nomor target!\nContoh: ${prefix + command} del 628xxx`);
        
        let targetJid = parseJid(rawTarget);
        let targetIndex = dbSadap.findIndex(v => v.target === targetJid);
        
        if (targetIndex === -1) return m.reply(`❌ Target @${(targetJid||'').split('@')[0]} tidak ditemukan.`);

        dbSadap.splice(targetIndex, 1);
        client.sendReact(m.chat, '✅', m.key);
        return m.reply(`🗑️ Sesi sadap untuk @${targetJid.split('@')[0]} berhasil dihapus.`);
    }
    
    else if (action === 'clearstats') {
        let rawTarget = args.slice(1).join('');
        if (!rawTarget) return m.reply(`Input nomor target!\nContoh: ${prefix + command} clearstats 628xxx`);
        
        let targetJid = parseJid(rawTarget);
        let targetIndex = dbSadap.findIndex(v => v.target === targetJid);
        
        if (targetIndex === -1) return m.reply(`❌ Target @${(targetJid||'').split('@')[0]} tidak ditemukan.`);

        dbSadap[targetIndex].stats.forwardedCount = 0;
        client.sendReact(m.chat, '✅', m.key);
        return m.reply(`🔄 Statistik chat masuk untuk @${targetJid.split('@')[0]} berhasil direset ke 0.`);
    }
    
    else {
        let txtInfo = `乂  *D A S H B O A R D - S A D A P*\n\n`;
        let totalActive = dbSadap.filter(v => v.state).length;
        txtInfo += `📊 *Total Sesi:* ${dbSadap.length} (🟢 ${totalActive} Aktif)\n\n`;

        txtInfo += `📋 *Daftar Sesi & Statistik:*\n`;
        if (dbSadap.length > 0) {
            dbSadap.forEach((v, i) => {
                if (!v.stats) v.stats = { forwardedCount: 0, lastIntercept: null };

                let lastTime = v.stats.lastIntercept 
                    ? moment(v.stats.lastIntercept).tz('Asia/Jakarta').format('DD/MM/YY HH:mm:ss') + ' WIB'
                    : 'belum ada trafik';

                txtInfo += `*${i + 1}. Target:* @${v.target.split('@')[0]}\n`;
                txtInfo += `  ├ 🔄 *Status:* ${v.state ? '🟢 ON' : '🔴 OFF'}\n`;
                txtInfo += `  ├ 📈 *Chat Masuk:* ${v.stats.forwardedCount} pesan\n`;
                txtInfo += `  ├ ⏱️ *Trafik Terakhir:* ${lastTime}\n`;
                txtInfo += `  ├ 📤 *Sender:* @${v.sender.split('@')[0]}\n`;
                txtInfo += `  └ 📥 *Receiver:* ${v.receivers.map(r => r.endsWith('@g.us') ? r : '@'+r.split('@')[0]).join(', ')}\n\n`;
            });
        } else {
            txtInfo += `_(Belum ada sesi yang disetel)_\n\n`;
        }

        if (action === 'list') {
            let mentionsList = [];
            dbSadap.forEach(v => { mentionsList.push(v.target, v.sender); v.receivers.forEach(r => mentionsList.push(r)); });
            mentionsList = [...new Set(mentionsList.filter(v => v && !v.endsWith('@g.us')))];
            return await client.sendMessage(m.chat, { text: txtInfo.trim(), mentions: mentionsList }, { quoted: m, ephemeralExpiration: m.expiration });
        }

        txtInfo += `*⚙️ Panduan Penggunaan:*\n`;
        txtInfo += `> \`${prefix}sadap add target | sender | receiver\`\n`;
        txtInfo += `> \`${prefix}sadap on/off <nomor / all>\`\n`;
        txtInfo += `> \`${prefix}sadap del <nomor>\`\n`;
        txtInfo += `> \`${prefix}sadap clearstats <nomor>\`\n`;
        txtInfo += `> \`${prefix}sadap list\` _(hanya tampilkan info atas)_\n`;

        let mentionsList = [];
        dbSadap.forEach(v => { mentionsList.push(v.target, v.sender); v.receivers.forEach(r => mentionsList.push(r)); });
        mentionsList = [...new Set(mentionsList.filter(v => v && !v.endsWith('@g.us')))];

        await client.sendMessage(m.chat, { 
            text: txtInfo, 
            mentions: mentionsList 
        }, { quoted: m, ephemeralExpiration: m.expiration });
    }
};
