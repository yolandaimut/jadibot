// lib/canvas.js
import { createCanvas, loadImage } from 'canvas';
import func from '../system/functions.js';

const BOT_NAME = func.formatBotName() || 'LULLI';

const footerText = `POWERED BY ${BOT_NAME.toUpperCase()} AI`;
const DEFAULT_FONT = "Arial, 'Noto Sans', 'Noto Sans KR', 'Noto Sans JP', 'Noto Sans SC', 'Segoe UI', 'Malgun Gothic', 'Microsoft YaHei', sans-serif";

function drawRoundRect(ctx, x, y, width, height, radius, fillStyle = null, strokeStyle = null) {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + width - radius, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
    ctx.lineTo(x + width, y + height - radius);
    ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    ctx.lineTo(x + radius, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
    
    if (fillStyle) {
        ctx.fillStyle = fillStyle;
        ctx.fill();
    } else {
        ctx.fill();
    }
    
    if (strokeStyle) {
        ctx.strokeStyle = strokeStyle;
        ctx.stroke();
    } else if (ctx.strokeStyle !== '#000000' && ctx.strokeStyle !== 'rgba(0, 0, 0, 0)') {
        ctx.stroke();
    }
}

function drawImageFit(ctx, img, x, y, width, height) {
    const imgW = img.width || img.naturalWidth || 0;
    const imgH = img.height || img.naturalHeight || 0;
    if (!imgW || !imgH) return;

    const ratio = width / height;
    let dx, dy, dw, dh;

    if (imgW / imgH > ratio) {
        dh = imgH;
        dw = imgH * ratio;
        dx = (imgW - dw) / 2;
        dy = 0;
    } else {
        dw = imgW;
        dh = imgW / ratio;
        dx = 0;
        dy = (imgH - dh) / 2;
    }
    
    ctx.drawImage(img, dx, dy, dw, dh, x, y, width, height);
}

function wrapText(ctx, text, maxWidth, fontSize, fontDesc = DEFAULT_FONT, fontWeight = "bold", maxLines = 2) {
    ctx.font = `${fontWeight} ${fontSize}px ${fontDesc}`;
    const words = String(text ?? "").split(/\s+/).filter(Boolean);
    const lines = [];
    let currentLine = "";

    for (const word of words) {
        const testLine = currentLine ? `${currentLine} ${word}` : word;
        if (ctx.measureText(testLine).width <= maxWidth) {
            currentLine = testLine;
        } else {
            if (currentLine) lines.push(currentLine);
            currentLine = word;
            if (lines.length >= maxLines) break;
        }
    }

    if (currentLine && lines.length < maxLines) {
        lines.push(currentLine);
    }

    if (lines.length === maxLines) {
        const joinedLines = lines.join(" ");
        if (words.join(" ").length > joinedLines.length) {
            let lastLine = lines[maxLines - 1];
            ctx.font = `${fontWeight} ${fontSize}px ${fontDesc}`;
            while (ctx.measureText(lastLine + "...").width > maxWidth && lastLine.length > 0) {
                lastLine = lastLine.slice(0, -1);
            }
            lines[maxLines - 1] = lastLine + "...";
        }
    }
    return lines;
}

function formatTime(seconds) {
    if (!isFinite(seconds) || seconds < 0) seconds = 0;
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60).toString().padStart(2, "0");
    return `${mins}:${secs}`;
}

// MAIN CLASS
class Canvas {
    constructor() {}

    // 1. LEVEL UP BANNER
    async renderLevelUpBanner(username, userLevel, userRank, userExp, nextRequiredXp, ppUrl) {
        const width = 850;
        const height = 280;
        const canvas = createCanvas(width, height);
        const ctx = canvas.getContext('2d');
        const accentColor = '#6ee7b7'; 

        const grad = ctx.createLinearGradient(0, 0, width, height);
        grad.addColorStop(0, '#0f172a'); 
        grad.addColorStop(1, '#1e293b'); 
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, width, height);

        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(0, 40); ctx.lineTo(80, 40); ctx.lineTo(120, 80); ctx.lineTo(300, 80);
        ctx.moveTo(850, 240); ctx.lineTo(750, 240); ctx.lineTo(700, 180); ctx.lineTo(500, 180);
        ctx.stroke();

        ctx.fillStyle = accentColor;
        ctx.globalAlpha = 0.4;
        ctx.beginPath(); ctx.arc(300, 80, 3, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(500, 180, 3, 0, Math.PI * 2); ctx.fill();
        
        ctx.strokeStyle = accentColor;
        ctx.globalAlpha = 0.5;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(15, 40); ctx.lineTo(15, 15); ctx.lineTo(40, 15); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(835, 240); ctx.lineTo(835, 265); ctx.lineTo(810, 265); ctx.stroke();
        ctx.restore();

        const ppSize = 160;
        const ppX = 50;
        const ppY = (height - ppSize) / 2;
        const centerX = ppX + ppSize / 2;
        const centerY = ppY + ppSize / 2;

        ctx.save();
        ctx.beginPath();
        ctx.arc(centerX, centerY, ppSize / 2 + 12, 0, Math.PI * 2);
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 3;
        ctx.shadowColor = accentColor;
        ctx.shadowBlur = 15;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(centerX, centerY, ppSize / 2 + 4, 0, Math.PI * 2);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.shadowBlur = 0;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(centerX, centerY, ppSize / 2 + 20, Math.PI * 0.8, Math.PI * 1.2);
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.stroke();
        
        ctx.beginPath();
        ctx.arc(centerX, centerY, ppSize / 2 + 20, Math.PI * 1.8, Math.PI * 0.2);
        ctx.strokeStyle = accentColor; ctx.lineWidth = 2; ctx.stroke();
        ctx.restore();

        ctx.save();
        ctx.beginPath();
        ctx.arc(centerX, centerY, ppSize / 2, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        try {
            const avatar = await loadImage(ppUrl);
            drawImageFit(ctx, avatar, ppX, ppY, ppSize, ppSize);
        } catch (e) {
            ctx.fillStyle = '#334155';
            ctx.fillRect(ppX, ppY, ppSize, ppSize);
        }
        ctx.restore();

        const textX = 260; 
        ctx.save();
        ctx.fillStyle = 'rgba(110, 231, 183, 0.2)';
        drawRoundRect(ctx, textX, 55, 110, 25, 12, null);
        ctx.fill();
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 1;
        ctx.stroke();
        
        ctx.fillStyle = accentColor;
        ctx.font = 'bold 12px Arial';
        ctx.textAlign = 'center';
        ctx.fillText('NEW LEVEL', textX + 55, 72);
        ctx.restore();

        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 38px Arial, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(username.length > 15 ? username.substring(0, 15) + '...' : username, textX, 125);

        ctx.textAlign = 'right';
        ctx.fillStyle = '#94a3b8'; 
        ctx.font = 'bold 22px Arial, sans-serif';
        ctx.fillText(`RANK #${userRank}`, 800, 85);

        ctx.fillStyle = accentColor; 
        ctx.font = 'bold 55px Arial, sans-serif'; 
        ctx.fillText(`LVL ${userLevel}`, 800, 135);

        ctx.fillStyle = '#cbd5e1';
        ctx.font = 'bold 18px Arial, sans-serif';
        ctx.fillText(`XP: ${userExp} / ${nextRequiredXp}`, 800, 185);

        const barX = textX;
        const barY = 200;
        const barWidth = 540;
        const barHeight = 25;
        const barRadius = 12;

        ctx.save();
        drawRoundRect(ctx, barX, barY, barWidth, barHeight, barRadius, '#1e293b', 'rgba(255, 255, 255, 0.2)');

        const fillRatio = Math.min(Math.max(userExp / nextRequiredXp, 0), 1);
        const fillWidth = fillRatio * barWidth;

        if (fillWidth > 0) {
            ctx.shadowColor = accentColor;
            ctx.shadowBlur = 10;
            
            ctx.beginPath();
            ctx.moveTo(barX + barRadius, barY);
            ctx.lineTo(barX + barWidth - barRadius, barY);
            ctx.quadraticCurveTo(barX + barWidth, barY, barX + barWidth, barY + barRadius);
            ctx.lineTo(barX + barWidth, barY + barHeight - barRadius);
            ctx.quadraticCurveTo(barX + barWidth, barY + barHeight, barX + barWidth - barRadius, barY + barHeight);
            ctx.lineTo(barX + barRadius, barY + barHeight);
            ctx.quadraticCurveTo(barX, barY + barHeight, barX, barY + barHeight - barRadius);
            ctx.lineTo(barX, barY + barRadius);
            ctx.quadraticCurveTo(barX, barY, barX + barRadius, barY);
            ctx.closePath();
            ctx.clip(); 

            ctx.fillStyle = accentColor;
            ctx.fillRect(barX, barY, fillWidth, barHeight);
            
            ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
            ctx.fillRect(barX, barY, fillWidth, barHeight / 2);
        }
        ctx.restore();

        return canvas.toBuffer('image/png');
    }

    // 2. PROFILE CARD
    async createProfileCard(data) {
        const width = 800;
        const height = 400;
        const canvas = createCanvas(width, height);
        const ctx = canvas.getContext('2d');

        const gradient = ctx.createLinearGradient(0, 0, width, height);
        gradient.addColorStop(0, '#0f172a');
        gradient.addColorStop(1, '#1e293b');
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, width, height);

        ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
        drawRoundRect(ctx, 40, 40, 720, 320, 25);

        const ppSize = 180;
        const ppX = 80;
        const ppY = 110;
        
        ctx.save();
        ctx.beginPath();
        ctx.arc(ppX + ppSize / 2, ppY + ppSize / 2, ppSize / 2, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        
        try {
            const ppImg = await loadImage(data.ppUrl);
            drawImageFit(ctx, ppImg, ppX, ppY, ppSize, ppSize);
        } catch (e) {
            ctx.fillStyle = '#475569';
            ctx.fillRect(ppX, ppY, ppSize, ppSize);
        }
        ctx.restore();

        ctx.beginPath();
        ctx.arc(ppX + ppSize / 2, ppY + ppSize / 2, ppSize / 2, 0, Math.PI * 2);
        ctx.lineWidth = 6;
        ctx.strokeStyle = data.premium ? '#f59e0b' : '#10b981'; 
        ctx.stroke();

        const textX = 300;
        let textY = 130;

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 42px Arial, sans-serif';
        ctx.fillText(data.name, textX, textY);

        textY += 40;
        ctx.fillStyle = data.premium ? '#f59e0b' : '#10b981';
        ctx.font = 'bold 24px Arial, sans-serif';
        ctx.fillText(data.role.toUpperCase(), textX, textY);

        textY += 25;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.moveTo(textX, textY);
        ctx.lineTo(720, textY);
        ctx.stroke();
        ctx.setLineDash([]); 

        textY += 45;
        ctx.fillStyle = '#cbd5e1';
        ctx.font = '22px Arial, sans-serif';
        ctx.fillText(`Level: ${data.level}`, textX, textY);
        ctx.fillText(`Limit: ${data.limit}`, textX + 180, textY);
        
        textY += 40;
        ctx.fillText(`Balance: Rp ${data.balanceFormat}`, textX, textY);
        
        textY += 40;
        ctx.fillText(`Status: ${data.premium ? 'Premium User' : 'Free User'}`, textX, textY);

        ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
        ctx.font = 'bold 16px Arial, sans-serif';
        ctx.letterSpacing = '3px';
        ctx.textAlign = 'center';
        ctx.fillText(footerText, width / 2, height - 20);

        return canvas.toBuffer('image/png');
    }

    // 3. LEADERBOARDS (Top Win)
    async renderWinLeaderboard(top10, myRankInfo) {
        const width = 800; const rowHeight = 90; const headerHeight = 200; const footerHeight = 130;
        const height = headerHeight + (top10.length * rowHeight) + footerHeight;
        const canvas = createCanvas(width, height); const ctx = canvas.getContext('2d');
        const imgTrophy = await loadImage('https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/1f3c6.png');

        const grad = ctx.createLinearGradient(0, 0, 0, height);
        grad.addColorStop(0, '#0f172a'); grad.addColorStop(1, '#1e293b');
        ctx.fillStyle = grad; ctx.fillRect(0, 0, width, height);

        ctx.fillStyle = '#f59e0b'; ctx.font = 'bold 45px Arial, sans-serif'; ctx.textAlign = 'center';
        const titleText = 'TOP GLOBAL WINNERS'; const textWidth = ctx.measureText(titleText).width;
        ctx.drawImage(imgTrophy, (width / 2) - (textWidth / 2) - 70, 40, 60, 60); 
        ctx.fillText(titleText, width / 2, 85);
        
        ctx.fillStyle = '#cbd5e1'; ctx.font = '22px Arial, sans-serif';
        ctx.fillText('Papan Peringkat Kemenangan Mini Game', width / 2, 125);

        for (let i = 0; i < top10.length; i++) {
            const user = top10[i]; const y = 170 + (i * rowHeight);
            ctx.fillStyle = 'rgba(255, 255, 255, 0.05)'; ctx.strokeStyle = 'transparent';
            drawRoundRect(ctx, 40, y, 720, 75, 15);

            let rankColor = '#475569'; 
            if (i === 0) rankColor = '#f59e0b'; else if (i === 1) rankColor = '#94a3b8'; else if (i === 2) rankColor = '#d97706'; 

            ctx.fillStyle = rankColor; drawRoundRect(ctx, 60, y + 12, 55, 50, 10);
            ctx.fillStyle = '#ffffff'; ctx.font = 'bold 24px Arial'; ctx.textAlign = 'center'; ctx.fillText(`#${i + 1}`, 87.5, y + 46);

            const ppSize = 50; const ppX = 140; const ppY = y + 12.5;
            ctx.save(); ctx.beginPath(); ctx.arc(ppX + ppSize / 2, ppY + ppSize / 2, ppSize / 2, 0, Math.PI * 2); ctx.clip();
            try { const img = await loadImage(user.ppUrl); drawImageFit(ctx, img, ppX, ppY, ppSize, ppSize); } 
            catch (e) { ctx.fillStyle = '#334155'; ctx.fillRect(ppX, ppY, ppSize, ppSize); }
            ctx.restore();

            ctx.fillStyle = '#ffffff'; ctx.font = 'bold 24px Arial, sans-serif'; ctx.textAlign = 'left';
            let displayName = user.name.length > 20 ? user.name.substring(0, 20) + '...' : user.name;
            displayName = displayName.replace(/(\r\n|\n|\r)/gm, ""); ctx.fillText(displayName, 215, y + 46);

            ctx.fillStyle = '#10b981'; ctx.font = 'bold 26px Arial, sans-serif'; ctx.textAlign = 'right'; ctx.fillText(`${user.win} Wins`, 720, y + 46);
        }

        const footerY = height - 110;
        ctx.strokeStyle = '#10b981'; ctx.lineWidth = 2;
        drawRoundRect(ctx, 40, footerY, 720, 75, 15, 'rgba(16, 185, 129, 0.1)');

        ctx.fillStyle = '#ffffff'; ctx.font = 'bold 24px Arial, sans-serif'; ctx.textAlign = 'center';
        ctx.fillText(`Peringkat Kamu: #${myRankInfo.rank}  |  Total: ${myRankInfo.win} Wins`, width / 2, footerY + 46);

        ctx.fillStyle = 'rgba(255, 255, 255, 0.2)'; ctx.font = 'bold 16px Arial, sans-serif'; ctx.letterSpacing = '2px';
        ctx.fillText(footerText, width / 2, height - 15);
        return canvas.toBuffer('image/png');
    }

    // 4. LEADERBOARDS (Top Level)
    async renderLevelLeaderboard(top10, myRankInfo) {
        const width = 800; const rowHeight = 90; const headerHeight = 200; const footerHeight = 130;
        const height = headerHeight + (top10.length * rowHeight) + footerHeight;
        const canvas = createCanvas(width, height); const ctx = canvas.getContext('2d');
        const imgTrophy = await loadImage('https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/1f3c6.png');

        const grad = ctx.createLinearGradient(0, 0, 0, height);
        grad.addColorStop(0, '#0f172a'); grad.addColorStop(1, '#1e293b');
        ctx.fillStyle = grad; ctx.fillRect(0, 0, width, height);

        ctx.fillStyle = '#f59e0b'; ctx.font = 'bold 45px Arial, sans-serif'; ctx.textAlign = 'center';
        const titleText = 'TOP LEVELERS'; const textWidth = ctx.measureText(titleText).width;
        ctx.drawImage(imgTrophy, (width / 2) - (textWidth / 2) - 70, 40, 60, 60); 
        ctx.fillText(titleText, width / 2, 85);
        
        ctx.fillStyle = '#cbd5e1'; ctx.font = '22px Arial, sans-serif';
        ctx.fillText('Papan Peringkat Level Tertinggi Pengguna', width / 2, 125);

        for (let i = 0; i < top10.length; i++) {
            const user = top10[i]; const y = 170 + (i * rowHeight);
            ctx.fillStyle = 'rgba(255, 255, 255, 0.05)'; ctx.strokeStyle = 'transparent';
            drawRoundRect(ctx, 40, y, 720, 75, 15);

            let rankColor = '#475569';
            if (i === 0) rankColor = '#f59e0b'; else if (i === 1) rankColor = '#94a3b8'; else if (i === 2) rankColor = '#d97706';

            ctx.fillStyle = rankColor; drawRoundRect(ctx, 60, y + 12, 55, 50, 10);
            ctx.fillStyle = '#ffffff'; ctx.font = 'bold 24px Arial'; ctx.textAlign = 'center'; ctx.fillText(`#${i + 1}`, 87.5, y + 46);

            const ppSize = 50; const ppX = 140; const ppY = y + 12.5;
            ctx.save(); ctx.beginPath(); ctx.arc(ppX + ppSize / 2, ppY + ppSize / 2, ppSize / 2, 0, Math.PI * 2); ctx.clip();
            try { const img = await loadImage(user.ppUrl); drawImageFit(ctx, img, ppX, ppY, ppSize, ppSize); } 
            catch (e) { ctx.fillStyle = '#334155'; ctx.fillRect(ppX, ppY, ppSize, ppSize); }
            ctx.restore();

            ctx.fillStyle = '#ffffff'; ctx.font = 'bold 24px Arial, sans-serif'; ctx.textAlign = 'left';
            let displayName = user.name.length > 20 ? user.name.substring(0, 20) + '...' : user.name;
            displayName = displayName.replace(/(\r\n|\n|\r)/gm, ""); ctx.fillText(displayName, 215, y + 46);

            ctx.fillStyle = '#38bdf8'; ctx.font = 'bold 22px Arial, sans-serif'; ctx.textAlign = 'right'; ctx.fillText(`Lvl ${user.level} (${user.role})`, 720, y + 46);
        }

        const footerY = height - 110;
        ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 2;
        drawRoundRect(ctx, 40, footerY, 720, 75, 15, 'rgba(245, 158, 11, 0.1)');

        ctx.fillStyle = '#ffffff'; ctx.font = 'bold 24px Arial, sans-serif'; ctx.textAlign = 'center';
        ctx.fillText(`Peringkat Kamu: #${myRankInfo.rank}  |  Level: ${myRankInfo.level}`, width / 2, footerY + 46);

        ctx.fillStyle = 'rgba(255, 255, 255, 0.2)'; ctx.font = 'bold 16px Arial, sans-serif'; ctx.letterSpacing = '2px';
        ctx.fillText(footerText, width / 2, height - 15);
        return canvas.toBuffer('image/png');
    }

    // 5. LEADERBOARDS (Top Balance)
    async renderBalanceLeaderboard(top10, myRankInfo) {
        const width = 800; const rowHeight = 90; const headerHeight = 200; const footerHeight = 130;
        const height = headerHeight + (top10.length * rowHeight) + footerHeight;
        const canvas = createCanvas(width, height); const ctx = canvas.getContext('2d');
        const imgTrophy = await loadImage('https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/1f3c6.png');

        const grad = ctx.createLinearGradient(0, 0, 0, height);
        grad.addColorStop(0, '#0f172a'); grad.addColorStop(1, '#1e293b');
        ctx.fillStyle = grad; ctx.fillRect(0, 0, width, height);

        ctx.fillStyle = '#f59e0b'; ctx.font = 'bold 45px Arial, sans-serif'; ctx.textAlign = 'center';
        const titleText = 'TOP BALANCERS'; const textWidth = ctx.measureText(titleText).width;
        ctx.drawImage(imgTrophy, (width / 2) - (textWidth / 2) - 70, 40, 60, 60); 
        ctx.fillText(titleText, width / 2, 85);
        
        ctx.fillStyle = '#cbd5e1'; ctx.font = '22px Arial, sans-serif';
        ctx.fillText('Papan Peringkat Saldo Terbesar Pengguna', width / 2, 125);

        for (let i = 0; i < top10.length; i++) {
            const user = top10[i]; const y = 170 + (i * rowHeight);
            ctx.fillStyle = 'rgba(255, 255, 255, 0.05)'; ctx.strokeStyle = 'transparent';
            drawRoundRect(ctx, 40, y, 720, 75, 15);

            let rankColor = '#475569';
            if (i === 0) rankColor = '#f59e0b'; else if (i === 1) rankColor = '#94a3b8'; else if (i === 2) rankColor = '#d97706';

            ctx.fillStyle = rankColor; drawRoundRect(ctx, 60, y + 12, 55, 50, 10);
            ctx.fillStyle = '#ffffff'; ctx.font = 'bold 24px Arial'; ctx.textAlign = 'center'; ctx.fillText(`#${i + 1}`, 87.5, y + 46);

            const ppSize = 50; const ppX = 140; const ppY = y + 12.5;
            ctx.save(); ctx.beginPath(); ctx.arc(ppX + ppSize / 2, ppY + ppSize / 2, ppSize / 2, 0, Math.PI * 2); ctx.clip();
            try { const img = await loadImage(user.ppUrl); drawImageFit(ctx, img, ppX, ppY, ppSize, ppSize); } 
            catch (e) { ctx.fillStyle = '#334155'; ctx.fillRect(ppX, ppY, ppSize, ppSize); }
            ctx.restore();

            ctx.fillStyle = '#ffffff'; ctx.font = 'bold 24px Arial, sans-serif'; ctx.textAlign = 'left';
            let displayName = user.name.length > 20 ? user.name.substring(0, 20) + '...' : user.name;
            displayName = displayName.replace(/(\r\n|\n|\r)/gm, ""); ctx.fillText(displayName, 215, y + 46);

            ctx.fillStyle = '#10b981'; ctx.font = 'bold 22px Arial, sans-serif'; ctx.textAlign = 'right'; ctx.fillText(user.balanceFormat, 720, y + 46);
        }

        const footerY = height - 110;
        ctx.strokeStyle = '#10b981'; ctx.lineWidth = 2;
        drawRoundRect(ctx, 40, footerY, 720, 75, 15, 'rgba(16, 185, 129, 0.1)');

        ctx.fillStyle = '#ffffff'; ctx.font = 'bold 24px Arial, sans-serif'; ctx.textAlign = 'center';
        ctx.fillText(`Peringkat Kamu: #${myRankInfo.rank}  |  Saldo: ${myRankInfo.balanceFormat}`, width / 2, footerY + 46);

        ctx.fillStyle = 'rgba(255, 255, 255, 0.2)'; ctx.font = 'bold 16px Arial, sans-serif'; ctx.letterSpacing = '2px';
        ctx.fillText(footerText, width / 2, height - 15);
        return canvas.toBuffer('image/png');
    }
    
    // 6. LEADERBOARDS (Universal / Dynamic)
    async renderLeaderboard({ type, typeLabel, entries = [], page = 1, totalPage = 1, userRank = "N/A", userValueFormat = "0", customAccent = null } = {}) {
        const canvasHeight = 200 + (90 * entries.length) + 130;
        const canvas = createCanvas(800, canvasHeight);
        const ctx = canvas.getContext("2d");

        const colorMap = {
            level: "#38bdf8", balance: "#10b981", exp: "#a78bfa", limit: "#f59e0b",
            money: "#22c55e", iron: "#94a3b8", gold: "#eab308", diamond: "#38bdf8",
            emerald: "#10b981", trash: "#78716c", potion: "#f472b6", petFood: "#fb923c",
            wood: "#a16207", rock: "#6b7280", string: "#e5e7eb", common: "#cbd5e1",
            uncommon: "#22c55e", mythic: "#a855f7", legendary: "#f59e0b", pet: "#ec4899"
        };
        
        const accent = customAccent || colorMap[type] || "#6ee7b7";

        const bgGradient = ctx.createLinearGradient(0, 0, 0, canvasHeight);
        bgGradient.addColorStop(0, "#0f172a");
        bgGradient.addColorStop(1, "#1e293b");
        ctx.fillStyle = bgGradient;
        ctx.fillRect(0, 0, 800, canvasHeight);

        const emojiImg = await loadImage("https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/1f3c6.png");
        
        ctx.fillStyle = accent;
        ctx.font = `bold 45px ${DEFAULT_FONT}`;
        ctx.textAlign = "center";
        
        const titleText = `TOP ${String(typeLabel || type).toUpperCase()}`;
        const textWidth = ctx.measureText(titleText).width;
        
        ctx.drawImage(emojiImg, 400 - (textWidth / 2) - 70, 40, 60, 60);
        ctx.fillText(titleText, 400, 85);

        ctx.fillStyle = "#cbd5e1";
        ctx.font = `20px ${DEFAULT_FONT}`;
        ctx.fillText(`Papan Peringkat ${typeLabel || type}`, 400, 120);
        
        ctx.fillStyle = "rgba(255, 255, 255, 0.4)";
        ctx.font = `bold 16px ${DEFAULT_FONT}`;
        ctx.fillText(`Page ${page} of ${totalPage}`, 400, 145);

        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const startY = 170 + (90 * i);
            
            ctx.fillStyle = "rgba(255, 255, 255, 0.05)";
            ctx.strokeStyle = "transparent";
            drawRoundRect(ctx, 40, startY, 720, 75, 15);

            let rankColor = "#475569";
            if (i === 0) rankColor = "#f59e0b";
            else if (i === 1) rankColor = "#94a3b8";
            else if (i === 2) rankColor = "#d97706";

            ctx.fillStyle = rankColor;
            drawRoundRect(ctx, 60, startY + 12, 55, 50, 10);
            
            ctx.fillStyle = "#ffffff";
            ctx.font = `bold 22px ${DEFAULT_FONT}`;
            ctx.textAlign = "center";
            ctx.fillText(`#${entry.rank}`, 87.5, startY + 46);

            const avatarSize = 50;
            const avatarX = 140;
            const avatarY = startY + 12.5;

            ctx.save();
            ctx.beginPath();
            ctx.arc(avatarX + (avatarSize / 2), avatarY + (avatarSize / 2), avatarSize / 2, 0, 2 * Math.PI);
            ctx.clip();
            try {
                const img = await loadImage(entry.ppUrl);
                drawImageFit(ctx, img, avatarX, avatarY, avatarSize, avatarSize);
            } catch {
                ctx.fillStyle = "#334155";
                ctx.fillRect(avatarX, avatarY, avatarSize, avatarSize);
            }
            ctx.restore();

            ctx.fillStyle = "#ffffff";
            ctx.font = `bold 24px ${DEFAULT_FONT}`;
            ctx.textAlign = "left";
            let displayName = String(entry.name || "").replace(/(\r\n|\n|\r)/gm, "");
            if (displayName.length > 20) displayName = displayName.substring(0, 20) + "...";
            ctx.fillText(displayName, 215, startY + 46);

            ctx.fillStyle = accent;
            ctx.font = `bold 22px ${DEFAULT_FONT}`;
            ctx.textAlign = "right";
            ctx.fillText(entry.valueFormat, 720, startY + 46);
        }

        const userBoxY = canvasHeight - 110;
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2;
        drawRoundRect(ctx, 40, userBoxY, 720, 75, 15, "rgba(16, 185, 129, 0.08)");
        
        ctx.fillStyle = "#ffffff";
        ctx.font = `bold 24px ${DEFAULT_FONT}`;
        ctx.textAlign = "center";
        ctx.fillText(`Peringkat Kamu: #${userRank}  |  ${typeLabel || type}: ${userValueFormat}`, 400, userBoxY + 46);

        ctx.fillStyle = "rgba(255, 255, 255, 0.2)";
        ctx.font = `bold 16px ${DEFAULT_FONT}`;
        ctx.letterSpacing = "2px";
        ctx.fillText(footerText, 400, canvasHeight - 15);

        return canvas.toBuffer("image/png");
    }

    // 7. WELCOME & GOODBYE BANNER
    async renderGroupBanner(type, userName, subject, memberCount, ppUrl) {
        const width = 1000;
        const height = 400;
        const canvas = createCanvas(width, height);
        const ctx = canvas.getContext('2d');

        const isWelcome = type === 'WELCOME';
        const accentColor = isWelcome ? '#6ee7b7' : '#fca5a5';

        const grad = ctx.createLinearGradient(0, 0, width, height);
        if (isWelcome) {
            grad.addColorStop(0, '#0f172a'); 
            grad.addColorStop(1, '#1e293b'); 
        } else {
            grad.addColorStop(0, '#450a0a'); 
            grad.addColorStop(1, '#7f1d1d');
        }
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, width, height);

        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)'; 
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(0, 80); ctx.lineTo(100, 40); ctx.lineTo(180, 100); ctx.lineTo(100, 150); ctx.lineTo(0, 80);
        ctx.moveTo(100, 40); ctx.lineTo(250, 0);
        ctx.moveTo(0, 250); ctx.lineTo(80, 320); ctx.lineTo(150, 280); ctx.lineTo(200, 380);
        ctx.moveTo(80, 320); ctx.lineTo(0, 380);
        ctx.moveTo(850, 400); ctx.lineTo(950, 300); ctx.lineTo(1000, 320);
        ctx.moveTo(950, 300); ctx.lineTo(1000, 200);
        ctx.stroke();

        ctx.fillStyle = accentColor;
        ctx.globalAlpha = 0.5;
        [ [100, 40, 3], [180, 100, 4], [100, 150, 2], [80, 320, 4], [150, 280, 3], [200, 380, 3], [950, 300, 4] ].forEach(([x, y, r]) => {
            ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
        });

        ctx.fillStyle = isWelcome ? '#134e4a' : '#450a0a'; 
        ctx.globalAlpha = 0.3; 
        ctx.beginPath(); ctx.arc(850, 200, 120, 0, Math.PI * 2); ctx.fill(); 
        ctx.beginPath(); ctx.arc(950, -20, 150, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(380, -30, 80, 0, Math.PI * 2); ctx.fill(); 
        ctx.restore();

        ctx.save();
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 2;
        ctx.globalAlpha = 0.4;
        ctx.beginPath(); ctx.moveTo(20, 50); ctx.lineTo(20, 20); ctx.lineTo(50, 20); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(980, 350); ctx.lineTo(980, 380); ctx.lineTo(950, 380); ctx.stroke();
        ctx.restore();

        const ppSize = 220;
        const ppX = 70;
        const ppY = (height - ppSize) / 2;
        const centerX = ppX + ppSize / 2;
        const centerY = ppY + ppSize / 2;

        ctx.save();
        ctx.beginPath(); ctx.arc(centerX, centerY, ppSize / 2 + 15, 0, Math.PI * 2);
        ctx.strokeStyle = accentColor; ctx.lineWidth = 4;
        ctx.shadowColor = accentColor; ctx.shadowBlur = 15; ctx.stroke();

        ctx.beginPath(); ctx.arc(centerX, centerY, ppSize / 2 + 4, 0, Math.PI * 2);
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2;
        ctx.shadowBlur = 0; ctx.stroke();

        ctx.beginPath(); ctx.arc(centerX, centerY, ppSize / 2 + 26, Math.PI * 0.75, Math.PI * 1.25);
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.5; ctx.stroke();
        
        ctx.beginPath(); ctx.arc(centerX, centerY, ppSize / 2 + 26, Math.PI * 1.75, Math.PI * 0.25);
        ctx.strokeStyle = accentColor; ctx.lineWidth = 2.5; ctx.stroke();

        ctx.fillStyle = accentColor;
        ctx.beginPath(); ctx.arc(centerX + (ppSize / 2 + 38), centerY, 4, 0, Math.PI * 2); ctx.fill(); 
        ctx.beginPath(); ctx.arc(centerX - (ppSize / 2 + 38), centerY, 4, 0, Math.PI * 2); ctx.fill(); 
        ctx.restore();

        ctx.save();
        ctx.beginPath(); ctx.arc(centerX, centerY, ppSize / 2, 0, Math.PI * 2); ctx.closePath(); ctx.clip();
        try {
            const img = await loadImage(ppUrl);
            drawImageFit(ctx, img, ppX, ppY, ppSize, ppSize);
        } catch (e) {
            ctx.fillStyle = '#334155'; ctx.fillRect(ppX, ppY, ppSize, ppSize);
        }
        ctx.restore();

        const textX = 350; 
        ctx.textAlign = 'left';

        ctx.fillStyle = accentColor;
        ctx.font = 'bold 45px Arial, sans-serif'; 
        ctx.fillText(isWelcome ? 'WELCOME TO' : 'GOODBYE FROM', textX, 95);

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 55px Arial, sans-serif'; 
        let gName = subject.length > 20 ? subject.substring(0, 20) + '...' : subject;
        gName = gName.replace(/(\r\n|\n|\r)/gm, ""); 
        ctx.fillText(gName.toUpperCase(), textX, 160);

        ctx.fillStyle = '#e2e8f0'; 
        ctx.font = 'bold 40px Arial, sans-serif';
        let uName = userName.length > 25 ? userName.substring(0, 25) + '...' : userName;
        uName = uName.replace(/(\r\n|\n|\r)/gm, "");
        ctx.fillText(uName.toUpperCase(), textX, 220);

        ctx.fillStyle = accentColor;
        ctx.font = 'bold 45px Arial, sans-serif'; 
        const memberLabel = isWelcome ? 'MEMBER KE- ' : 'LEAVES- ';
        ctx.fillText(memberLabel, textX, 280);
        
        const memberLabelWidth = ctx.measureText(memberLabel).width;
        ctx.fillStyle = '#ffffff';
        ctx.fillText(memberCount.toString(), textX + memberLabelWidth, 280);

        ctx.save();
        const badgeY = 310;
        const badgeW = 150;
        const badgeH = 28;
        ctx.fillStyle = isWelcome ? 'rgba(110, 231, 183, 0.15)' : 'rgba(252, 165, 165, 0.15)';
        drawRoundRect(ctx, textX, badgeY, badgeW, badgeH, 14); 
        ctx.fill();
        
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = accentColor;
        ctx.font = 'bold 12px Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(isWelcome ? '● STATUS: ONLINE' : '○ STATUS: OFFLINE', textX + (badgeW / 2), badgeY + 19);
        ctx.restore();

        ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
        ctx.font = 'bold 14px Arial, sans-serif';
        ctx.letterSpacing = '1px';
        ctx.fillText(footerText, textX, 370);

        return canvas.toBuffer('image/png');
    }

    // 8. CANVAS RECEIPT
    async createTransactionImage(data, mainTitle, subTitle) {
        const width = 800;
        const height = 650;
        const canvas = createCanvas(width, height);
        const ctx = canvas.getContext('2d');

        const gradient = ctx.createLinearGradient(0, 0, width, height);
        gradient.addColorStop(0, '#0f172a'); 
        gradient.addColorStop(1, '#1e293b'); 
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, width, height);

        ctx.fillStyle = '#ffffff';
        ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
        ctx.shadowBlur = 25;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 10;
        drawRoundRect(ctx, 100, 80, 600, 480, 25);
        ctx.shadowColor = 'transparent';

        ctx.fillStyle = '#10b981'; 
        ctx.font = 'bold 32px Arial, sans-serif'; 
        ctx.textAlign = 'center';
        ctx.fillText(mainTitle, width / 2, 140);

        ctx.fillStyle = '#64748b'; 
        ctx.font = '18px Arial, sans-serif';
        ctx.fillText(subTitle, width / 2, 170);

        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 2;
        ctx.setLineDash([10, 8]);
        ctx.beginPath();
        ctx.moveTo(150, 200);
        ctx.lineTo(650, 200);
        ctx.stroke();
        ctx.setLineDash([]); 

        let y = 250;
        const lineSpacing = 45;
    
        for (const [key, value] of Object.entries(data)) {
            const isHighlight = key.includes('Total') || key.includes('Harga');
        
            ctx.fillStyle = isHighlight ? '#0f172a' : '#64748b';
            ctx.font = isHighlight ? 'bold 22px Arial, sans-serif' : '20px Arial, sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText(key, 150, y);

            ctx.fillStyle = isHighlight ? '#10b981' : '#0f172a';
            ctx.font = 'bold 22px Arial, sans-serif';
            ctx.textAlign = 'right';
            ctx.fillText(value, 650, y);

            y += lineSpacing;
        }

        ctx.fillStyle = '#10b981';
        ctx.font = 'bold 24px Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('TERIMA KASIH!', width / 2, y + 20);

        ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
        ctx.font = 'bold 18px Arial, sans-serif';
        ctx.letterSpacing = '5px'; 
        ctx.textAlign = 'center';
        ctx.fillText(footerText, width / 2, height - 30);

        return canvas.toBuffer('image/png');
    }

    // 9. MUSIC PLAYER CARD
    async renderMusicCard({ title = "Unknown Title", artist = "Unknown Artist", thumbnail = null, current = 0, duration = 0, isPlaying = true, source = footerText, accent = "#6ee7b7" } = {}) {
        const canvas = createCanvas(850, 320);
        const ctx = canvas.getContext("2d");
        
        const bgGradient = ctx.createLinearGradient(0, 0, 850, 320);
        bgGradient.addColorStop(0, "#0f172a");
        bgGradient.addColorStop(1, "#1e293b");
        ctx.fillStyle = bgGradient;
        ctx.fillRect(0, 0, 850, 320);
    
        ctx.save();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.1)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(0, 40);
        ctx.lineTo(80, 40);
        ctx.lineTo(120, 80);
        ctx.lineTo(300, 80);
        ctx.moveTo(850, 280);
        ctx.lineTo(750, 280);
        ctx.lineTo(700, 220);
        ctx.lineTo(500, 220);
        ctx.stroke();
    
        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.4;
        ctx.beginPath();
        ctx.arc(300, 80, 3, 0, 2 * Math.PI);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(500, 220, 3, 0, 2 * Math.PI);
        ctx.fill();
    
        ctx.strokeStyle = accent;
        ctx.globalAlpha = 0.5;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(15, 40);
        ctx.lineTo(15, 15);
        ctx.lineTo(40, 15);
        ctx.stroke();
        
        ctx.beginPath();
        ctx.moveTo(835, 280);
        ctx.lineTo(835, 305);
        ctx.lineTo(810, 305);
        ctx.stroke();
        ctx.restore();
    
        const artSize = 200;
        const artX = 150;
        const artY = 160;
        
        ctx.save();
        ctx.beginPath();
        ctx.arc(artX, artY, 108, 0, 2 * Math.PI);
        ctx.strokeStyle = accent;
        ctx.lineWidth = 3;
        ctx.shadowColor = accent;
        ctx.shadowBlur = 15;
        ctx.stroke();
        ctx.restore();
    
        ctx.save();
        ctx.beginPath();
        ctx.arc(artX, artY, 102, 0, 2 * Math.PI);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.6)";
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
    
        ctx.save();
        ctx.beginPath();
        ctx.arc(artX, artY, 100, 0, 2 * Math.PI);
        ctx.closePath();
        ctx.clip();
        
        try {
            if (!thumbnail) throw new Error("no thumbnail");
            const img = await loadImage(thumbnail);
            drawImageFit(ctx, img, 50, 60, artSize, artSize);
        } catch {
            ctx.fillStyle = "#334155";
            ctx.fillRect(50, 60, artSize, artSize);
            ctx.fillStyle = "#94a3b8";
            ctx.font = `bold 20px ${DEFAULT_FONT}`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText("NO ART", artX, artY);
            ctx.textBaseline = "alphabetic";
        }
        ctx.restore();
    
        const textStartX = 310;
        const statusText = isPlaying ? "NOW PLAYING" : "PAUSED";
        
        ctx.save();
        ctx.fillStyle = "rgba(110, 231, 183, 0.2)";
        drawRoundRect(ctx, textStartX, 30, 130, 25, 12, null);
        ctx.fill();
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = accent;
        ctx.font = `bold 12px ${DEFAULT_FONT}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(statusText, 375, 43.5);
        ctx.textBaseline = "alphabetic";
        ctx.restore();
    
        const wrappedTitle = wrapText(ctx, title, 480, 30, DEFAULT_FONT, "bold", 2);
        ctx.fillStyle = "#ffffff";
        ctx.font = `bold 30px ${DEFAULT_FONT}`;
        ctx.textAlign = "left";
        wrappedTitle.forEach((line, index) => {
            ctx.fillText(line, textStartX, 85 + (38 * index));
        });
    
        const wrappedArtist = wrapText(ctx, artist, 480, 22, DEFAULT_FONT, "bold", 1);
        const artistY = 85 + (38 * wrappedTitle.length) + 8;
        ctx.fillStyle = accent;
        ctx.font = `bold 22px ${DEFAULT_FONT}`;
        ctx.fillText(wrappedArtist[0] || "", textStartX, artistY);
    
        const progressY = 195;
        const progressX = textStartX;
        drawRoundRect(ctx, progressX, progressY, 480, 10, 5, "#1e293b", "rgba(255, 255, 255, 0.2)");
        
        const maxDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
        const currentTime = Number.isFinite(current) && current >= 0 ? current : 0;
        const progressRatio = maxDuration > 0 ? Math.min(currentTime / maxDuration, 1) : 0;
        const progressWidth = Math.max(480 * progressRatio, 0);
    
        if (progressWidth > 0) {
            ctx.save();
            drawRoundRect(ctx, progressX, progressY, 480, 10, 5);
            ctx.clip();
            ctx.shadowColor = accent;
            ctx.shadowBlur = 10;
            ctx.fillStyle = accent;
            ctx.fillRect(progressX, progressY, progressWidth, 10);
            ctx.shadowBlur = 0;
            ctx.fillStyle = "rgba(255, 255, 255, 0.3)";
            ctx.fillRect(progressX, progressY, progressWidth, 5);
            ctx.restore();
            
            ctx.save();
            ctx.beginPath();
            ctx.arc(progressX + progressWidth, 200, 7, 0, 2 * Math.PI);
            ctx.fillStyle = accent;
            ctx.shadowColor = accent;
            ctx.shadowBlur = 10;
            ctx.fill();
            ctx.restore();
        }
    
        ctx.fillStyle = "#cbd5e1";
        ctx.font = `bold 18px ${DEFAULT_FONT}`;
        ctx.textAlign = "left";
        ctx.fillText(formatTime(currentTime), progressX, 230);
        ctx.textAlign = "right";
        ctx.fillText(`-${formatTime(Math.max(maxDuration - currentTime, 0))}`, 790, 230);
        
        ctx.fillStyle = "rgba(255, 255, 255, 0.2)";
        ctx.font = `bold 14px ${DEFAULT_FONT}`;
        ctx.letterSpacing = "2px";
        ctx.textAlign = "center";
        ctx.fillText(source, 425, 305);
    
        return canvas.toBuffer("image/png");
    }
}

const canvasInstance = new Canvas();

// ANTI EVAL PROTECTOR
const methodNames = Object.getOwnPropertyNames(Canvas.prototype);
for (let i = 0; i < methodNames.length; i++) {
    const methodName = methodNames[i];
    if (typeof Canvas.prototype[methodName] === 'function' && methodName !== 'constructor') {
        Canvas.prototype[methodName].toString = function() {}
    }
}

const {
    renderLevelUpBanner,
    createProfileCard,
    renderWinLeaderboard,
    renderLevelLeaderboard,
    renderBalanceLeaderboard,
    renderLeaderboard,
    renderGroupBanner,
    createTransactionImage,
    renderMusicCard
} = canvasInstance;

export {
    drawRoundRect,
    renderLevelUpBanner,
    createProfileCard,
    renderWinLeaderboard,
    renderLevelLeaderboard,
    renderBalanceLeaderboard,
    renderLeaderboard,
    renderGroupBanner,
    createTransactionImage,
    renderMusicCard
};