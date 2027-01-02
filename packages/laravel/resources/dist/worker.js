// src/cstring.ts
var decoder = new TextDecoder();
function readCString(bytes, ptr) {
  if (!ptr) return "";
  let end = ptr;
  while (end < bytes.length && bytes[end] !== 0) end++;
  return decoder.decode(bytes.slice(ptr, end));
}

// src/models.ts
var catalog = {
  "source": "https://huggingface.co/TelegramMessenger/TinyASR",
  "revision": "0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239",
  "upstream_engine": "dkaraush/tinyasr@c2e03f26442ab2e4b9e14c3919a85eede2f86d84",
  "assets": {
    "am.tzf.gz": {
      "file": "am.tzf",
      "gzip": "am.tzf.gz",
      "compressed_size": 36730123,
      "sha256": "51a75b6df8bdc1b1d220015c5a9849499dfe63b8e1c59b7e9d4fa5777f6bb827",
      "languages": [
        "am"
      ]
    },
    "ar.tzf.gz": {
      "file": "ar.tzf",
      "gzip": "ar.tzf.gz",
      "compressed_size": 31288180,
      "sha256": "ab77dcb6a17fd2b4b0d0ecf1534f6b1147ab28dbabcd6e5a4c4340bdd5eeb4e3",
      "languages": [
        "ar",
        "ar-EG",
        "ar-Levantine",
        "ar-Gulf",
        "ar-IQ",
        "ar-MA",
        "ar-DZ",
        "ar-TN",
        "ar-LY",
        "ar-SD",
        "ar-YE",
        "ar-MR"
      ]
    },
    "be.tzf.gz": {
      "file": "be.tzf",
      "gzip": "be.tzf.gz",
      "compressed_size": 36771925,
      "sha256": "550c75a2e67f7d9a8f9a294a30d174ea3d4e6823035ce7905581f034c406f744",
      "languages": [
        "be"
      ]
    },
    "bg-sr-hr-bs-sl-mk.tzf.gz": {
      "file": "bg-sr-hr-bs-sl-mk.tzf",
      "gzip": "bg-sr-hr-bs-sl-mk.tzf.gz",
      "compressed_size": 36792910,
      "sha256": "5a0818f88129b4ca15a6e5684901329a056661d9b8b8025d69ac8bb242d9d189",
      "languages": [
        "bg",
        "sr",
        "sr_latn",
        "hr",
        "bs",
        "sl",
        "mk"
      ]
    },
    "bn.tzf.gz": {
      "file": "bn.tzf",
      "gzip": "bn.tzf.gz",
      "compressed_size": 35834382,
      "sha256": "acf676cdf33b97072f83224a5af7af105f1a4d86d7e448b6a4afc5d387cba791",
      "languages": [
        "bn"
      ]
    },
    "el.tzf.gz": {
      "file": "el.tzf",
      "gzip": "el.tzf.gz",
      "compressed_size": 35845004,
      "sha256": "d3f8672c1908d2bcc34c92ee33b32ea89deea0c0e94559b923d5b4a7f3cc2361",
      "languages": [
        "el"
      ]
    },
    "en-es-it-pt.tzf.gz": {
      "file": "en-es-it-pt.tzf",
      "gzip": "en-es-it-pt.tzf.gz",
      "compressed_size": 32201841,
      "sha256": "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20",
      "languages": [
        "es",
        "it",
        "pt"
      ]
    },
    "en-fa.tzf.gz": {
      "file": "en-fa.tzf",
      "gzip": "en-fa.tzf.gz",
      "compressed_size": 30111631,
      "sha256": "026ec5da9f9eede7619f2c18e1fe2766a389dd6368f998572d2edc7cb9e36411",
      "languages": [
        "en",
        "fa"
      ]
    },
    "en-km.tzf.gz": {
      "file": "en-km.tzf",
      "gzip": "en-km.tzf.gz",
      "compressed_size": 30127841,
      "sha256": "3c967ecf85208ef859f8610084df306b844f01a82f072aeda1413f960774d590",
      "languages": [
        "km"
      ]
    },
    "en-ru-uk.tzf.gz": {
      "file": "en-ru-uk.tzf",
      "gzip": "en-ru-uk.tzf.gz",
      "compressed_size": 33400935,
      "sha256": "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53",
      "languages": [
        "en",
        "ru",
        "uk"
      ]
    },
    "fa.tzf.gz": {
      "file": "fa.tzf",
      "gzip": "fa.tzf.gz",
      "compressed_size": 35815690,
      "sha256": "88dce8f9af55e337f325834222808017fe5764a35e5a8ac52375b4779808e71f",
      "languages": [
        "fa"
      ]
    },
    "fr-de.tzf.gz": {
      "file": "fr-de.tzf",
      "gzip": "fr-de.tzf.gz",
      "compressed_size": 32274593,
      "sha256": "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226",
      "languages": [
        "fr",
        "de"
      ]
    },
    "gu-bn-pa-si-or-as.tzf.gz": {
      "file": "gu-bn-pa-si-or-as.tzf",
      "gzip": "gu-bn-pa-si-or-as.tzf.gz",
      "compressed_size": 38290793,
      "sha256": "5199fb8981ed019731d7baa1b078043607814b9c10ee76f0ef741a4583d9c83d",
      "languages": [
        "gu",
        "bn",
        "pa",
        "si",
        "or",
        "as"
      ]
    },
    "he.tzf.gz": {
      "file": "he.tzf",
      "gzip": "he.tzf.gz",
      "compressed_size": 37799563,
      "sha256": "dcda824d137c690816796803af6dfccaab82beb3a1d9387e446803b12aa2d365",
      "languages": [
        "he"
      ]
    },
    "hi-mr-ur.tzf.gz": {
      "file": "hi-mr-ur.tzf",
      "gzip": "hi-mr-ur.tzf.gz",
      "compressed_size": 31845582,
      "sha256": "e3e961db0dfb0fc7508b70015280a1e7aae97d5a458840ca08b7d475e59a94ed",
      "languages": [
        "hi",
        "hi-Deva",
        "mr",
        "mr-Deva",
        "ur"
      ]
    },
    "hu-fi-et.tzf.gz": {
      "file": "hu-fi-et.tzf",
      "gzip": "hu-fi-et.tzf.gz",
      "compressed_size": 37774766,
      "sha256": "1a9748a89206e1dd0d34111d36e9c26e6ce81118da9258287601adcaaebca353",
      "languages": [
        "hu",
        "fi",
        "et"
      ]
    },
    "id-ms.tzf.gz": {
      "file": "id-ms.tzf",
      "gzip": "id-ms.tzf.gz",
      "compressed_size": 31307736,
      "sha256": "5f4dc3a9a59b4ffbac3dfcef3cbd487c1859cb3967f38c1400e7a85230ae7eac",
      "languages": [
        "id",
        "ms"
      ]
    },
    "ja.tzf.gz": {
      "file": "ja.tzf",
      "gzip": "ja.tzf.gz",
      "compressed_size": 38764152,
      "sha256": "a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7",
      "languages": [
        "ja",
        "ja-Hira",
        "ja-Kana"
      ]
    },
    "ka-hy.tzf.gz": {
      "file": "ka-hy.tzf",
      "gzip": "ka-hy.tzf.gz",
      "compressed_size": 36813389,
      "sha256": "28977ea8f4dae34968e1bc8f717dc8c34773fdbad97e5991c4fa369e22e5d73b",
      "languages": [
        "ka",
        "hy"
      ]
    },
    "kk-ky.tzf.gz": {
      "file": "kk-ky.tzf",
      "gzip": "kk-ky.tzf.gz",
      "compressed_size": 37766858,
      "sha256": "9af0bc3bb49824d7c5e02a9f81118b19d5d8984af75479a8ab18e8e0ccc7bd12",
      "languages": [
        "kk",
        "ky"
      ]
    },
    "ko.tzf.gz": {
      "file": "ko.tzf",
      "gzip": "ko.tzf.gz",
      "compressed_size": 37771646,
      "sha256": "90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0",
      "languages": [
        "ko"
      ]
    },
    "ku.tzf.gz": {
      "file": "ku.tzf",
      "gzip": "ku.tzf.gz",
      "compressed_size": 36787158,
      "sha256": "142e1985f19571e75761fecd7d40d27d67f6c21090e4245cdebbb28205b08ae8",
      "languages": [
        "ku-Kurmanji",
        "ku-Sorani"
      ]
    },
    "lt-lv.tzf.gz": {
      "file": "lt-lv.tzf",
      "gzip": "lt-lv.tzf.gz",
      "compressed_size": 36807639,
      "sha256": "908d833e27a77289c20ff114b9567e45836d33eb7b79af037df649906b7d6991",
      "languages": [
        "lt",
        "lv"
      ]
    },
    "mn.tzf.gz": {
      "file": "mn.tzf",
      "gzip": "mn.tzf.gz",
      "compressed_size": 36715471,
      "sha256": "4ad0c074a4996f2e7de27a96504b5967fb53dc218b1c701c7c7b34d87f50f295",
      "languages": [
        "mn"
      ]
    },
    "my.tzf.gz": {
      "file": "my.tzf",
      "gzip": "my.tzf.gz",
      "compressed_size": 35838550,
      "sha256": "d0deec7b8c745e5f66424c3b98e745d300b0c5f881372a040216dfcbdffda7ce",
      "languages": [
        "my"
      ]
    },
    "nl-sv-no-da-is-af.tzf.gz": {
      "file": "nl-sv-no-da-is-af.tzf",
      "gzip": "nl-sv-no-da-is-af.tzf.gz",
      "compressed_size": 38278216,
      "sha256": "f3953e13b986071c11fc333ae6d9ca973fc0a67e9364fb5203e4ac7082e8d234",
      "languages": [
        "nl",
        "sv",
        "no-Bokm\xE5l",
        "no-Nynorsk",
        "da",
        "is",
        "af"
      ]
    },
    "pl-cs-sk.tzf.gz": {
      "file": "pl-cs-sk.tzf",
      "gzip": "pl-cs-sk.tzf.gz",
      "compressed_size": 31813763,
      "sha256": "66ecf9a7b787e9dc77e8b1eb56357e38f309101ea8c531825b34961f8da891fd",
      "languages": [
        "pl",
        "cs",
        "sk"
      ]
    },
    "ro-sq.tzf.gz": {
      "file": "ro-sq.tzf",
      "gzip": "ro-sq.tzf.gz",
      "compressed_size": 36809390,
      "sha256": "3ded1e7a2330cf38ebabbf1521d90f91ab6f3c32fbf01be009910fc190546d91",
      "languages": [
        "ro",
        "sq"
      ]
    },
    "silero_vad.onnx.gz": {
      "file": "silero_vad.onnx",
      "gzip": "silero_vad.onnx.gz",
      "compressed_size": 1936861,
      "sha256": "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13"
    },
    "ta-te-kn-ml.tzf.gz": {
      "file": "ta-te-kn-ml.tzf",
      "gzip": "ta-te-kn-ml.tzf.gz",
      "compressed_size": 38749394,
      "sha256": "650a602c38c3472f0edc7aed79419fa059dc1b8887dc2e49e2333503add04853",
      "languages": [
        "ta",
        "te",
        "kn",
        "ml"
      ]
    },
    "tg.tzf.gz": {
      "file": "tg.tzf",
      "gzip": "tg.tzf.gz",
      "compressed_size": 36742394,
      "sha256": "362f72d70df36b7c7dfeb78b440165d2c3035468dcb39eed0997aa371ebe2f69",
      "languages": [
        "tg"
      ]
    },
    "th-lo.tzf.gz": {
      "file": "th-lo.tzf",
      "gzip": "th-lo.tzf.gz",
      "compressed_size": 36804870,
      "sha256": "0293cfe94a3a344c308365e348570427d6436f7bcc737da961d69eedc4c2b7d8",
      "languages": [
        "th",
        "lo"
      ]
    },
    "tinylid.bin.gz": {
      "file": "tinylid.bin",
      "gzip": "tinylid.bin.gz",
      "compressed_size": 3877996,
      "sha256": "40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876"
    },
    "tinypar.tpar.gz": {
      "file": "tinypar.tpar",
      "gzip": "tinypar.tpar.gz",
      "compressed_size": 714826,
      "sha256": "cc84c450dd4e4fd84932e09f1e4154cced22ce2026a2e949d26ceeca072a4d50"
    },
    "tk.tzf.gz": {
      "file": "tk.tzf",
      "gzip": "tk.tzf.gz",
      "compressed_size": 36778359,
      "sha256": "17c8a03f92f6a80f3d20536fea81b685b8fe801f7b2226c767cf0f27fb27c967",
      "languages": [
        "tk"
      ]
    },
    "tr-az.tzf.gz": {
      "file": "tr-az.tzf",
      "gzip": "tr-az.tzf.gz",
      "compressed_size": 31313496,
      "sha256": "8c24de3262e4615cb0734a32be7ebf9e48eaddf60d9a9bfd4f95d16bb0691a78",
      "languages": [
        "tr",
        "az"
      ]
    },
    "tt-ba.tzf.gz": {
      "file": "tt-ba.tzf",
      "gzip": "tt-ba.tzf.gz",
      "compressed_size": 37754681,
      "sha256": "3417ec872ce7cd9fff0935534a01d788d05b66d5c3e1b6c84f2b46d020442052",
      "languages": [
        "tt",
        "ba"
      ]
    },
    "uz.tzf.gz": {
      "file": "uz.tzf",
      "gzip": "uz.tzf.gz",
      "compressed_size": 34192838,
      "sha256": "28593eb4d94907077162a508c3953913e25ee1ae7e1c49888812e86e4a955546",
      "languages": [
        "uz-Latn",
        "uz-Latin-Russian",
        "uz-Cyrl"
      ]
    },
    "vi.tzf.gz": {
      "file": "vi.tzf",
      "gzip": "vi.tzf.gz",
      "compressed_size": 36794068,
      "sha256": "57435cb0ccc03aabd571b15fe550dcb5474f7abc75d4e7f541aaa7d5cf6d25fe",
      "languages": [
        "vi"
      ]
    },
    "yue.tzf.gz": {
      "file": "yue.tzf",
      "gzip": "yue.tzf.gz",
      "compressed_size": 39728127,
      "sha256": "8e7cce5aed5c546930259bb7f0eb5073b72194c2a403775b5b30e00c32fec29e",
      "languages": [
        "yue"
      ]
    },
    "zh.tzf.gz": {
      "file": "zh.tzf",
      "gzip": "zh.tzf.gz",
      "compressed_size": 37248428,
      "sha256": "533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59",
      "languages": [
        "zh-Hans",
        "zh-Hant"
      ]
    }
  },
  "language_models": {
    "af": "nl-sv-no-da-is-af.tzf",
    "am": "am.tzf",
    "ar": "ar.tzf",
    "ar-DZ": "ar.tzf",
    "ar-EG": "ar.tzf",
    "ar-Gulf": "ar.tzf",
    "ar-IQ": "ar.tzf",
    "ar-LY": "ar.tzf",
    "ar-Levantine": "ar.tzf",
    "ar-MA": "ar.tzf",
    "ar-MR": "ar.tzf",
    "ar-SD": "ar.tzf",
    "ar-TN": "ar.tzf",
    "ar-YE": "ar.tzf",
    "as": "gu-bn-pa-si-or-as.tzf",
    "az": "tr-az.tzf",
    "ba": "tt-ba.tzf",
    "be": "be.tzf",
    "bg": "bg-sr-hr-bs-sl-mk.tzf",
    "bn": "gu-bn-pa-si-or-as.tzf",
    "bs": "bg-sr-hr-bs-sl-mk.tzf",
    "ckb": "ku.tzf",
    "cs": "pl-cs-sk.tzf",
    "da": "nl-sv-no-da-is-af.tzf",
    "de": "fr-de.tzf",
    "el": "el.tzf",
    "en": "en-ru-uk.tzf",
    "es": "en-es-it-pt.tzf",
    "et": "hu-fi-et.tzf",
    "fa": "fa.tzf",
    "fi": "hu-fi-et.tzf",
    "fr": "fr-de.tzf",
    "gu": "gu-bn-pa-si-or-as.tzf",
    "he": "he.tzf",
    "hi": "hi-mr-ur.tzf",
    "hi-Deva": "hi-mr-ur.tzf",
    "hr": "bg-sr-hr-bs-sl-mk.tzf",
    "hu": "hu-fi-et.tzf",
    "hy": "ka-hy.tzf",
    "id": "id-ms.tzf",
    "is": "nl-sv-no-da-is-af.tzf",
    "it": "en-es-it-pt.tzf",
    "ja": "ja.tzf",
    "ja-Hira": "ja.tzf",
    "ja-Kana": "ja.tzf",
    "ka": "ka-hy.tzf",
    "kk": "kk-ky.tzf",
    "km": "en-km.tzf",
    "kmr": "ku.tzf",
    "kn": "ta-te-kn-ml.tzf",
    "ko": "ko.tzf",
    "ku": "ku.tzf",
    "ku-Kurmanji": "ku.tzf",
    "ku-Sorani": "ku.tzf",
    "ky": "kk-ky.tzf",
    "lo": "th-lo.tzf",
    "lt": "lt-lv.tzf",
    "lv": "lt-lv.tzf",
    "mk": "bg-sr-hr-bs-sl-mk.tzf",
    "ml": "ta-te-kn-ml.tzf",
    "mn": "mn.tzf",
    "mr": "hi-mr-ur.tzf",
    "mr-Deva": "hi-mr-ur.tzf",
    "ms": "id-ms.tzf",
    "my": "my.tzf",
    "nl": "nl-sv-no-da-is-af.tzf",
    "nn": "nl-sv-no-da-is-af.tzf",
    "no": "nl-sv-no-da-is-af.tzf",
    "no-Bokm\xE5l": "nl-sv-no-da-is-af.tzf",
    "no-Nynorsk": "nl-sv-no-da-is-af.tzf",
    "or": "gu-bn-pa-si-or-as.tzf",
    "pa": "gu-bn-pa-si-or-as.tzf",
    "pl": "pl-cs-sk.tzf",
    "pt": "en-es-it-pt.tzf",
    "ro": "ro-sq.tzf",
    "ru": "en-ru-uk.tzf",
    "si": "gu-bn-pa-si-or-as.tzf",
    "sk": "pl-cs-sk.tzf",
    "sl": "bg-sr-hr-bs-sl-mk.tzf",
    "sq": "ro-sq.tzf",
    "sr": "bg-sr-hr-bs-sl-mk.tzf",
    "sr_latn": "bg-sr-hr-bs-sl-mk.tzf",
    "sv": "nl-sv-no-da-is-af.tzf",
    "ta": "ta-te-kn-ml.tzf",
    "te": "ta-te-kn-ml.tzf",
    "tg": "tg.tzf",
    "th": "th-lo.tzf",
    "tk": "tk.tzf",
    "tr": "tr-az.tzf",
    "tt": "tt-ba.tzf",
    "uk": "en-ru-uk.tzf",
    "ur": "hi-mr-ur.tzf",
    "uz": "uz.tzf",
    "uz-Cyrl": "uz.tzf",
    "uz-Latin-Russian": "uz.tzf",
    "uz-Latn": "uz.tzf",
    "vi": "vi.tzf",
    "yue": "yue.tzf",
    "zh": "zh.tzf",
    "zh-Hans": "zh.tzf",
    "zh-Hant": "zh.tzf"
  }
};

// src/model-cache.ts
var DEFAULT_CACHE_NAME = "otolith-models-v1";
function normalizeLanguage(language) {
  return language.trim().replace(/_/g, "-").toLowerCase();
}
var LANGUAGE_ALIASES = {
  ckb: "ku-Sorani",
  kmr: "ku-Kurmanji",
  nn: "no-Nynorsk"
};
function acceptedByCodes(codes, language) {
  const wanted = normalizeLanguage(language);
  return codes.some((code) => {
    const normalized = normalizeLanguage(code);
    return normalized === wanted || normalized.split("-")[0] === wanted;
  });
}
function resolveLanguage(language) {
  const normalized = normalizeLanguage(language);
  let file;
  for (const [code, assetFile] of Object.entries(catalog.language_models)) {
    if (normalizeLanguage(code) === normalized) {
      file = assetFile;
      break;
    }
  }
  if (!file) {
    throw new Error(`language ${JSON.stringify(language)} is not supported by models.json`);
  }
  const asset = assetForFile(file);
  const engine = LANGUAGE_ALIASES[normalized] ?? normalized;
  if (!acceptedByCodes(asset.languages ?? [], engine)) {
    throw new Error(
      `language ${JSON.stringify(language)} is not accepted by model ${asset.file}`
    );
  }
  return { asset, engineLanguage: engine };
}
function assetForLanguage(language) {
  return resolveLanguage(language).asset;
}
function assetForFile(file) {
  for (const asset of Object.values(catalog.assets)) {
    if (asset.file === file) return asset;
  }
  throw new Error(`model asset ${JSON.stringify(file)} is missing from models.json`);
}
function assetUrl(asset) {
  return `${catalog.source.replace(/\/$/, "")}/resolve/${catalog.revision}/models/${asset.gzip}`;
}
async function sha256Hex(data, subtle = globalThis.crypto.subtle) {
  const digest = await subtle.digest("SHA-256", data);
  let hex = "";
  for (const byte of new Uint8Array(digest)) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}
async function gunzip(compressed) {
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
var ModelCache = class {
  cacheName;
  cacheStorage;
  fetcher;
  constructor(options = {}) {
    this.cacheName = options.cacheName ?? DEFAULT_CACHE_NAME;
    this.cacheStorage = options.cacheStorage === void 0 ? globalThis.caches ?? null : options.cacheStorage;
    this.fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
  }
  async load(asset, onProgress) {
    const url = assetUrl(asset);
    let cache = null;
    if (this.cacheStorage) {
      try {
        cache = await this.cacheStorage.open(this.cacheName);
      } catch {
        cache = null;
      }
    }
    let compressed;
    if (cache) {
      let hit;
      try {
        hit = await cache.match(url);
      } catch {
        hit = void 0;
      }
      if (hit) {
        let bytes;
        try {
          bytes = new Uint8Array(await hit.arrayBuffer());
        } catch {
          bytes = void 0;
        }
        if (bytes) {
          if (bytes.length !== asset.compressed_size) {
            throw new Error(
              `cached model ${asset.gzip}: size ${bytes.length} does not match pinned ${asset.compressed_size}; refusing tampered or corrupt model`
            );
          }
          const digest = await sha256Hex(bytes);
          if (digest !== asset.sha256) {
            throw new Error(
              `cached model ${asset.gzip}: SHA-256 ${digest} does not match pinned ${asset.sha256}; refusing tampered or corrupt model`
            );
          }
          onProgress?.(asset.compressed_size, asset.compressed_size, true);
          compressed = bytes;
        }
      }
    }
    if (!compressed) {
      const response = await this.fetcher(url);
      if (!response.ok) {
        throw new Error(`download ${url}: HTTP ${response.status}`);
      }
      const length = response.headers.get("content-length");
      if (length !== null && Number(length) !== asset.compressed_size) {
        throw new Error(
          `download ${url}: size ${length} does not match pinned ${asset.compressed_size}; refusing tampered model`
        );
      }
      compressed = await readExact(response, asset.compressed_size, (loaded) => {
        onProgress?.(loaded, asset.compressed_size, false);
      });
      const digest = await sha256Hex(compressed);
      if (digest !== asset.sha256) {
        throw new Error(
          `download ${url}: SHA-256 ${digest} does not match pinned ${asset.sha256}; refusing tampered model`
        );
      }
      onProgress?.(asset.compressed_size, asset.compressed_size, false);
      if (cache) {
        try {
          await cache.put(
            url,
            new Response(compressed, {
              headers: { "content-type": "application/gzip" }
            })
          );
        } catch {
        }
      }
    }
    return gunzip(compressed);
  }
};
async function readExact(response, expected, progress) {
  const out = new Uint8Array(expected);
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== expected) {
      throw new Error(`download size ${bytes.length} does not match pinned ${expected}`);
    }
    progress(bytes.length);
    return bytes;
  }
  const reader = response.body.getReader();
  let loaded = 0;
  for (; ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    if (loaded + value.length > expected) {
      await reader.cancel();
      throw new Error(`download is larger than pinned size ${expected}`);
    }
    out.set(value, loaded);
    loaded += value.length;
    progress(loaded);
  }
  if (loaded !== expected) {
    throw new Error(`download size ${loaded} does not match pinned ${expected}`);
  }
  return out;
}

// src/worker.ts
var scope = self;
var encoder = new TextEncoder();
var SPIN = 2e3;
var wasm = null;
var wasmMemory = null;
var hostModel = null;
var modelsPtr = 0;
var sessionPtr = 0;
var sessionToken = 0;
var currentLanguage = null;
var build = "simd";
var threads = 1;
var ctl = null;
var runTask = null;
var helperCount = 0;
var helpers = [];
function post(message) {
  scope.postMessage(message);
}
function hostReadImport(offset, dst, len) {
  if (!hostModel || !wasmMemory) return 0;
  const end = offset + len;
  if (offset < 0 || end > hostModel.length) return 0;
  if (len === 0) return 1;
  new Uint8Array(wasmMemory.buffer, dst, len).set(hostModel.subarray(offset, end));
  return 1;
}
function nowSeconds() {
  return performance.now() / 1e3;
}
function parallelFor(n, task, ctx) {
  if (!ctl || !runTask) throw new Error("parallel_for called without helpers");
  if (Atomics.load(ctl, 6) !== 0) throw new Error("threaded wasm helper failed");
  ctl[1] = n;
  ctl[4] = task;
  ctl[5] = ctx;
  Atomics.store(ctl, 2, 0);
  Atomics.store(ctl, 3, 0);
  Atomics.add(ctl, 0, 1);
  Atomics.notify(ctl, 0);
  let failure = null;
  for (; ; ) {
    const i = Atomics.add(ctl, 2, 1);
    if (i >= n) break;
    try {
      runTask(task, ctx, i);
    } catch (error) {
      failure = error;
      Atomics.store(ctl, 6, 1);
      break;
    }
    if (Atomics.load(ctl, 6) !== 0) break;
  }
  for (let k = 0, done = 0; (done = Atomics.load(ctl, 3)) < helperCount; k++) {
    if (k > SPIN) Atomics.wait(ctl, 3, done, 1);
  }
  if (failure) throw failure instanceof Error ? failure : new Error("threaded wasm task failed");
  if (Atomics.load(ctl, 6) !== 0) throw new Error("threaded wasm helper failed");
}
function readCString2(ptr) {
  if (!ptr || !wasmMemory) return "";
  return readCString(new Uint8Array(wasmMemory.buffer), ptr);
}
function withCString(value, fn) {
  if (!wasm || !wasmMemory) throw new Error("wasm is not loaded");
  const bytes = encoder.encode(value);
  const len = bytes.length + 1;
  const ptr = wasm.tinyasr_alloc(len);
  try {
    const view = new Uint8Array(wasmMemory.buffer, ptr, len);
    view.set(bytes);
    view[bytes.length] = 0;
    return fn(ptr);
  } finally {
    wasm.tinyasr_dealloc(ptr, len);
  }
}
function withSamples(samples, fn) {
  if (!wasm || !wasmMemory) throw new Error("wasm is not loaded");
  if (samples.length === 0) return fn(0);
  const bytes = samples.length * 4;
  const ptr = wasm.tinyasr_alloc(bytes);
  try {
    new Float32Array(wasmMemory.buffer, ptr, samples.length).set(samples);
    return fn(ptr);
  } finally {
    wasm.tinyasr_dealloc(ptr, bytes);
  }
}
function globalValue(value) {
  return typeof value === "number" ? value : value.value;
}
function disposeEngine() {
  const currentWasm = wasm;
  if (currentWasm) {
    if (sessionPtr) currentWasm.tinyasr_session_free(sessionPtr);
    if (modelsPtr) currentWasm.tinyasr_free(modelsPtr);
  }
  sessionPtr = 0;
  sessionToken = 0;
  modelsPtr = 0;
  for (const helper of helpers) helper.terminate();
  helpers = [];
  helperCount = 0;
  ctl = null;
  runTask = null;
  wasm = null;
  wasmMemory = null;
  hostModel = null;
  currentLanguage = null;
  threads = 1;
}
async function spawnHelpers(module, memory, exports, requestedThreads) {
  const workerCtl = new Int32Array(new SharedArrayBuffer(64));
  ctl = workerCtl;
  runTask = exports.tinyasr_web_task ?? null;
  const helperUrl = new URL("./wasm-helper.js", import.meta.url);
  const count = requestedThreads - 1;
  const STACK = 1 << 20;
  const tlsSize = globalValue(exports.__tls_size);
  const alloc = exports.tinyasr_alloc;
  await new Promise((resolve, reject) => {
    let up = 0;
    let finished = false;
    const finish = (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(
      () => finish(new Error("threaded wasm helpers did not start in time")),
      1e4
    );
    for (let k = 0; k < count; k++) {
      const helper = new Worker(helperUrl, { type: "module" });
      helpers.push(helper);
      const failError = (event) => {
        event.preventDefault?.();
        finish(new Error(event.message || "threaded wasm helper failed"));
      };
      const failMessage = (event) => {
        event.preventDefault?.();
        finish(new Error("threaded wasm helper message failed"));
      };
      helper.onerror = failError;
      helper.onmessageerror = failMessage;
      helper.onmessage = () => {
        if (++up === count) finish();
      };
      helper.postMessage({
        module,
        memory,
        ctl: workerCtl,
        top: alloc(STACK) + STACK,
        tls: alloc(tlsSize),
        spin: SPIN
      });
    }
    if (count === 0) finish();
  });
  for (const helper of helpers) {
    helper.onerror = null;
    helper.onmessageerror = null;
    helper.onmessage = null;
  }
  return helpers.length;
}
async function instantiate(requestedThreads) {
  const mt = requestedThreads > 1;
  if (mt) {
    const isolated = scope.crossOriginIsolated === true;
    if (!isolated || typeof SharedArrayBuffer === "undefined") {
      throw new Error(
        "threads require a cross-origin isolated page (COOP/COEP headers and SharedArrayBuffer)"
      );
    }
  }
  const candidates = mt ? ["otolith-mt-relaxed.wasm", "otolith-mt.wasm"] : ["otolith-relaxed.wasm", "otolith-simd.wasm"];
  let lastError = null;
  for (const file of candidates) {
    let bytes;
    try {
      const response = await fetch(new URL(`./${file}`, import.meta.url));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      bytes = await response.arrayBuffer();
    } catch (error) {
      lastError = error;
      continue;
    }
    try {
      const module = await WebAssembly.compile(bytes);
      if (mt) {
        const memory = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
        const instance2 = await WebAssembly.instantiate(module, {
          env: {
            memory,
            now: nowSeconds,
            host_read: hostReadImport,
            parallel_for: parallelFor
          }
        });
        const exports2 = instance2.exports;
        if (!exports2.tinyasr_web_task || !exports2.tinyasr_web_parallel_for) {
          throw new Error("not a threaded wasm build");
        }
        helperCount = await spawnHelpers(module, memory, exports2, requestedThreads);
        wasm = exports2;
        wasmMemory = memory;
        build = file.includes("relaxed") ? "relaxed" : "simd";
        threads = requestedThreads;
        return;
      }
      const instance = await WebAssembly.instantiate(module, {
        env: { now: nowSeconds, host_read: hostReadImport }
      });
      const exports = instance.exports;
      wasm = exports;
      wasmMemory = exports.memory;
      build = file.includes("relaxed") ? "relaxed" : "simd";
      threads = 1;
      return;
    } catch (error) {
      lastError = error;
      for (const helper of helpers) helper.terminate();
      helpers = [];
      helperCount = 0;
      ctl = null;
      runTask = null;
      wasm = null;
      wasmMemory = null;
    }
  }
  const detail = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(mt ? `could not load threaded wasm: ${detail}` : `could not load wasm: ${detail}`);
}
async function loadModelWithProgress(cache, asset) {
  let lastTime = 0;
  let lastLoaded = -1;
  return cache.load(asset, (loaded, total, cached) => {
    const now = performance.now();
    if (!cached && loaded < total && now - lastTime < 100 && loaded - lastLoaded < 1e6) {
      return;
    }
    lastTime = now;
    lastLoaded = loaded;
    post({ type: "progress", asset: asset.gzip, loaded, total, cached });
  });
}
async function initModels(language, requestedThreads, cacheName) {
  disposeEngine();
  try {
    const asrAsset = assetForLanguage(language);
    const vadAsset = assetForFile("silero_vad.onnx");
    const paraAsset = assetForFile("tinypar.tpar");
    const requested = Number.isFinite(requestedThreads) ? Math.trunc(requestedThreads) : 1;
    await instantiate(Math.max(1, Math.min(16, requested)));
    const cache = new ModelCache({ cacheName });
    const vadBytes = await loadModelWithProgress(cache, vadAsset);
    const paraBytes = await loadModelWithProgress(cache, paraAsset);
    let asrBytes = await loadModelWithProgress(cache, asrAsset);
    const ex = wasm;
    if (!ex || !wasmMemory) throw new Error("wasm is not loaded");
    const vadPtr = ex.tinyasr_alloc(vadBytes.length);
    new Uint8Array(wasmMemory.buffer, vadPtr, vadBytes.length).set(vadBytes);
    const errPtr = ex.tinyasr_alloc(512);
    const modelBytes = asrBytes;
    hostModel = modelBytes;
    let loaded = 0;
    let reason = "";
    try {
      loaded = ex.tinyasr_load_streamed(
        modelBytes.length,
        vadPtr,
        vadBytes.length,
        errPtr,
        512
      );
      if (!loaded) reason = readCString2(errPtr);
    } finally {
      ex.tinyasr_dealloc(vadPtr, vadBytes.length);
      ex.tinyasr_dealloc(errPtr, 512);
      hostModel = null;
      asrBytes = null;
    }
    if (!loaded) throw new Error(reason || "could not load model");
    modelsPtr = loaded;
    if (paraBytes.length > 0) {
      const paraPtr = ex.tinyasr_alloc(paraBytes.length);
      new Uint8Array(wasmMemory.buffer, paraPtr, paraBytes.length).set(paraBytes);
      const paraErrPtr = ex.tinyasr_alloc(512);
      let ok = 0;
      let paraReason = "";
      try {
        ok = ex.tinyasr_set_para(modelsPtr, paraPtr, paraBytes.length, paraErrPtr, 512);
        if (!ok) paraReason = readCString2(paraErrPtr);
      } finally {
        ex.tinyasr_dealloc(paraPtr, paraBytes.length);
        ex.tinyasr_dealloc(paraErrPtr, 512);
      }
      if (!ok) throw new Error(paraReason || "could not load paragraph model");
    }
    if (threads > 1) {
      const parallel = ex.tinyasr_web_parallel_for?.();
      if (parallel === void 0) throw new Error("threaded wasm has no parallel_for");
      ex.tinyasr_set_parallel_for(modelsPtr, parallel, 0, threads);
    }
    currentLanguage = language;
  } catch (error) {
    disposeEngine();
    throw error;
  }
}
function parseEvents(ptr) {
  const text = readCString2(ptr);
  if (!text) return [];
  return JSON.parse(text);
}
function startSession(language, beam) {
  if (!wasm || !modelsPtr) throw new Error("model is not loaded");
  if (sessionPtr) {
    wasm.tinyasr_session_free(sessionPtr);
    sessionPtr = 0;
    sessionToken = 0;
  }
  const b = Math.max(1, Math.min(32, Math.trunc(beam) || 1));
  withCString(language, (langPtr) => {
    const errPtr = wasm.tinyasr_alloc(512);
    let session = 0;
    let reason = "";
    try {
      session = wasm.tinyasr_session_new(
        modelsPtr,
        langPtr,
        wasm.tinyasr_clock(),
        b,
        0,
        errPtr,
        512
      );
      if (!session) reason = readCString2(errPtr);
    } finally {
      wasm.tinyasr_dealloc(errPtr, 512);
    }
    if (!session) throw new Error(reason || "could not start recognition");
    sessionPtr = session;
  });
}
function pushSession(sessionId, samples) {
  if (!wasm || !sessionPtr || sessionId !== sessionToken || samples.length === 0) return;
  withSamples(samples, (ptr) => {
    const events = parseEvents(wasm.tinyasr_session_push(sessionPtr, ptr, samples.length));
    if (events.length) post({ type: "events", sessionId, events });
  });
}
function stopSession(id, sessionId) {
  if (sessionId !== sessionToken) {
    post({ type: "finished", id, sessionId, events: [] });
    return;
  }
  if (!wasm || !sessionPtr) {
    sessionToken = 0;
    post({ type: "finished", id, sessionId, events: [] });
    return;
  }
  const session = sessionPtr;
  sessionPtr = 0;
  sessionToken = 0;
  let events = [];
  try {
    events = parseEvents(wasm.tinyasr_session_finish(session));
  } finally {
    wasm.tinyasr_session_free(session);
  }
  post({ type: "finished", id, sessionId, events });
}
function transcribeFile(id, language, beam, samples) {
  if (!wasm || !modelsPtr) throw new Error("model is not loaded");
  const b = Math.max(1, Math.min(32, Math.trunc(beam) || 1));
  const totalSeconds = samples.length / 16e3;
  let filePtr = 0;
  withCString(language, (langPtr) => {
    const errPtr = wasm.tinyasr_alloc(512);
    let reason = "";
    try {
      filePtr = wasm.tinyasr_file_new(modelsPtr, langPtr, b, errPtr, 512);
      if (!filePtr) reason = readCString2(errPtr);
    } finally {
      wasm.tinyasr_dealloc(errPtr, 512);
    }
    if (!filePtr) throw new Error(reason || "could not start recognition");
  });
  const words = [];
  const drain = () => {
    for (; ; ) {
      const jsonPtr = wasm.tinyasr_file_next(filePtr);
      if (!jsonPtr) break;
      const text = readCString2(jsonPtr);
      if (!text) continue;
      const piece = JSON.parse(text);
      words.push(...piece);
      const position = wasm.tinyasr_file_position(filePtr);
      const progress = totalSeconds > 0 ? Math.max(0, Math.min(1, position / totalSeconds)) : 1;
      post({ type: "file-words", id, words: piece, progress });
    }
  };
  try {
    const CHUNK = 64e3;
    for (let offset = 0; offset < samples.length; offset += CHUNK) {
      const end = Math.min(samples.length, offset + CHUNK);
      const chunk = samples.subarray(offset, end);
      withSamples(chunk, (ptr) => wasm.tinyasr_file_push(filePtr, ptr, chunk.length));
      drain();
    }
    wasm.tinyasr_file_finish(filePtr);
    drain();
    post({ type: "file-done", id, words: words.slice() });
  } finally {
    wasm.tinyasr_file_free(filePtr);
  }
}
scope.onmessage = async (ev) => {
  const message = ev.data;
  try {
    switch (message.type) {
      case "init": {
        try {
          await initModels(message.language, message.threads, message.cacheName);
          post({
            type: "ready",
            id: message.id,
            language: message.language,
            build,
            threads,
            memoryBytes: wasmMemory?.buffer.byteLength ?? 0
          });
        } catch (error) {
          disposeEngine();
          throw error;
        }
        break;
      }
      case "session-start": {
        startSession(message.language, message.beam);
        sessionToken = message.id;
        currentLanguage = message.language;
        post({ type: "session-started", id: message.id });
        break;
      }
      case "session-push": {
        try {
          pushSession(message.sessionId, message.samples);
        } catch (error) {
          if (wasm && sessionPtr) {
            const session = sessionPtr;
            sessionPtr = 0;
            sessionToken = 0;
            try {
              wasm.tinyasr_session_free(session);
            } catch {
            }
          }
          throw error;
        }
        break;
      }
      case "session-stop": {
        stopSession(message.id, message.sessionId);
        break;
      }
      case "transcribe-file": {
        currentLanguage = message.language;
        transcribeFile(message.id, message.language, message.beam, message.samples);
        break;
      }
      case "stats": {
        post({
          type: "stats",
          id: message.id,
          language: currentLanguage ?? "",
          build,
          threads,
          memoryBytes: wasmMemory?.buffer.byteLength ?? 0
        });
        break;
      }
    }
  } catch (error) {
    const messageText = error instanceof Error ? error.message : String(error);
    post({
      type: "error",
      id: "id" in message ? message.id : void 0,
      message: messageText
    });
  }
};
//# sourceMappingURL=worker.js.map
