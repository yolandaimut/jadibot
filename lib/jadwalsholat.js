import moment from 'moment-timezone';
import axios from 'axios';

let cachedJadwalSholat = {}; // Variabel ini tetap di scope module agar bisa diakses dan di-cache

function kurangiMenit(waktu, menitDikurangi) {
    let [jam, menit] = waktu.split(":").map(Number);
    let totalMenit = jam * 60 + menit - menitDikurangi;

    let newJam = Math.floor(totalMenit / 60);
    let newMenit = totalMenit % 60;

    // Pastikan jam dan menit tidak negatif (misal dikurangi terlalu banyak)
    if (newMenit < 0) {
        newMenit += 60;
        newJam -= 1;
    }
    if (newJam < 0) {
        newJam += 24; // Lewat tengah malam
    }

    return `${String(newJam).padStart(2, '0')}:${String(newMenit).padStart(2, '0')}`;
}

async function getIdKota(kota = 'semarang') {
    const url = `https://api.myquran.com/v2/sholat/kota/cari/${kota}`;
    try {
        const {
            data
        } = await axios.get(url);
        return {
            status: data.status,
            id: (data.status && data.data) ? data?.data[0]?.id || '1301' : '1301' // Default ke Jakarta/1301 jika tidak ditemukan
        };
    } catch (e) {
        console.error('Error in getIdKota:', e.message); // Gunakan console.error untuk error
        return {
            status: false,
            error: e.message,
            id: '1301' // Beri ID default saat error juga
        };
    }
}

function getDate() {
    // Gunakan moment.tz langsung untuk format yang diinginkan
    const [tahun, bulan, tanggal] = moment.tz('Asia/Jakarta').format('YYYY/MM/DD').split('/');
    return {
        tahun,
        bulan,
        tanggal
    };
}

async function getJadwalSholat(wilayah = 'semarang') {
    const kota = wilayah.trim().toLowerCase();
    
    // Setiap hari cache harus di-reset, jadi tambahkan tanggal ke cache key
    const today = moment.tz('Asia/Jakarta').format('YYYY-MM-DD');
    const cacheKey = `${kota}-${today}`;

    // Jika data sudah di-cache untuk hari ini, kembalikan data tersebut
    if (cachedJadwalSholat[cacheKey]) {
        return cachedJadwalSholat[cacheKey];
    }

    const idKota = await getIdKota(kota);
    const id = idKota.status ? idKota.id : '1301'; // Fallback ke ID default jika gagal dapat ID kota
    const {
        tahun,
        bulan,
        tanggal
    } = getDate();
    const url = `https://api.myquran.com/v2/sholat/jadwal/${id}/${tahun}/${bulan}/${tanggal}`;

    try {
        const {
            data
        } = await axios.get(url);
        if (data.status && data.data && data.data.jadwal) {
            const {
                lokasi,
                daerah, // Daerah mungkin berguna, tapi tidak dipakai di return
                jadwal
            } = data.data;

            const sahur = kurangiMenit(jadwal.imsak, 60); // waktu sahur dari 1 jam sebelum imsak

            // Objek jadwal yang akan disimpan ke cache dan dikembalikan
            const jadwalLokal = {
                lokasi: `${lokasi}, ${daerah}`, // Gabungkan lokasi dan daerah
                sahur,
                imsak: jadwal.imsak, // Tambahkan imsak ke objek jadwalLokal
                subuh: jadwal.subuh,
                terbit: jadwal.terbit, // Tambahkan terbit
                dhuha: jadwal.dhuha,   // Tambahkan dhuha
                dzuhur: jadwal.dzuhur,
                ashar: jadwal.ashar,
                maghrib: jadwal.maghrib,
                isya: jadwal.isya
            };

            // Simpan data ke dalam cache dengan key yang mencakup tanggal
            cachedJadwalSholat[cacheKey] = jadwalLokal;
            return cachedJadwalSholat[cacheKey];
        } else {
            console.warn(`Jadwal sholat untuk ${wilayah} tidak ditemukan atau data tidak valid.`); // Gunakan console.warn
            return {
                status: false,
                message: `Jadwal sholat untuk ${wilayah} tidak ditemukan.`
            };
        }
    } catch (e) {
        console.error('Error in getJadwalSholat:', e.message);
        return {
            status: false,
            error: e.message
        };
    }
}

// Untuk memastikan cache di-reset setiap hari
/*setInterval(() => {
    const now = moment.tz('Asia/Jakarta');
    if (now.hour() === 0 && now.minute() === 0 && now.second() < 10) { // Reset di awal hari
        cachedJadwalSholat = {};
        console.log('Cache jadwal sholat direset.');
    }
}, 10 * 1000);*/ // Cek setiap 10 detik

export {
    getIdKota,
    getDate,
    getJadwalSholat
};
