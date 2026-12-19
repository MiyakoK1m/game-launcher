'use strict';
const fs = require('fs');
const path = require('path');

// Public OAuth client of the Epic Games Launcher (same one used by Legendary / Heroic).
const CLIENT_ID = '34a02cf8f4414e29b15921876da36f9a';
const CLIENT_SECRET = 'daafbccc737745039dffe53d94fc76cf';
const BASIC = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
const OAUTH = 'https://account-public-service-prod03.ol.epicgames.com/account/api/oauth/token';
const LIBRARY = 'https://library-service.live.use1a.on.epicgames.com/library/api/public/items';
const CATALOG = 'https://catalog-public-service-prod06.ol.epicgames.com/catalog/api/shared/namespace';

const LOGIN_URL =
  'https://www.epicgames.com/id/login?redirectUrl=' +
  encodeURIComponent(`https://www.epicgames.com/id/api/redirect?clientId=${CLIENT_ID}&responseType=code`);

const MANIFESTS = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');

async function token(params) {
  const res = await fetch(OAUTH, {
    method: 'POST',
    headers: { Authorization: `Basic ${BASIC}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...params, token_type: 'eg1' }).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Epic: ${data.errorMessage || 'ошибка авторизации'} (HTTP ${res.status})`);
  return data;
}

const loginWithCode = (code) => token({ grant_type: 'authorization_code', code });
const refresh = (refreshToken) => token({ grant_type: 'refresh_token', refresh_token: refreshToken });

// encodeURIComponent не трогает ! ' ( ) * ~ — кодируем и их, чтобы ссылка проходила белый список (src/actions.js).
const enc = (s) => encodeURIComponent(String(s)).replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function urls(ns, catalogId, appName) {
  const id = `${enc(ns)}%3A${enc(catalogId)}%3A${enc(appName)}`;
  return {
    launch: { type: 'url', url: `com.epicgames.launcher://apps/${id}?action=launch&silent=true` },
    install: { type: 'url', url: `com.epicgames.launcher://apps/${id}?action=install` },
    store: 'https://store.epicgames.com/library',
  };
}

function scanInstalled() {
  const games = [];
  let files = [];
  try { files = fs.readdirSync(MANIFESTS).filter((f) => f.toLowerCase().endsWith('.item')); } catch { return games; }
  for (const f of files) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(MANIFESTS, f), 'utf8'));
      if (m.bIsIncompleteInstall) continue;
      if (m.MainGameAppName && m.MainGameAppName !== m.AppName) continue; // DLC
      if ((m.AppCategories || []).some((c) => /plugins|engines/i.test(c))) continue;
      games.push({
        platform: 'epic',
        id: m.AppName,
        title: m.DisplayName || m.AppName,
        installed: true,
        owned: true,
        installPath: m.InstallLocation,
        size: Number(m.InstallSize) || null,
        ns: m.CatalogNamespace,
        catalogId: m.CatalogItemId,
        ...urls(m.CatalogNamespace, m.CatalogItemId, m.AppName),
      });
    } catch { /* broken manifest */ }
  }
  return games;
}

function pickImage(images = []) {
  const order = ['DieselGameBoxTall', 'OfferImageTall', 'DieselStoreFrontTall', 'Thumbnail', 'DieselGameBox', 'OfferImageWide'];
  for (const t of order) {
    const img = images.find((i) => i.type === t);
    if (img) return img.url;
  }
  return images[0] ? images[0].url : null;
}

async function fetchLibrary(accessToken) {
  const records = [];
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    const url = `${LIBRARY}?includeMetadata=true${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await fetch(url, { headers: { Authorization: `bearer ${accessToken}` } });
    if (!res.ok) throw new Error(`Epic library: HTTP ${res.status}`);
    const data = await res.json();
    records.push(...(data.records || []));
    cursor = data.responseMetadata && data.responseMetadata.nextCursor;
    if (!cursor) break;
  }
  return records.filter((r) => r.namespace && r.namespace !== 'ue' && r.catalogItemId && r.appName);
}

// catalogCache: { "<ns>:<id>": {title, image, dlc} } — persisted between runs.
async function fillCatalog(accessToken, records, catalogCache) {
  const missing = {};
  for (const r of records) {
    if (!catalogCache[`${r.namespace}:${r.catalogItemId}`]) (missing[r.namespace] = missing[r.namespace] || []).push(r.catalogItemId);
  }
  const jobs = Object.entries(missing);
  const worker = async () => {
    while (jobs.length) {
      const [ns, ids] = jobs.shift();
      for (let i = 0; i < ids.length; i += 40) {
        const chunk = ids.slice(i, i + 40);
        const qs = chunk.map((id) => `id=${encodeURIComponent(id)}`).join('&');
        try {
          const res = await fetch(`${CATALOG}/${encodeURIComponent(ns)}/bulk/items?${qs}&includeDLCDetails=true&includeMainGameDetails=true&country=US&locale=ru`, {
            headers: { Authorization: `bearer ${accessToken}` },
          });
          if (!res.ok) continue;
          const data = await res.json();
          for (const [id, item] of Object.entries(data)) {
            const cats = (item.categories || []).map((c) => c.path);
            catalogCache[`${ns}:${id}`] = {
              title: item.title,
              image: pickImage(item.keyImages),
              dlc: !!item.mainGameItem || cats.some((c) => /addons|digitalextras|plugins|engines/i.test(c)),
            };
          }
        } catch { /* network hiccup: skip */ }
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

async function scan({ auth, catalogCache, saveAuth }) {
  const result = { platform: 'epic', found: fs.existsSync(MANIFESTS), games: scanInstalled(), notes: [] };
  if (!auth || !auth.refresh_token) {
    result.notes.push('Войдите в Epic Games в настройках, чтобы видеть неустановленные игры.');
  } else {
    try {
      const t = await refresh(auth.refresh_token);
      await saveAuth({ refresh_token: t.refresh_token, displayName: t.displayName, account_id: t.account_id });
      const records = await fetchLibrary(t.access_token);
      await fillCatalog(t.access_token, [...records, ...result.games.filter((g) => g.ns).map((g) => ({ namespace: g.ns, catalogItemId: g.catalogId }))], catalogCache);
      for (const r of records) {
        const c = catalogCache[`${r.namespace}:${r.catalogItemId}`];
        if (c && c.dlc) continue;
        result.games.push({
          platform: 'epic',
          id: r.appName,
          title: (c && c.title) || r.appName,
          installed: false,
          owned: true,
          ns: r.namespace,
          catalogId: r.catalogItemId,
          cover: c && c.image,
          ...urls(r.namespace, r.catalogItemId, r.appName),
        });
      }
    } catch (e) {
      result.notes.push(String(e.message || e));
      if (/invalid_grant|refresh/i.test(String(e.message))) await saveAuth(null);
    }
  }
  for (const g of result.games) {
    const c = g.ns && catalogCache[`${g.ns}:${g.catalogId}`];
    if (c && !g.cover) g.cover = c.image;
  }
  return result;
}

module.exports = { scan, loginWithCode, LOGIN_URL, urls };
