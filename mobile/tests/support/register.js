/**
 * JP 29/12 (contrat 29_12_2026/02 §14) — banc d'essai du hors ligne, SANS dépendance ajoutée : `node --test`, les vrais
 * modules TypeScript de `services/offline/` transpilés à la volée (`typescript` et `@babel/*` sont déjà là), et des
 * doublures en mémoire pour ce qui n'existe que sur un téléphone (fichiers, AsyncStorage, réseau). Le « disque » survit
 * à un redémarrage simulé (`boot()`), comme sur l'appareil.
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..', '..');

// ─── Transpilation et alias `@/` ──────────────────────────────────────────────────────────────
for (const ext of ['.ts', '.tsx']) {
  require.extensions[ext] = (module, filename) => {
    const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    });
    module._compile(outputText, filename);
  };
}

// ─── Doublures ────────────────────────────────────────────────────────────────────────────────
/** chemin → texte ; `disk.async` : AsyncStorage. */
const disk = { files: new Map(), async: new Map() };
const net = { connected: true, listeners: new Set() };

const join = (parts) => parts.map((p) => (typeof p === 'string' ? p : p.uri)).join('/');

class File {
  constructor(...parts) {
    this.uri = join(parts);
  }
  get name() {
    return this.uri.split('/').pop();
  }
  get exists() {
    return disk.files.has(this.uri);
  }
  get size() {
    return this.exists ? Buffer.byteLength(disk.files.get(this.uri)) : 0;
  }
  async text() {
    if (!this.exists) throw new Error('ENOENT');
    return disk.files.get(this.uri);
  }
  create() {
    disk.files.set(this.uri, '');
  }
  write(text) {
    disk.files.set(this.uri, text);
  }
  delete() {
    disk.files.delete(this.uri);
  }
  async move(target) {
    disk.files.set(target.uri, disk.files.get(this.uri));
    disk.files.delete(this.uri);
    this.uri = target.uri;
  }
}

class Directory {
  constructor(...parts) {
    this.uri = join(parts);
  }
  get name() {
    return this.uri.split('/').pop();
  }
  get exists() {
    return [...disk.files.keys()].some((k) => k.startsWith(`${this.uri}/`));
  }
  create() {}
  list() {
    const names = new Map();
    for (const k of disk.files.keys()) {
      if (!k.startsWith(`${this.uri}/`)) continue;
      const [head, ...rest] = k.slice(this.uri.length + 1).split('/');
      names.set(head, rest.length > 0);
    }
    return [...names].map(([n, isDir]) => (isDir ? new Directory(this, n) : new File(this, n)));
  }
  delete() {
    for (const k of [...disk.files.keys()]) if (k.startsWith(`${this.uri}/`)) disk.files.delete(k);
  }
}

const AsyncStorage = {
  getItem: async (k) => (disk.async.has(k) ? disk.async.get(k) : null),
  setItem: async (k, v) => void disk.async.set(k, v),
  removeItem: async (k) => void disk.async.delete(k),
  getAllKeys: async () => [...disk.async.keys()],
  multiGet: async (keys) => keys.map((k) => [k, disk.async.get(k) ?? null]),
  multiSet: async (pairs) => pairs.forEach(([k, v]) => disk.async.set(k, v)),
  multiRemove: async (keys) => keys.forEach((k) => disk.async.delete(k)),
};

const NetInfo = {
  addEventListener(l) {
    net.listeners.add(l);
    l({ isConnected: net.connected, isInternetReachable: net.connected });
    return () => net.listeners.delete(l);
  },
  fetch: async () => ({ isConnected: net.connected, isInternetReachable: net.connected }),
};

const STUBS = {
  'react-native': {
    Platform: { OS: 'ios', select: (o) => o.ios ?? o.default },
    AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  },
  '@react-native-async-storage/async-storage': { __esModule: true, default: AsyncStorage },
  '@react-native-community/netinfo': { __esModule: true, default: NetInfo },
  'expo-file-system': { File, Directory, Paths: { document: new Directory('doc'), cache: new Directory('cache'), availableDiskSpace: 1e10 } },
  'expo-constants': { __esModule: true, default: { expoConfig: { extra: { API_URL: 'http://test.invalid' } } } },
  expo: { requireOptionalNativeModule: () => null },
  'expo-sharing': { __esModule: true, isAvailableAsync: async () => false, shareAsync: async () => undefined },
  'react-i18next': { initReactI18next: { type: '3rdParty', init() {} } },
};

const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (STUBS[request]) return `stub:${request}`;
  return resolve.call(this, request.startsWith('@/') ? path.join(ROOT, request.slice(2)) : request, ...rest);
};
const load = Module._load;
Module._load = function (request, ...rest) {
  return STUBS[request] ?? load.call(this, request, ...rest);
};

// ─── Téléphone simulé ─────────────────────────────────────────────────────────────────────────
/** Efface tout : téléphone neuf. */
function resetPhone() {
  disk.files.clear();
  disk.async.clear();
  net.connected = true;
}

/**
 * Lance l'application : modules neufs (mémoire vide), disque conservé. `server(req)` reçoit
 * `{ method, url, token, body }` et rend `{ status, data }` ; il lève `offline()` pour une panne de réseau.
 */
function boot(server) {
  net.listeners.clear();
  for (const k of Object.keys(require.cache)) {
    if (k.startsWith(ROOT) && !k.includes('node_modules') && !k.includes(`${path.sep}tests${path.sep}`)) delete require.cache[k];
  }
  const { apiClient, setAuthToken } = require('@/services/apiClient');
  const { AxiosError } = require('axios');
  const requests = [];
  apiClient.defaults.adapter = async (config) => {
    const req = {
      method: config.method,
      url: config.url,
      params: config.params,
      token: String(config.headers.get('Authorization') ?? '').replace('Bearer ', '') || null,
      body: config.data ? JSON.parse(config.data) : null,
    };
    requests.push(req);
    const res = net.connected ? await server(req) : null;
    if (!res) throw new AxiosError('Network Error', 'ERR_NETWORK', config, {});
    const response = { status: res.status, data: res.data, headers: {}, config };
    if (res.status >= 400) throw new AxiosError('refus', 'ERR_BAD_REQUEST', config, {}, response);
    return response;
  };
  return { requests, setAuthToken, setOnline: (v) => {
    net.connected = v;
    net.listeners.forEach((l) => l({ isConnected: v, isInternetReachable: v }));
  } };
}

module.exports = { boot, resetPhone, disk, ROOT };
