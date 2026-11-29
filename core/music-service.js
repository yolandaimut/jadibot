// --- layanan musik terpadu xu core: search, suggest, album, artist, stream, lyrics, translate ---
import crypto from 'crypto';

const YTMUSIC_API_KEY = process.env.YTMUSIC_API_KEY || 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
const ASSEMBLYAI_API_KEY = process.env.ASSEMBLYAI_API_KEY || 'b6d6101e7ded44a6921bc5a8146765a1';
const SAVETUBE_AES_KEY = Buffer.from('C5D58EF67A7584E4A29F6C35BBC4EB12', 'hex');
const SAVETUBE_CDNS = ['cdn405.savetube.vip', 'cdn403.savetube.vip', 'cdn401.savetube.vip'];

const AUDIO_CACHE_TTL_MS = 90 * 60 * 1000;
const audioStreamCache = new Map();
const translationTextCache = new Map();

// --- helper gabungan teks runs youtube music ---
function getRunsText(runs) {
  return Array.isArray(runs) ? runs.map((item) => item?.text || '').join('') : '';
}

// --- helper pemindaian kunci objek secara rekursif ---
function findAllKeys(node, targetKey, results) {
  if (!node || typeof node !== 'object') return;
  if (Object.prototype.hasOwnProperty.call(node, targetKey) && node[targetKey] !== undefined) {
    results.push(node[targetKey]);
  }
  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') {
      findAllKeys(val, targetKey, results);
    }
  }
}

// --- konversi thumbnail youtube & googleusercontent ke resolusi hd ---
export function toHdThumbnailUrl(rawUrl, videoId = '') {
  if (!rawUrl && videoId) return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  if (!rawUrl) return '';
  let hdUrl = String(rawUrl).trim();
  if (hdUrl.includes('googleusercontent.com') || hdUrl.includes('ggpht.com') || hdUrl.includes('ytimg.com')) {
    if (/=w\d+-h\d+/i.test(hdUrl)) {
      hdUrl = hdUrl.replace(/=w\d+-h\d+[^?#]*/i, '=w800-h800-l90-rj');
    } else if (/=s\d+/i.test(hdUrl)) {
      hdUrl = hdUrl.replace(/=s\d+[^?#]*/i, '=s800-c-k-c0x00ffffff-no-rj');
    } else if (/=w\d+/i.test(hdUrl)) {
      hdUrl = hdUrl.replace(/=w\d+[^?#]*/i, '=w800-h800-l90-rj');
    }
  }
  if (hdUrl.includes('i.ytimg.com/vi/') || hdUrl.includes('img.youtube.com/vi/')) {
    hdUrl = hdUrl.split('?')[0].replace(/(hqdefault|mqdefault|sddefault|default)\.jpg/i, 'hqdefault.jpg');
  }
  return hdUrl;
}

function transformThumbnailsList(thumbs, videoId = '') {
  if (!Array.isArray(thumbs) || thumbs.length === 0) {
    return videoId ? [{ url: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` }] : [];
  }
  return thumbs.map((item) => ({ ...item, url: toHdThumbnailUrl(item?.url || '', videoId) }));
}

// --- ekstrak video id 11 karakter dari url youtube atau id langsung ---
export function extractYoutubeVideoId(rawInput) {
  const cleanStr = String(rawInput || '').trim();
  if (!cleanStr) return '';
  const patterns = [
    /[?&]v=([a-zA-Z0-9_-]{11})/,
    /youtu\.be\/([a-zA-Z0-9_-]{11})/,
    /shorts\/([a-zA-Z0-9_-]{11})/
  ];
  for (const regex of patterns) {
    const matched = cleanStr.match(regex);
    if (matched?.[1]) return matched[1];
  }
  return /^[a-zA-Z0-9_-]{11}$/.test(cleanStr) ? cleanStr : '';
}

// --- helper fetch json dengan timeout aman ---
async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const externalSignal = options.signal;
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    const response = await fetch(url, { ...options, signal: controller.signal });
    const rawText = await response.text();
    try {
      return { ok: response.ok, status: response.status, data: JSON.parse(rawText) };
    } catch {
      return { ok: response.ok, status: response.status, data: rawText };
    }
  } finally {
    clearTimeout(timeoutHandle);
  }
}

// --- autocomplete saran pencarian musik dari youtube suggest ---
export async function getMusicSuggestions(rawQuery) {
  const query = String(rawQuery || '').trim();
  if (!query) return [];
  const url = `https://suggestqueries.google.com/complete/search?client=youtube&ds=yt&q=${encodeURIComponent(query)}`;
  const res = await fetchJsonWithTimeout(
    url,
    { headers: { 'User-Agent': 'Mozilla/5.0 Chrome/124.0.0.0' } },
    8000
  );
  if (typeof res.data !== 'string') return [];
  try {
    const parsed = JSON.parse(res.data.replace(/^window\.google\.ac\.h\(/, '').replace(/\)$/, ''));
    return Array.isArray(parsed?.[1])
      ? parsed[1].filter((item) => Array.isArray(item) && item[0]).map((item) => String(item[0])).slice(0, 8)
      : [];
  } catch {
    return [];
  }
}

// --- kirim permintaan pencarian ke youtube music api ---
async function requestYoutubeMusicSearch(query, searchType) {
  const payload = {
    context: {
      client: { clientName: 'WEB_REMIX', clientVersion: '1.20240101.00.00', hl: 'id', gl: 'ID' }
    },
    query
  };
  if (searchType === 'songs') {
    payload.params = 'EgWKAQIIAWoSEAQQAxAFEAkQChAVEBAQERAO';
  } else if (searchType === 'artists') {
    payload.params = 'EgWKAQIgAWoKEAoQCRADEAA=';
  }

  const res = await fetchJsonWithTimeout(
    'https://music.youtube.com/youtubei/v1/search?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Origin: 'https://music.youtube.com'
      },
      body: JSON.stringify(payload)
    },
    14000
  );
  return res.data || {};
}

// --- pencarian lagu, album, playlist, artis, dan link youtube langsung ---
export async function searchMusicCatalog(rawQuery, rawType = 'all') {
  const query = String(rawQuery || '').trim();
  const type = ['all', 'songs', 'playlists', 'artists'].includes(String(rawType).trim())
    ? String(rawType).trim()
    : 'all';

  if (!query) {
    throw new Error('Parameter query wajib diisi.');
  }

  const directVid = (query.includes('youtube.com/') || query.includes('youtu.be/'))
    ? extractYoutubeVideoId(query)
    : '';

  if (directVid && (type === 'all' || type === 'songs')) {
    try {
      const nextRes = await fetchJsonWithTimeout(
        'https://music.youtube.com/youtubei/v1/next?prettyPrint=false',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Mozilla/5.0 Chrome/124.0.0.0',
            Origin: 'https://music.youtube.com'
          },
          body: JSON.stringify({
            context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20240101.00.00', hl: 'id', gl: 'ID' } },
            videoId: directVid
          })
        },
        10000
      );

      const item = nextRes.data?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents?.[0]?.playlistPanelVideoRenderer;
      if (item && item.videoId === directVid) {
        const title = getRunsText(item.title?.runs);
        const artist = getRunsText(item.longBylineText?.runs || item.shortBylineText?.runs);
        const durationText = getRunsText(item.lengthText?.runs);
        const thumbs = item.thumbnail?.thumbnails || [];
        const thumbnail = toHdThumbnailUrl(thumbs.length ? thumbs[thumbs.length - 1].url : '', directVid);
        return {
          query,
          totalSongs: 1,
          songs: [{
            title: title || 'Unknown Track',
            videoId: directVid,
            thumbnail,
            url: `https://music.youtube.com/watch?v=${directVid}`,
            artist: artist || 'Unknown Artist',
            artistId: '',
            album: '',
            albumId: '',
            duration: durationText || ''
          }],
          albums: [],
          playlists: [],
          artists: []
        };
      }
    } catch {
      // --- lanjutkan ke pencarian normal jika pengambilan url tunggal gagal ---
    }
  }

  const songs = [];
  const albums = [];
  const playlists = [];
  const artists = [];
  const tasks = [];

  if (type === 'all' || type === 'songs') {
    tasks.push(requestYoutubeMusicSearch(query, 'songs').then((data) => ({ type: 'songs', data })));
  }
  if (type === 'all' || type === 'playlists') {
    tasks.push(requestYoutubeMusicSearch(query, 'playlists').then((data) => ({ type: 'playlists', data })));
  }
  if (type === 'all' || type === 'artists') {
    tasks.push(requestYoutubeMusicSearch(query, 'artists').then((data) => ({ type: 'artists', data })));
  }

  const results = await Promise.all(tasks);

  for (const resObj of results) {
    const data = resObj.data;

    if (resObj.type === 'playlists') {
      const items = [];
      findAllKeys(data, 'musicResponsiveListItemRenderer', items);
      findAllKeys(data, 'musicTwoRowItemRenderer', items);
      findAllKeys(data, 'musicCardShelfRenderer', items);

      const seen = new Set();
      for (const item of items) {
        const browseId = item?.navigationEndpoint?.browseEndpoint?.browseId
          || item?.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId
          || '';
        if (!browseId || seen.has(browseId)) continue;
        seen.add(browseId);

        let title = '';
        let subtitle = '';
        let thumbs = [];

        if (item.flexColumns) {
          title = getRunsText(item.flexColumns[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs);
          subtitle = getRunsText(item.flexColumns[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs);
          thumbs = item.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
        } else if (item.title?.runs) {
          title = getRunsText(item.title.runs);
          subtitle = getRunsText(item.subtitle?.runs);
          thumbs = item.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails
            || item.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails
            || [];
        } else {
          continue;
        }

        const cover = toHdThumbnailUrl(thumbs.length ? thumbs[thumbs.length - 1].url : '');
        const albumMatch = subtitle.match(/^(Album|Single|EP)\s*[•]\s*(.+?)\s*[•]\s*(\d{4})/i);
        if (albumMatch) {
          albums.push({ id: browseId, title, artist: albumMatch[2].trim(), albumType: albumMatch[1], year: albumMatch[3], cover });
        } else if (subtitle.toLowerCase().includes('playlist')) {
          playlists.push({ id: browseId, title, artist: subtitle, cover });
        }
      }
    } else if (resObj.type === 'artists') {
      const items = [];
      findAllKeys(data, 'musicResponsiveListItemRenderer', items);
      findAllKeys(data, 'musicTwoRowItemRenderer', items);
      findAllKeys(data, 'musicCardShelfRenderer', items);

      const seen = new Set();
      for (const item of items) {
        const browseId = item?.navigationEndpoint?.browseEndpoint?.browseId
          || item?.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId
          || '';
        if (!browseId || seen.has(browseId)) continue;
        seen.add(browseId);

        let title = '';
        let subtitle = '';
        let thumbs = [];

        if (item.flexColumns) {
          title = getRunsText(item.flexColumns[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs);
          subtitle = getRunsText(item.flexColumns[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs);
          thumbs = item.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
        } else if (item.title?.runs) {
          title = getRunsText(item.title.runs);
          subtitle = getRunsText(item.subtitle?.runs);
          thumbs = item.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails
            || item.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails
            || [];
        } else {
          continue;
        }

        const subLower = subtitle.toLowerCase();
        if (
          subLower.includes('artist') ||
          subLower.includes('monthly audience') ||
          subLower.includes('pendengar') ||
          subLower.includes('audiens') ||
          subLower.includes('subscriber')
        ) {
          const cover = toHdThumbnailUrl(thumbs.length ? thumbs[thumbs.length - 1].url : '');
          artists.push({ id: browseId, title, artist: subtitle, cover });
        }
      }

      const qLower = query.toLowerCase();
      artists.sort((a, b) => {
        const aExact = a.title.toLowerCase().trim() === qLower;
        const bExact = b.title.toLowerCase().trim() === qLower;
        const aAud = a.artist.includes('audiens') || a.artist.includes('jt');
        const bAud = b.artist.includes('audiens') || b.artist.includes('jt');
        if (aExact && aAud && (!bExact || !bAud)) return -1;
        if (bExact && bAud && (!aExact || !aAud)) return 1;
        if (aExact && !bExact) return -1;
        if (bExact && !aExact) return 1;
        if (aAud && !bAud) return -1;
        if (bAud && !aAud) return 1;
        return 0;
      });
    } else if (resObj.type === 'songs') {
      const seenSongs = new Set();
      const tabs = data?.contents?.tabbedSearchResultsRenderer?.tabs || [];
      for (const tab of tabs) {
        const sections = tab?.tabRenderer?.content?.sectionListRenderer?.contents || [];
        for (const section of sections) {
          const items = section?.musicShelfRenderer?.contents || section?.itemSectionRenderer?.contents || [];
          for (const item of items) {
            const renderer = item?.musicResponsiveListItemRenderer;
            if (!renderer) continue;

            const videoId = renderer?.playlistItemData?.videoId || '';
            if (!videoId || seenSongs.has(videoId)) continue;

            const cols = renderer.flexColumns || [];
            const title = getRunsText(cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs);
            const subRuns = cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
            if (subRuns[0]?.text === 'Video') continue;

            let artist = '';
            let artistId = '';
            let album = '';
            let albumId = '';
            let duration = '';

            for (const run of subRuns) {
              const text = run.text || '';
              const browseId = run?.navigationEndpoint?.browseEndpoint?.browseId || '';
              if (browseId.startsWith('UC')) {
                artist = text;
                artistId = browseId;
              } else if (browseId.startsWith('MPRE')) {
                album = text;
                albumId = browseId;
              }
            }

            const accLabel = cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.accessibility?.accessibilityData?.label || '';
            const durMatch = accLabel.match(/(\d+)\s*(?:menit|min)\s*(?:(\d+)\s*(?:detik|det))?/);
            if (durMatch) {
              duration = `${durMatch[1]}:${(durMatch[2] || '00').padStart(2, '0')}`;
            } else {
              const colonMatch = getRunsText(subRuns).match(/(\d+:\d{2})/);
              if (colonMatch) duration = colonMatch[1];
            }

            const thumbs = renderer?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
            const thumbnail = toHdThumbnailUrl(thumbs.length ? thumbs[thumbs.length - 1].url : '', videoId);
            seenSongs.add(videoId);

            songs.push({
              title: title || 'Unknown Track',
              videoId,
              thumbnail,
              url: `https://music.youtube.com/watch?v=${videoId}`,
              artist: artist || subRuns[0]?.text || 'Unknown Artist',
              artistId,
              album,
              albumId,
              duration
            });
          }
        }
      }
    }
  }

  return {
    query,
    totalSongs: songs.length,
    songs: songs.slice(0, 25),
    albums: albums.slice(0, 12),
    playlists: playlists.slice(0, 12),
    artists: artists.slice(0, 10)
  };
}

// --- detail album atau playlist beserta daftar lagunya ---
export async function getMusicAlbumOrPlaylist(rawId) {
  const id = String(rawId || '').trim();
  if (!id) throw new Error('Parameter id wajib diisi.');

  let browseId = id;
  if (!browseId.startsWith('VL') && browseId.startsWith('PL')) {
    browseId = `VL${browseId}`;
  }

  const isPlaylist = browseId.startsWith('VL');
  const clientName = isPlaylist ? 'WEB' : 'WEB_REMIX';
  const hostname = isPlaylist ? 'youtubei.googleapis.com' : 'music.youtube.com';

  const res = await fetchJsonWithTimeout(
    `https://${hostname}/youtubei/v1/browse?key=${YTMUSIC_API_KEY}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 Chrome/131.0.0.0',
        Origin: 'https://music.youtube.com'
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName,
            clientVersion: isPlaylist ? '2.20240726.00.00' : '1.20240101.00.00',
            hl: 'en',
            gl: 'ID'
          }
        },
        browseId
      })
    },
    14000
  );

  const data = res.data || {};
  let title = 'Unknown';
  let description = '';
  let thumbnails = [];
  const songs = [];

  if (isPlaylist) {
    const sidebars = [];
    findAllKeys(data, 'playlistSidebarPrimaryInfoRenderer', sidebars);
    if (sidebars.length > 0) {
      title = sidebars[0].title?.runs?.[0]?.text || sidebars[0].title?.simpleText || 'Playlist';
      description = getRunsText(sidebars[0].description?.runs);
      const thumbs = sidebars[0].thumbnailRenderer?.playlistVideoThumbnailRenderer?.thumbnail?.thumbnails
        || sidebars[0].thumbnailRenderer?.playlistCustomThumbnailRenderer?.thumbnail?.thumbnails
        || data?.microformat?.microformatDataRenderer?.thumbnail?.thumbnails
        || [];
      if (thumbs.length > 0) {
        thumbnails = [{ url: thumbs[thumbs.length - 1].url.split('?')[0] }];
      }
    }

    const lockups = [];
    findAllKeys(data, 'lockupViewModel', lockups);
    const seenIds = new Set();

    for (const lock of lockups) {
      const videoId = lock.contentId || '';
      if (!videoId || seenIds.has(videoId)) continue;
      seenIds.add(videoId);

      const songTitle = lock.metadata?.lockupMetadataViewModel?.title?.content || 'Unknown';
      const rows = lock.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows || [];
      const artist = rows[0]?.metadataParts?.[0]?.text?.content || 'Unknown Artist';

      let duration = '';
      const badges = lock.contentImage?.thumbnailViewModel?.overlays?.[0]?.thumbnailBottomOverlayViewModel?.badges || [];
      if (badges[0]?.thumbnailBadgeViewModel?.text) {
        duration = badges[0].thumbnailBadgeViewModel.text;
      }

      const sources = lock.contentImage?.thumbnailViewModel?.image?.sources || [];
      const songThumbs = transformThumbnailsList(sources.map((s) => ({ url: s.url })), videoId);

      songs.push({
        videoId,
        title: songTitle,
        artist,
        artistId: '',
        duration,
        thumbnail: songThumbs[songThumbs.length - 1]?.url || toHdThumbnailUrl('', videoId),
        thumbnails: songThumbs
      });
    }
  } else {
    title = data?.microformat?.microformatDataRenderer?.title || 'Unknown Album';
    description = data?.microformat?.microformatDataRenderer?.description || '';
    thumbnails = data?.microformat?.microformatDataRenderer?.thumbnail?.thumbnails || [];

    const header = data?.header?.musicDetailHeaderRenderer || {};
    const headerThumbs = header.thumbnail?.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails
      || header.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails
      || [];
    if (thumbnails.length === 0 && headerThumbs.length > 0) {
      thumbnails = headerThumbs;
    }

    const items = data?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents?.sectionListRenderer?.contents?.[0]?.musicPlaylistShelfRenderer?.contents
      || data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]?.musicPlaylistShelfRenderer?.contents
      || data?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents?.sectionListRenderer?.contents?.[0]?.musicShelfRenderer?.contents
      || data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]?.musicShelfRenderer?.contents
      || [];

    let albumArtist = getRunsText(header.subtitle?.runs);
    if (albumArtist.includes(' • ')) {
      albumArtist = albumArtist.split(' • ').find((part) => !/^(Album|Single|EP|Playlist|\d{4})$/i.test(part.trim())) || albumArtist;
    }

    for (const item of items) {
      const renderer = item?.musicResponsiveListItemRenderer;
      if (!renderer) continue;
      const videoId = renderer.playlistItemData?.videoId
        || renderer.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.navigationEndpoint?.watchEndpoint?.videoId
        || '';
      if (!videoId) continue;

      const songTitle = getRunsText(renderer.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs);
      const artistRuns = renderer.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
      const artist = getRunsText(artistRuns) || albumArtist || 'Unknown Artist';
      const artistId = artistRuns[0]?.navigationEndpoint?.browseEndpoint?.browseId || '';
      const duration = getRunsText(renderer.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text?.runs);
      const songThumbs = transformThumbnailsList(renderer.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [], videoId);

      songs.push({
        videoId,
        title: songTitle || 'Unknown Track',
        artist,
        artistId,
        duration,
        thumbnail: songThumbs[songThumbs.length - 1]?.url || toHdThumbnailUrl('', videoId),
        thumbnails: songThumbs
      });
    }
  }

  thumbnails = transformThumbnailsList(thumbnails);
  if (thumbnails.length === 0 && songs.length > 0) {
    thumbnails = songs[0].thumbnails || [];
  }

  return {
    id,
    title,
    description,
    cover: thumbnails[thumbnails.length - 1]?.url || '',
    thumbnails,
    songs
  };
}

// --- profil artis lengkap: topSongs, topAlbums, topSingles, playlists, similarArtists ---
export async function getMusicArtistProfile(rawArtistId) {
  const artistId = String(rawArtistId || '').trim();
  if (!artistId) throw new Error('Parameter id artis wajib diisi.');

  const res = await fetchJsonWithTimeout(
    `https://music.youtube.com/youtubei/v1/browse?key=${YTMUSIC_API_KEY}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 Chrome/124.0.0.0',
        Origin: 'https://music.youtube.com'
      },
      body: JSON.stringify({
        context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20240101.00.00', hl: 'en', gl: 'ID' } },
        browseId: artistId
      })
    },
    14000
  );

  const data = res.data || {};
  const header = data?.header?.musicImmersiveHeaderRenderer || data?.header?.musicVisualHeaderRenderer || {};
  const name = getRunsText(header.title?.runs) || 'Unknown Artist';
  const thumbnails = transformThumbnailsList(header.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || []);

  const topSongs = [];
  const topAlbums = [];
  const topSingles = [];
  const topVideos = [];
  const playlists = [];
  const featuredOn = [];
  const similarArtists = [];

  const tabs = data?.contents?.singleColumnBrowseResultsRenderer?.tabs || [];
  for (const tab of tabs) {
    const sections = tab?.tabRenderer?.content?.sectionListRenderer?.contents || [];
    for (const sec of sections) {
      if (sec.musicShelfRenderer) {
        for (const item of sec.musicShelfRenderer.contents || []) {
          const renderer = item?.musicResponsiveListItemRenderer;
          if (!renderer) continue;
          const videoId = renderer.playlistItemData?.videoId || '';
          if (!videoId) continue;
          const songThumbs = transformThumbnailsList(renderer.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [], videoId);
          topSongs.push({
            videoId,
            title: getRunsText(renderer.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs),
            artist: getRunsText(renderer.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs) || name,
            artistId,
            thumbnail: songThumbs[songThumbs.length - 1]?.url || toHdThumbnailUrl('', videoId),
            thumbnails: songThumbs
          });
        }
      }

      if (sec.musicCarouselShelfRenderer) {
        const carousel = sec.musicCarouselShelfRenderer;
        const headerTitle = getRunsText(carousel.header?.musicCarouselShelfBasicHeaderRenderer?.title?.runs);
        for (const item of carousel.contents || []) {
          const twoRow = item?.musicTwoRowItemRenderer;
          if (!twoRow) continue;
          const vId = twoRow.navigationEndpoint?.watchEndpoint?.videoId || '';
          const itemThumbs = transformThumbnailsList(twoRow.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails || [], vId);
          const parsed = {
            name: getRunsText(twoRow.title?.runs),
            artist: getRunsText(twoRow.subtitle?.runs),
            browseId: twoRow.navigationEndpoint?.browseEndpoint?.browseId
              || twoRow.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId
              || '',
            cover: itemThumbs[itemThumbs.length - 1]?.url || '',
            thumbnails: itemThumbs
          };

          if (/album/i.test(headerTitle)) topAlbums.push(parsed);
          else if (/singles|ep/i.test(headerTitle)) topSingles.push(parsed);
          else if (/video/i.test(headerTitle)) {
            parsed.videoId = vId;
            topVideos.push(parsed);
          } else if (/playlist/i.test(headerTitle)) playlists.push(parsed);
          else if (/featured/i.test(headerTitle)) featuredOn.push(parsed);
          else if (/similar|fans/i.test(headerTitle)) similarArtists.push(parsed);
        }
      }
    }
  }

  return {
    artistId,
    name,
    cover: thumbnails[thumbnails.length - 1]?.url || '',
    thumbnails,
    topSongs,
    topAlbums,
    topSingles,
    topVideos,
    playlists,
    featuredOn,
    similarArtists
  };
}

// --- ekstraktor audio youtube 128kbps paralel antar 3 cdn savetube dengan cache 90 menit ---
export async function extractYoutubeAudioStream(rawUrlOrId) {
  const videoId = extractYoutubeVideoId(rawUrlOrId);
  if (!videoId) return null;

  const cached = audioStreamCache.get(videoId);
  if (cached && cached.expireAt > Date.now()) {
    return cached.data;
  }

  const fullUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const raceController = new AbortController();

  async function trySaveTubeCdn(cdnHost) {
    const commonHeaders = {
      'content-type': 'application/json',
      origin: 'https://yt.savetube.me',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36'
    };

    const infoRes = await fetchJsonWithTimeout(
      `https://${cdnHost}/v2/info`,
      {
        method: 'POST',
        headers: commonHeaders,
        body: JSON.stringify({ url: fullUrl }),
        signal: raceController.signal
      },
      9500
    );

    const encryptedData = infoRes.data?.data;
    if (!encryptedData) throw new Error(`No encrypted info from ${cdnHost}`);

    const encryptedBuf = Buffer.from(encryptedData, 'base64');
    const decipher = crypto.createDecipheriv('aes-128-cbc', SAVETUBE_AES_KEY, encryptedBuf.subarray(0, 16));
    const decrypted = JSON.parse(Buffer.concat([decipher.update(encryptedBuf.subarray(16)), decipher.final()]).toString('utf8'));

    const dlRes = await fetchJsonWithTimeout(
      `https://${cdnHost}/download`,
      {
        method: 'POST',
        headers: commonHeaders,
        body: JSON.stringify({
          id: videoId,
          downloadType: 'audio',
          quality: '128',
          key: decrypted.key
        }),
        signal: raceController.signal
      },
      9500
    );

    const audioUrl = dlRes.data?.data?.downloadUrl || dlRes.data?.downloadUrl;
    if (!audioUrl) throw new Error(`No audio URL from ${cdnHost}`);

    const totalSec = Number(decrypted.duration || 0);
    const durationLabel = totalSec > 0
      ? `${Math.floor(totalSec / 60)}:${String(Math.floor(totalSec % 60)).padStart(2, '0')}`
      : '';

    return {
      videoId,
      title: decrypted.title || '',
      durationSeconds: totalSec,
      duration: durationLabel,
      audio: audioUrl,
      cdn: cdnHost
    };
  }

  try {
    const winner = await Promise.any(SAVETUBE_CDNS.map((cdnHost) => trySaveTubeCdn(cdnHost)));
    raceController.abort();
    audioStreamCache.set(videoId, { data: winner, expireAt: Date.now() + AUDIO_CACHE_TTL_MS });
    return winner;
  } catch {
    return null;
  }
}

// --- deteksi bahasa sumber dan terjemahan lirik batch ke bahasa indonesia ---
function detectSourceLanguage(text) {
  if (!text) return 'en';
  if (/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(text)) return 'ja';
  if (/[\uac00-\ud7af\u1100-\u11ff]/.test(text)) return 'ko';
  if (/[\u0600-\u06ff]/.test(text)) return 'ar';
  if (/[\u0400-\u04ff]/.test(text)) return 'ru';
  if (/[\u0e00-\u0e7f]/.test(text)) return 'th';
  return 'en';
}

export async function translateMusicText(rawText, targetLang = 'id') {
  const clean = String(rawText || '').trim();
  if (!clean || clean === '• • •' || clean === '...') return '';

  const cacheKey = `${clean}_${targetLang}`;
  if (translationTextCache.has(cacheKey)) {
    return translationTextCache.get(cacheKey);
  }

  const srcLang = detectSourceLanguage(clean);

  try {
    const gtxUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(clean)}`;
    const res = await fetchJsonWithTimeout(gtxUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 3500);
    if (Array.isArray(res.data?.[0])) {
      const translated = res.data[0].map((part) => part?.[0] || '').join('').trim();
      if (translated) {
        translationTextCache.set(cacheKey, translated);
        return translated;
      }
    }
  } catch {
    // --- lanjut ke fallback mymemory ---
  }

  try {
    const mmUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean)}&langpair=${srcLang}|${encodeURIComponent(targetLang)}`;
    const res = await fetchJsonWithTimeout(mmUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 3500);
    const trans = String(res.data?.responseData?.translatedText || '').trim();
    if (trans && !trans.includes('INVALID SOURCE LANGUAGE') && !trans.includes('MYMEMORY WARNING') && trans.toLowerCase() !== clean.toLowerCase()) {
      const decoded = trans.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
      translationTextCache.set(cacheKey, decoded);
      return decoded;
    }
  } catch {
    // --- lanjut ke fallback lingva ---
  }

  try {
    const lingvaUrl = `https://lingva.ml/api/v1/${srcLang}/${encodeURIComponent(targetLang)}/${encodeURIComponent(clean)}`;
    const res = await fetchJsonWithTimeout(lingvaUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 3000);
    const trans = String(res.data?.translation || '').trim();
    if (trans && trans.toLowerCase() !== clean.toLowerCase()) {
      translationTextCache.set(cacheKey, trans);
      return trans;
    }
  } catch {
    // --- kembalikan string kosong jika seluruh mesin terjemahan gagal ---
  }

  return '';
}

export async function translateMusicLines(lines, targetLang = 'id') {
  if (!Array.isArray(lines) || lines.length === 0) return lines || [];
  const rawTexts = lines.map((line) => (typeof line === 'string' ? line : (line?.text || '')));

  const batchSize = 25;
  const allTranslated = [];
  let isBatchOk = true;

  for (let idx = 0; idx < rawTexts.length; idx += batchSize) {
    const chunk = rawTexts.slice(idx, idx + batchSize);
    try {
      const gtxUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(chunk.join('\n'))}`;
      const res = await fetchJsonWithTimeout(gtxUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 4500);
      if (Array.isArray(res.data?.[0])) {
        const joinedOut = res.data[0].map((part) => part?.[0] || '').join('');
        const splitOut = joinedOut.split('\n');
        if (splitOut.length === chunk.length) {
          allTranslated.push(...splitOut.map((s) => s.trim()));
          continue;
        }
      }
      isBatchOk = false;
      break;
    } catch {
      isBatchOk = false;
      break;
    }
  }

  if (isBatchOk && allTranslated.length === lines.length) {
    return lines.map((line, i) => {
      const orig = typeof line === 'string' ? line : (line?.text || '');
      let trans = allTranslated[i] || '';
      if (trans.toLowerCase() === orig.trim().toLowerCase()) trans = '';
      return typeof line === 'string' ? { text: line, translation: trans } : { ...line, translation: trans };
    });
  }

  const fallbackResults = [];
  for (let idx = 0; idx < lines.length; idx += 6) {
    const chunk = lines.slice(idx, idx + 6);
    const doneChunk = await Promise.all(
      chunk.map(async (line) => {
        const orig = typeof line === 'string' ? line : (line?.text || '');
        const trans = orig && orig !== '• • •' ? await translateMusicText(orig, targetLang) : '';
        return typeof line === 'string' ? { text: line, translation: trans } : { ...line, translation: trans };
      })
    );
    fallbackResults.push(...doneChunk);
  }
  return fallbackResults;
}

// --- parser lirik lrc, subtitle youtube, dan transkripsi assemblyai on-demand ---
function parseSyncedLrcLines(rawLrc) {
  if (!rawLrc) return [];
  const lines = [];
  const pattern = /\[(\d{2,}):(\d{2})(?:\.(\d{2,3}))?\]\s*(.*)/;
  for (const row of String(rawLrc).split('\n')) {
    const match = row.trim().match(pattern);
    if (!match) continue;
    const ms = match[3] ? (match[3].length === 3 ? parseInt(match[3], 10) / 1000 : parseInt(match[3], 10) / 100) : 0;
    const sec = Math.round((parseInt(match[1], 10) * 60 + parseInt(match[2], 10) + ms) * 100) / 100;
    lines.push({ time: sec, text: match[4].trim() || '• • •' });
  }
  return lines;
}

function cleanTrackTitleForLrc(rawTitle) {
  return String(rawTitle || '')
    .replace(/(\(.*?(official|lyric|video|audio|mv|visualizer).*?\)|\[.*?(official|lyric|video|audio|mv|visualizer).*?\]|-.*?(official|lyric|video|audio|mv|visualizer).*?|Official\s*Music\s*Video|Official\s*Video|Official\s*Audio|Lyric\s*Video|Full\s*Audio)/gi, '')
    .replace(/f(ea)?t\..*/gi, '')
    .replace(/[-_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseYoutubeXmlSubtitles(subXml) {
  const synced = [];
  const regex = /<text\s+start="([^"]+)"(?:\s+dur="([^"]+)")?[^>]*>([\s\S]*?)<\/text>/gi;
  let match;
  while ((match = regex.exec(String(subXml || ''))) !== null) {
    const startSec = Math.round((parseFloat(match[1]) || 0) * 100) / 100;
    const text = match[3]
      .replace(/&amp;/g, '&')
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/<[^>]+>/g, '')
      .replace(/\n/g, ' ')
      .trim();
    if (text) synced.push({ time: startSec, text });
  }
  return synced;
}

function groupAssemblyAiWords(words) {
  if (!Array.isArray(words) || words.length === 0) return [];
  const lines = [];
  let bucket = [];
  let lineStartMs = words[0].start || 0;

  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (bucket.length === 0) lineStartMs = w.start || 0;
    bucket.push(w.text);

    const nextW = i < words.length - 1 ? words[i + 1] : null;
    const pauseMs = nextW ? ((nextW.start || 0) - (w.end || 0)) : 0;

    if (!nextW || bucket.length >= 7 || pauseMs > 800 || /[.?!,]$/.test(w.text)) {
      lines.push({
        time: Math.round((lineStartMs / 1000) * 100) / 100,
        text: bucket.join(' ')
      });
      bucket = [];
    }
  }
  return lines;
}

async function transcribeYoutubeLyricsOnDemand(videoId) {
  // --- tahap 1: coba ambil subtitle caption langsung dari youtube ---
  try {
    const pageRes = await fetchJsonWithTimeout(
      `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      { headers: { 'User-Agent': 'Mozilla/5.0 Chrome/124.0.0.0', 'Accept-Language': 'id-ID,en-US;q=0.9' } },
      8000
    );
    const htmlStr = typeof pageRes.data === 'string' ? pageRes.data : '';
    const capMatch = htmlStr.match(/"captionTracks"\s*:\s*(\[[^\]]*\])/);
    if (capMatch) {
      const captions = JSON.parse(capMatch[1]);
      const chosenCap = captions.find((c) => c.languageCode === 'id' || c.languageCode === 'en') || captions[0];
      if (chosenCap?.baseUrl) {
        const subRes = await fetchJsonWithTimeout(chosenCap.baseUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 8000);
        const synced = parseYoutubeXmlSubtitles(subRes.data);
        if (synced.length > 0) {
          return { source: 'subtitle', lyrics: { type: 'synced', lines: synced } };
        }
      }
    }
  } catch {
    // --- lanjut ke transkripsi audio assemblyai ---
  }

  // --- tahap 2: unduh audio ke buffer memori lalu kirim langsung ke assemblyai tanpa file sementara ---
  if (!ASSEMBLYAI_API_KEY) return null;
  const audioInfo = await extractYoutubeAudioStream(videoId);
  if (!audioInfo?.audio) return null;

  const audioResp = await fetch(audioInfo.audio);
  if (!audioResp.ok) return null;
  const audioBuffer = Buffer.from(await audioResp.arrayBuffer());

  const uploadResp = await fetch('https://api.assemblyai.com/v2/upload', {
    method: 'POST',
    headers: { Authorization: ASSEMBLYAI_API_KEY, 'Content-Type': 'application/octet-stream' },
    body: new Uint8Array(audioBuffer)
  });
  const uploadJson = await uploadResp.json().catch(() => ({}));
  if (!uploadJson.upload_url) return null;

  const createResp = await fetch('https://api.assemblyai.com/v2/transcript', {
    method: 'POST',
    headers: { Authorization: ASSEMBLYAI_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ audio_url: uploadJson.upload_url })
  });
  const createJson = await createResp.json().catch(() => ({}));
  if (!createJson.id) return null;

  for (let pollIdx = 0; pollIdx < 28; pollIdx += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const pollRes = await fetchJsonWithTimeout(
      `https://api.assemblyai.com/v2/transcript/${encodeURIComponent(createJson.id)}`,
      { headers: { Authorization: ASSEMBLYAI_API_KEY } },
      8000
    );
    if (pollRes.data?.status === 'completed') {
      const synced = groupAssemblyAiWords(pollRes.data.words || []);
      if (synced.length > 0) {
        return { source: 'assemblyai', lyrics: { type: 'synced', lines: synced } };
      }
      if (pollRes.data.text) {
        const plainLines = String(pollRes.data.text)
          .split('. ')
          .map((t) => ({ time: -1, text: t.trim() }))
          .filter((item) => item.text);
        return { source: 'assemblyai', lyrics: { type: 'plain', lines: plainLines } };
      }
      return null;
    }
    if (pollRes.data?.status === 'error') return null;
  }

  return null;
}

// --- ambil lirik lagu dari lrclib dan opsional transkripsi ai on-demand beserta terjemahan id ---
export async function getMusicLyrics(rawVideoId, { title = '', artist = '', allowTranscribe = false } = {}) {
  const videoId = extractYoutubeVideoId(rawVideoId);
  if (!videoId) throw new Error('Parameter id video tidak valid.');

  let resolvedTitle = String(title || '').trim();
  let resolvedArtist = String(artist || '').trim();

  if (!resolvedTitle || !resolvedArtist) {
    try {
      const oembed = await fetchJsonWithTimeout(
        `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&format=json`,
        { headers: { 'User-Agent': 'Mozilla/5.0' } },
        3500
      );
      if (oembed.data?.title) {
        if (!resolvedTitle) resolvedTitle = oembed.data.title;
        if (!resolvedArtist) resolvedArtist = oembed.data.author_name || '';
      }
    } catch {
      // --- abaikan jika oembed timeout ---
    }
  }

  let cleanTitle = cleanTrackTitleForLrc(resolvedTitle);
  let cleanArtist = resolvedArtist.replace(/- Topic/gi, '').replace(/\s+/g, ' ').trim();

  if (cleanTitle.includes(' - ')) {
    const parts = cleanTitle.split(' - ');
    if (parts.length >= 2) {
      if (!cleanArtist || cleanArtist.toLowerCase() === 'unknown') {
        cleanArtist = parts[0].trim();
      }
      cleanTitle = parts.slice(1).join(' - ').trim();
    }
  }

  let source = 'none';
  let lyrics = { type: 'none', lines: [] };

  const searchQueries = [];
  if (cleanTitle && cleanArtist) searchQueries.push(`${cleanTitle} ${cleanArtist}`);
  if (cleanTitle) searchQueries.push(cleanTitle);

  for (const sq of searchQueries) {
    if (lyrics.lines.length > 0) break;
    try {
      const lrcRes = await fetchJsonWithTimeout(
        `https://lrclib.net/api/search?q=${encodeURIComponent(sq)}`,
        { headers: { 'User-Agent': 'Mozilla/5.0 Chrome/124.0.0.0' } },
        5000
      );
      if (Array.isArray(lrcRes.data) && lrcRes.data.length > 0) {
        const picked = lrcRes.data.find((x) => x.syncedLyrics) || lrcRes.data.find((x) => x.plainLyrics) || lrcRes.data[0];
        if (picked?.syncedLyrics) {
          lyrics = { type: 'synced', lines: parseSyncedLrcLines(picked.syncedLyrics) };
          source = 'lrclib';
        } else if (picked?.plainLyrics) {
          const plainLines = String(picked.plainLyrics)
            .split('\n')
            .map((t) => t.trim())
            .filter(Boolean)
            .map((t) => ({ time: -1, text: t }));
          lyrics = { type: 'plain', lines: plainLines };
          source = 'lrclib';
        }
      }
    } catch {
      // --- lanjut ke query berikutnya ---
    }
  }

  if (lyrics.lines.length === 0 && allowTranscribe) {
    const transcribed = await transcribeYoutubeLyricsOnDemand(videoId).catch(() => null);
    if (transcribed?.lyrics?.lines?.length > 0) {
      lyrics = transcribed.lyrics;
      source = transcribed.source;
    }
  }

  if (lyrics.lines.length > 0) {
    try {
      const transPromise = translateMusicLines(lyrics.lines, 'id');
      const timeoutPromise = new Promise((resolve) => setTimeout(() => resolve(lyrics.lines), 4000));
      lyrics.lines = await Promise.race([transPromise, timeoutPromise]);
    } catch {
      // --- pertahankan lirik asli jika terjemahan gagal ---
    }
  }

  return {
    videoId,
    title: resolvedTitle || cleanTitle,
    artist: resolvedArtist || cleanArtist,
    source,
    lyrics
  };
}









  // --- proteksi ketat /music-player.js setara /app-core.js ---
  app.get('/music-player.js', (request, response) => {
    const userAgent = String(request.headers['user-agent'] || '').trim();
    const secFetchDest = String(request.headers['sec-fetch-dest'] || '').toLowerCase();
    const secFetchSite = String(request.headers['sec-fetch-site'] || '').toLowerCase();
    const refererHeader = String(request.headers.referer || '').toLowerCase();
    const automatedUaRegex = /(axios|curl|wget|node-fetch|undici|got\/|python|requests|httpx|aiohttp|postman|insomnia|httpie|scrapy|okhttp|go-http-client|java\/|libwww|headless|puppeteer|playwright|phantomjs)/i;

    const isAutomatedClient = !userAgent || automatedUaRegex.test(userAgent) || !userAgent.includes('Mozilla/');
    const isValidScriptRequest = secFetchDest === 'script' && secFetchSite === 'same-origin';
    const isAllowedReferer = refererHeader.includes('/dashboard') || refererHeader.includes('/chat');
    const sessionUser = getSessionUserFromCookieHeader(request.headers.cookie);

    if (isAutomatedClient || !isValidScriptRequest || !isAllowedReferer || !sessionUser) {
      return response.status(403).type('text/plain').send('403 Forbidden');
    }

    response.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    response.setHeader('Pragma', 'no-cache');
    response.setHeader('Expires', '0');
    return response.sendFile(path.join(PUBLIC_ROOT_DIR, 'music-player.js'));
  });

  // --- endpoint api musik terpadu xu core (pencarian, suggest, album, artist, play, proxy stream, lyrics, translate) ---
  app.get('/api/music/search', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const result = await searchMusicCatalog(request.query?.query || request.query?.q, request.query?.type || 'all');
      return response.status(200).json({ status: true, result });
    } catch (err) {
      return response.status(400).json({ status: false, message: err.message });
    }
  });

  app.get('/api/music/suggest', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const suggestions = await getMusicSuggestions(request.query?.q || request.query?.query);
      return response.status(200).json({ status: true, suggestions });
    } catch (err) {
      return response.status(500).json({ status: false, message: err.message });
    }
  });

  app.get('/api/music/album', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const result = await getMusicAlbumOrPlaylist(request.query?.id);
      return response.status(200).json({ status: true, result });
    } catch (err) {
      return response.status(400).json({ status: false, message: err.message });
    }
  });

  app.get('/api/music/artist', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const result = await getMusicArtistProfile(request.query?.id);
      return response.status(200).json({ status: true, result });
    } catch (err) {
      return response.status(400).json({ status: false, message: err.message });
    }
  });

  app.post('/api/music/play', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const rawTarget = String(request.body?.query || request.body?.url || request.body?.id || '').trim();
      if (!rawTarget) {
        return response.status(400).json({ status: false, message: 'Parameter id atau query wajib diisi.' });
      }
      const audioData = await extractYoutubeAudioStream(rawTarget);
      if (!audioData?.audio) {
        return response.status(503).json({ status: false, message: 'Layanan ekstraksi audio sedang sibuk. Coba lagu lain.' });
      }
      return response.status(200).json({
        status: true,
        result: {
          videoId: audioData.videoId,
          title: audioData.title,
          duration: audioData.duration,
          streamUrl: `/api/music/stream?id=${encodeURIComponent(audioData.videoId)}`,
          directAudioUrl: audioData.audio
        }
      });
    } catch (err) {
      return response.status(500).json({ status: false, message: err.message });
    }
  });

  // --- proxy audio dengan dukungan header range http 206 agar durasi mulus digeser di semua browser ---
  app.get('/api/music/stream', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const videoId = String(request.query?.id || '').trim();
      const audioData = await extractYoutubeAudioStream(videoId);
      if (!audioData?.audio) {
        return response.status(404).end();
      }

      const upstreamHeaders = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36'
      };
      if (request.headers.range) {
        upstreamHeaders.Range = request.headers.range;
      }

      const upstreamRes = await fetch(audioData.audio, { headers: upstreamHeaders });
      if (!upstreamRes.ok && upstreamRes.status !== 206) {
        return response.status(502).end();
      }

      response.status(upstreamRes.status);
      response.setHeader('Content-Type', upstreamRes.headers.get('content-type') || 'audio/mpeg');
      response.setHeader('Accept-Ranges', 'bytes');
      const contentLen = upstreamRes.headers.get('content-length');
      const contentRange = upstreamRes.headers.get('content-range');
      if (contentLen) response.setHeader('Content-Length', contentLen);
      if (contentRange) response.setHeader('Content-Range', contentRange);

      if (upstreamRes.body) {
        const nodeStream = Readable.fromWeb(upstreamRes.body);
        nodeStream.on('error', () => response.end());
        nodeStream.pipe(response);
      } else {
        response.end();
      }
    } catch {
      if (!response.headersSent) response.status(500).end();
    }
  });

  app.get('/api/music/lyrics', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const allowTranscribe = request.query?.transcribe === '1' || request.query?.transcribe === 'true';
      const result = await getMusicLyrics(request.query?.id, {
        title: request.query?.title || '',
        artist: request.query?.artist || '',
        allowTranscribe
      });
      return response.status(200).json({ status: true, result });
    } catch (err) {
      return response.status(400).json({ status: false, message: err.message });
    }
  });

  app.post('/api/music/translate', requireAuthenticatedUserApi, async (request, response) => {
    try {
      const targetLang = String(request.body?.targetLang || 'id').trim();
      if (Array.isArray(request.body?.lines)) {
        const lines = await translateMusicLines(request.body.lines, targetLang);
        return response.status(200).json({ status: true, result: { lines } });
      }
      const translated = await translateMusicText(request.body?.text || '', targetLang);
      return response.status(200).json({ status: true, result: { translated } });
    } catch (err) {
      return response.status(500).json({ status: false, message: err.message });
    }
  });
