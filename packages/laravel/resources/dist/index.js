// src/audio.ts
var SAMPLE_RATE = 16e3;
var DEFAULT_MAX_FILE_SECONDS = 3600;
var DEFAULT_MAX_FILE_BYTES = 104857600;
function formatWords(words) {
  let out = "";
  for (const word of words) {
    if (!word.text) continue;
    if (out && !word.join && !out.endsWith("\n")) out += " ";
    out += word.text;
  }
  return out;
}
function probeDuration(file) {
  const url = URL.createObjectURL(file);
  return new Promise((resolve) => {
    const audio = new Audio();
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      audio.onloadedmetadata = null;
      audio.ondurationchange = null;
      audio.onerror = null;
      audio.removeAttribute("src");
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const readDuration = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        finish(audio.duration);
      }
    };
    const timer = setTimeout(() => finish(null), 2e3);
    audio.preload = "metadata";
    audio.onloadedmetadata = readDuration;
    audio.ondurationchange = readDuration;
    audio.onerror = () => finish(null);
    audio.src = url;
  });
}
async function checkAudioFileLimits(file, maxSeconds = DEFAULT_MAX_FILE_SECONDS, maxBytes = DEFAULT_MAX_FILE_BYTES) {
  if (file.size > maxBytes) {
    throw new Error(`audio file is ${file.size} bytes, larger than the ${maxBytes} byte limit`);
  }
  const probed = await probeDuration(file);
  if (probed === null) {
    throw new Error("could not determine audio duration before decoding");
  }
  if (probed > maxSeconds) {
    throw new Error(
      `audio is ${probed.toFixed(1)} seconds, longer than the ${maxSeconds} second limit`
    );
  }
}
async function decodeAudioFileContents(file, maxSeconds = DEFAULT_MAX_FILE_SECONDS) {
  const context = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const decoded = await context.decodeAudioData(await file.arrayBuffer());
  if (decoded.duration > maxSeconds) {
    throw new Error(
      `audio is ${decoded.duration.toFixed(1)} seconds, longer than the ${maxSeconds} second limit`
    );
  }
  const channels = decoded.numberOfChannels;
  if (!(decoded.length > 0) || channels <= 0) throw new Error("audio contains no samples");
  if (channels === 1) {
    const data = decoded.getChannelData(0);
    return data.byteOffset === 0 && data.byteLength === decoded.length * 4 ? data : data.slice();
  }
  const out = new Float32Array(decoded.length);
  const gain = 1 / channels;
  for (let c = 0; c < channels; c++) {
    const data = decoded.getChannelData(c);
    for (let i = 0; i < decoded.length; i++) {
      out[i] = (out[i] ?? 0) + (data[i] ?? 0) * gain;
    }
  }
  return out;
}
async function decodeAudioFile(file, maxSeconds = DEFAULT_MAX_FILE_SECONDS, maxBytes = DEFAULT_MAX_FILE_BYTES) {
  await checkAudioFileLimits(file, maxSeconds, maxBytes);
  return decodeAudioFileContents(file, maxSeconds);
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
function engineLanguage(language) {
  return resolveLanguage(language).engineLanguage;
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

// src/client.ts
var DEFAULT_IDLE_TIMEOUT_MS = 3e4;
var DEFAULT_MAX_FILE_BYTES2 = 104857600;
var MAX_PENDING_MIC_SAMPLES = 16e3 * 15;
function asError(error) {
  return error instanceof Error ? error : new Error(String(error));
}
async function openMicrophone(context, onChunk) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  try {
    const workletUrl = new URL("./mic-worklet.js", import.meta.url);
    await context.audioWorklet.addModule(workletUrl.href);
    const source = context.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(context, "otolith-mic");
    let flushResolve = null;
    node.port.onmessage = (event) => {
      if (event.data === "flushed") {
        const resolve = flushResolve;
        flushResolve = null;
        resolve?.();
        return;
      }
      onChunk(event.data);
    };
    source.connect(node);
    node.connect(context.destination);
    if (context.state === "suspended") await context.resume();
    let stopPromise = null;
    return {
      context,
      stop: () => {
        if (!stopPromise) {
          stopPromise = (async () => {
            try {
              source.disconnect();
            } catch {
            }
            const flushed = new Promise((resolve) => {
              const timer = setTimeout(() => {
                flushResolve = null;
                resolve();
              }, 500);
              flushResolve = () => {
                clearTimeout(timer);
                resolve();
              };
            });
            node.port.postMessage("flush");
            await flushed;
            node.port.onmessage = null;
            try {
              node.disconnect();
            } catch {
            }
            for (const track of stream.getTracks()) track.stop();
            await context.close().catch(() => {
            });
          })();
        }
        return stopPromise;
      }
    };
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    throw error;
  }
}
var OtolithClient = class {
  options;
  beam;
  threads;
  idleTimeoutMs;
  maxFileSeconds;
  maxFileBytes;
  cacheName;
  worker = null;
  workerLanguage = null;
  workerReady = false;
  workerStats = null;
  initPromise = null;
  initLanguage = null;
  pending = /* @__PURE__ */ new Map();
  nextId = 1;
  mic = null;
  micContext = null;
  micActive = false;
  micReady = false;
  micGeneration = 0;
  micStopPromise = null;
  micStopCount = 0;
  micDraining = false;
  micStartSlot = null;
  micSessionId = null;
  pendingMicChunks = [];
  pendingMicSamples = 0;
  finalWords = [];
  openWords = [];
  tailWords = [];
  transcriptLanguage = "";
  lastLanguage = "";
  languageEpoch = 0;
  lastReportedError = null;
  operationEpoch = 0;
  operationError = null;
  state = "idle";
  transcribingFile = false;
  closeCount = 0;
  inFlight = 0;
  idleTimer = null;
  constructor(options = {}) {
    this.options = options;
    this.beam = options.beam ?? 1;
    const requestedThreads = options.threads ?? 1;
    const finiteThreads = Number.isFinite(requestedThreads) ? Math.trunc(requestedThreads) : 1;
    this.threads = Math.max(1, Math.min(16, finiteThreads));
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.maxFileSeconds = options.maxFileSeconds ?? DEFAULT_MAX_FILE_SECONDS;
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES2;
    this.cacheName = options.cacheName;
  }
  /** The current transcript, including any open partial words. */
  get transcript() {
    return this.makeTranscript();
  }
  /** Load the model for `language` in the worker (from Cache Storage when cached). */
  async prepare(language) {
    const closeToken = this.closeCount;
    if (this.micActive || this.mic) {
      throw new Error("stop the microphone before changing the model");
    }
    if (this.transcribingFile) {
      throw new Error("wait for the file transcription to finish before changing the model");
    }
    if (this.micStopPromise) await this.micStopPromise.catch(() => {
    });
    if (closeToken !== this.closeCount) throw new Error("client closed");
    if (this.micActive || this.mic) {
      throw new Error("stop the microphone before changing the model");
    }
    if (this.transcribingFile) {
      throw new Error("wait for the file transcription to finish before changing the model");
    }
    this.inFlight++;
    this.clearIdleTimer();
    try {
      const languageEpoch = this.languageEpoch;
      this.emitState("preparing");
      if (closeToken !== this.closeCount) throw new Error("client closed");
      const stats = await this.loadWorker(language, closeToken);
      if (closeToken !== this.closeCount) throw new Error("client closed");
      if (languageEpoch === this.languageEpoch) this.lastLanguage = language;
      if (this.inFlight === 1) this.emitState("ready");
      return stats;
    } catch (error) {
      const err = asError(error);
      if (closeToken === this.closeCount) this.reportFailure(err);
      throw err;
    } finally {
      this.finishOperation(closeToken);
    }
  }
  /** Start live microphone transcription. Call from a user gesture so the browser allows audio. */
  async startMicrophone(language) {
    if (this.micActive) throw new Error("microphone is already active");
    if (this.transcribingFile) {
      throw new Error("wait for the file transcription to finish before starting the microphone");
    }
    const closeToken = this.closeCount;
    const stopToken = this.micStopCount;
    const sessionLanguage = engineLanguage(language);
    const context = new AudioContext();
    if (context.state === "suspended") void context.resume().catch(() => {
    });
    const closeContext = async () => {
      if (this.micContext === context) this.micContext = null;
      await context.close().catch(() => {
      });
    };
    try {
      if (this.micStopPromise) await this.micStopPromise.catch(() => {
      });
      if (closeToken !== this.closeCount) throw new Error("client closed");
      if (stopToken !== this.micStopCount) {
        await closeContext();
        return;
      }
      if (this.micActive) throw new Error("microphone is already active");
      if (this.transcribingFile) {
        throw new Error("wait for the file transcription to finish before starting the microphone");
      }
    } catch (error) {
      await closeContext();
      throw error;
    }
    const generation = ++this.micGeneration;
    this.micContext = context;
    this.micActive = true;
    this.micReady = false;
    this.micSessionId = null;
    this.pendingMicChunks = [];
    this.pendingMicSamples = 0;
    const slot = { released: false, closeToken };
    this.micStartSlot = slot;
    this.inFlight++;
    this.clearIdleTimer();
    try {
      this.resetTranscript(language);
      if (closeToken !== this.closeCount) throw new Error("client closed");
      if (stopToken !== this.micStopCount) {
        await closeContext();
        return;
      }
      this.emitState("preparing");
      if (closeToken !== this.closeCount) throw new Error("client closed");
    } catch (error) {
      if (generation === this.micGeneration) {
        this.micActive = false;
        this.micReady = false;
      }
      await closeContext();
      this.releaseMicStartSlot(slot);
      throw error;
    }
    await this.runStartMicrophone(
      generation,
      language,
      sessionLanguage,
      context,
      closeToken,
      closeContext,
      slot
    );
  }
  async runStartMicrophone(generation, language, sessionLanguage, context, closeToken, closeContext, slot) {
    const startEpoch = this.operationEpoch;
    let ownedMic = null;
    const stopOwned = async () => {
      if (!ownedMic) return;
      const mic = ownedMic;
      ownedMic = null;
      if (this.mic === mic) {
        this.mic = null;
        if (this.micContext === mic.context) this.micContext = null;
      }
      await mic.stop().catch(() => {
      });
    };
    try {
      await this.loadWorker(language, closeToken);
      if (generation !== this.micGeneration) {
        throw new Error("microphone start cancelled");
      }
      const mic = await openMicrophone(context, (samples) => this.onMicChunk(samples));
      ownedMic = mic;
      if (generation !== this.micGeneration) {
        throw new Error("microphone start cancelled");
      }
      this.mic = mic;
      const id = this.nextId++;
      this.micSessionId = id;
      const started = this.expect(id);
      this.worker.postMessage({
        type: "session-start",
        id,
        language: sessionLanguage,
        beam: this.beam
      });
      await started;
      if (generation !== this.micGeneration) {
        throw new Error("microphone start cancelled");
      }
      this.micReady = true;
      const buffered = this.pendingMicChunks;
      this.pendingMicChunks = [];
      this.pendingMicSamples = 0;
      for (const chunk of buffered) this.postChunk(chunk);
      this.emitState("listening");
    } catch (error) {
      const err = asError(error);
      if (generation !== this.micGeneration) {
        if (ownedMic) await stopOwned();
        else await closeContext();
        if (closeToken !== this.closeCount) throw new Error("client closed");
        if (startEpoch !== this.operationEpoch) {
          throw this.operationError ?? new Error("worker failed");
        }
        return;
      }
      this.micActive = false;
      this.micReady = false;
      this.pendingMicChunks = [];
      this.pendingMicSamples = 0;
      if (ownedMic) await stopOwned();
      else await closeContext();
      if (generation !== this.micGeneration) {
        if (this.micStartSlot !== slot) this.releaseMicStartSlot(slot);
        if (closeToken !== this.closeCount) throw new Error("client closed");
        if (startEpoch !== this.operationEpoch) {
          throw this.operationError ?? new Error("worker failed");
        }
        return;
      }
      this.releaseMicStartSlot(slot, false);
      this.reportFailure(err);
      this.scheduleIdle();
      throw err;
    } finally {
      if (generation === this.micGeneration) this.releaseMicStartSlot(slot);
    }
  }
  /** Stop the microphone and return the final transcript. */
  stopMicrophone() {
    this.micStopCount++;
    if (this.micStopPromise) return this.micStopPromise;
    if (!this.micActive && !this.mic) return Promise.resolve(this.transcript);
    const promise = this.doStopMicrophone();
    const tracked = promise.finally(() => {
      if (this.micStopPromise === tracked) {
        this.micStopPromise = null;
        this.scheduleIdle();
      }
    });
    this.micStopPromise = tracked;
    this.clearIdleTimer();
    return tracked;
  }
  async doStopMicrophone() {
    const generation = ++this.micGeneration;
    const sessionId = this.micSessionId;
    const startSlot = this.micStartSlot;
    const mic = this.mic;
    const pendingContext = this.micContext;
    this.mic = null;
    this.micActive = false;
    this.micReady = false;
    this.pendingMicChunks = [];
    this.pendingMicSamples = 0;
    try {
      let pendingClose = null;
      if (pendingContext && (!mic || pendingContext !== mic.context)) {
        if (this.micContext === pendingContext) this.micContext = null;
        pendingClose = pendingContext.close().catch(() => {
        });
      }
      if (mic) {
        this.micDraining = true;
        await mic.stop().catch(() => {
        });
        this.micDraining = false;
        if (this.micContext === mic.context) this.micContext = null;
      }
      if (pendingClose) await pendingClose;
      if (generation !== this.micGeneration) return this.transcript;
      if (this.worker && this.workerReady) {
        const id = this.nextId++;
        const finished = this.expect(id);
        this.worker.postMessage({
          type: "session-stop",
          id,
          sessionId: sessionId ?? 0
        });
        try {
          await finished;
        } catch (error) {
          if (generation === this.micGeneration && this.state !== "error") {
            const err = asError(error);
            if (this.worker && this.workerReady) this.terminateWorker(err);
            this.reportFailure(err);
          }
        }
      }
    } finally {
      this.micDraining = false;
      if (startSlot) this.releaseMicStartSlot(startSlot);
      if (generation === this.micGeneration) {
        this.micActive = false;
        this.micReady = false;
        this.pendingMicChunks = [];
        this.pendingMicSamples = 0;
        this.micSessionId = null;
        if (this.state !== "error" && this.state !== "ready" && this.state !== "idle" && (this.inFlight === 0 || this.state === "listening")) {
          this.emitState(this.worker && this.workerReady ? "ready" : "idle");
        }
        this.scheduleIdle();
      }
    }
    return this.transcript;
  }
  /** Decode a file at 16 kHz mono and transcribe it with the worker's full-context pass. */
  async transcribeFile(file, language) {
    if (this.transcribingFile) throw new Error("a file is already being transcribed");
    const closeToken = this.closeCount;
    const epoch = this.operationEpoch;
    const sessionLanguage = engineLanguage(language);
    this.transcribingFile = true;
    let fileFinished = false;
    let operationStarted = false;
    this.inFlight++;
    this.clearIdleTimer();
    try {
      await checkAudioFileLimits(file, this.maxFileSeconds, this.maxFileBytes);
      this.checkCancelled(closeToken, epoch);
      if (this.micActive || this.mic || this.micStopPromise) await this.stopMicrophone();
      this.checkCancelled(closeToken, epoch);
      this.resetTranscript(language);
      this.checkCancelled(closeToken, epoch);
      operationStarted = true;
      this.emitState("preparing");
      this.checkCancelled(closeToken, epoch);
      await this.loadWorker(language, closeToken);
      this.checkCancelled(closeToken, epoch);
      this.emitState("transcribing");
      this.checkCancelled(closeToken, epoch);
      const samples = await decodeAudioFileContents(file, this.maxFileSeconds);
      this.checkCancelled(closeToken, epoch);
      if (!this.worker || !this.workerReady) throw new Error("worker is not ready");
      const id = this.nextId++;
      const done = this.expect(id);
      this.worker.postMessage(
        {
          type: "transcribe-file",
          id,
          language: sessionLanguage,
          beam: this.beam,
          samples
        },
        [samples.buffer]
      );
      try {
        await done;
      } catch (error) {
        if (this.worker && this.workerReady) this.terminateWorker(asError(error));
        throw error;
      }
      if (closeToken === this.closeCount && epoch === this.operationEpoch) {
        this.transcribingFile = false;
        fileFinished = true;
      }
      const transcript = this.transcript;
      this.emitState("ready");
      return transcript;
    } catch (error) {
      const err = asError(error);
      if (operationStarted && closeToken === this.closeCount && epoch === this.operationEpoch) {
        this.transcribingFile = false;
        fileFinished = true;
        this.reportFailure(err);
      }
      throw err;
    } finally {
      this.finishOperation(closeToken);
      if (!fileFinished && closeToken === this.closeCount && epoch === this.operationEpoch) {
        this.transcribingFile = false;
      }
    }
  }
  /** Ask the worker for its build, thread count and current linear memory size. */
  async getStats() {
    if (!this.worker || !this.workerReady) throw new Error("worker is not running");
    const closeToken = this.closeCount;
    const epoch = this.operationEpoch;
    this.inFlight++;
    this.clearIdleTimer();
    try {
      const id = this.nextId++;
      const response = this.expect(id);
      this.worker.postMessage({ type: "stats", id });
      let stats;
      try {
        stats = await response;
      } catch (error) {
        const err = asError(error);
        if (closeToken === this.closeCount && epoch !== this.operationEpoch) {
          this.reportFailure(err);
        }
        throw err;
      }
      if (this.lastLanguage && stats.language !== this.lastLanguage) {
        return { ...stats, language: this.lastLanguage };
      }
      return stats;
    } finally {
      this.finishOperation(closeToken);
    }
  }
  /** Stop capture, terminate the worker and release its wasm memory. */
  async close() {
    this.closeCount++;
    this.inFlight = 0;
    this.clearIdleTimer();
    this.micGeneration++;
    const startSlot = this.micStartSlot;
    this.micStartSlot = null;
    const mic = this.mic;
    this.mic = null;
    const pendingContext = this.micContext;
    this.micContext = null;
    this.micActive = false;
    this.micReady = false;
    this.micSessionId = null;
    this.transcribingFile = false;
    this.pendingMicChunks = [];
    this.pendingMicSamples = 0;
    this.terminateWorker(new Error("client closed"));
    if (startSlot) this.releaseMicStartSlot(startSlot);
    if (this.state !== "idle") this.emitState("idle");
    if (mic) await mic.stop().catch(() => {
    });
    if (pendingContext && (!mic || pendingContext !== mic.context)) {
      await pendingContext.close().catch(() => {
      });
    }
  }
  async loadWorker(language, closeToken) {
    const modelFile = assetForLanguage(language).file;
    for (; ; ) {
      if (closeToken !== this.closeCount) throw new Error("client closed");
      if (this.initPromise) {
        if (this.initLanguage === modelFile) {
          const stats = await this.initPromise;
          if (closeToken !== this.closeCount) throw new Error("client closed");
          return stats.language === language ? stats : { ...stats, language };
        }
        await this.initPromise.catch(() => {
        });
        continue;
      }
      if (this.worker && this.workerLanguage === modelFile && this.workerReady) {
        const stats = this.workerStats;
        return stats.language === language ? stats : { ...stats, language };
      }
      if (this.worker) this.terminateWorker();
      const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
      this.worker = worker;
      this.workerLanguage = modelFile;
      this.workerReady = false;
      worker.onmessage = (event) => {
        if (this.worker === worker) this.onWorkerMessage(event.data);
      };
      worker.onerror = (event) => {
        event.preventDefault();
        if (this.worker !== worker) return;
        this.handleFatalError(new Error(event.message || "worker failed"));
      };
      worker.onmessageerror = () => {
        if (this.worker !== worker) return;
        this.handleFatalError(new Error("worker message failed"));
      };
      const id = this.nextId++;
      const ready = this.expect(id);
      worker.postMessage({
        type: "init",
        id,
        language,
        threads: this.threads,
        cacheName: this.cacheName
      });
      const promise = ready.then((stats) => {
        if (this.worker === worker) {
          this.workerReady = true;
          this.workerStats = stats;
          this.scheduleIdle();
        }
        return stats;
      }).catch((error) => {
        if (this.worker === worker) this.terminateWorker(asError(error));
        throw asError(error);
      }).finally(() => {
        if (this.initPromise === promise) {
          this.initPromise = null;
          this.initLanguage = null;
        }
      });
      this.initPromise = promise;
      this.initLanguage = modelFile;
      return promise;
    }
  }
  onWorkerMessage(message) {
    switch (message.type) {
      case "ready": {
        const stats = {
          language: message.language,
          build: message.build,
          threads: message.threads,
          memoryBytes: message.memoryBytes
        };
        this.workerStats = stats;
        this.settle(message.id, stats);
        break;
      }
      case "progress":
        this.options.onProgress?.({
          kind: "download",
          asset: message.asset,
          loaded: message.loaded,
          total: message.total,
          cached: message.cached
        });
        break;
      case "session-started":
        this.settle(message.id, true);
        break;
      case "events":
        if (message.sessionId === this.micSessionId) {
          this.applyEvents(message.events);
          this.emitTranscript();
        }
        break;
      case "finished":
        if (message.sessionId === this.micSessionId) {
          this.applyEvents(message.events);
          this.openWords = [];
          this.tailWords = [];
          this.emitTranscript();
        }
        this.settle(message.id, true);
        break;
      case "file-words":
        this.finalWords.push(...message.words);
        this.openWords = [];
        this.tailWords = [];
        this.emitTranscript();
        this.options.onProgress?.({ kind: "transcribe", progress: message.progress });
        break;
      case "file-done":
        this.finalWords = message.words.slice();
        this.openWords = [];
        this.tailWords = [];
        this.emitTranscript();
        this.settle(message.id, message.words.slice());
        break;
      case "stats": {
        const stats = {
          language: message.language,
          build: message.build,
          threads: message.threads,
          memoryBytes: message.memoryBytes
        };
        this.workerStats = stats;
        this.settle(message.id, stats);
        break;
      }
      case "error": {
        const error = new Error(message.message);
        if (message.id !== void 0 && this.pending.has(message.id)) {
          this.settleError(message.id, error);
        } else {
          this.handleFatalError(error);
        }
        break;
      }
    }
  }
  /** A worker error without a request id (failed session-push) ends the whole session and worker. */
  handleFatalError(error) {
    this.operationEpoch++;
    this.operationError = error;
    const mic = this.mic;
    const micContext = this.micContext;
    const startSlot = this.micStartSlot;
    this.micStartSlot = null;
    this.mic = null;
    this.micContext = null;
    this.micGeneration++;
    this.micActive = false;
    this.micReady = false;
    this.micSessionId = null;
    this.transcribingFile = false;
    this.pendingMicChunks = [];
    this.pendingMicSamples = 0;
    if (mic) void mic.stop().catch(() => {
    });
    if (micContext && (!mic || micContext !== mic.context)) {
      void micContext.close().catch(() => {
      });
    }
    this.terminateWorker(error);
    this.reportFailure(error);
    if (startSlot) this.releaseMicStartSlot(startSlot);
  }
  applyEvents(events) {
    for (const event of events) {
      switch (event.type) {
        case "commit":
          this.finalWords.push(...event.words);
          this.openWords = [];
          this.tailWords = [];
          break;
        case "replace":
          this.finalWords = event.words.slice();
          this.openWords = [];
          this.tailWords = [];
          break;
        case "partial":
          this.openWords = event.open.slice();
          this.tailWords = event.tail.slice();
          break;
        case "eou":
          break;
      }
    }
  }
  resetTranscript(language) {
    this.transcriptLanguage = language;
    this.lastLanguage = language;
    this.languageEpoch++;
    this.finalWords = [];
    this.openWords = [];
    this.tailWords = [];
    this.emitTranscript();
  }
  makeTranscript() {
    const words = [...this.finalWords, ...this.openWords, ...this.tailWords];
    const realWords = words.filter(
      (word) => word.text && word.text !== "\n" && word.text !== "\n\n"
    );
    return {
      text: formatWords(words),
      words: realWords,
      partial: this.openWords.length > 0 || this.tailWords.length > 0,
      language: this.transcriptLanguage
    };
  }
  emitTranscript() {
    this.options.onTranscript?.(this.makeTranscript());
  }
  onMicChunk(samples) {
    if (!this.micActive) {
      if (this.micDraining && this.workerReady) this.postChunk(samples);
      return;
    }
    if (!this.micReady || !this.worker || !this.workerReady) {
      this.pendingMicChunks.push(samples);
      this.pendingMicSamples += samples.length;
      while (this.pendingMicSamples > MAX_PENDING_MIC_SAMPLES && this.pendingMicChunks.length) {
        const dropped = this.pendingMicChunks.shift();
        this.pendingMicSamples -= dropped.length;
      }
      return;
    }
    this.postChunk(samples);
  }
  postChunk(samples) {
    if (!this.worker || this.micSessionId === null) return;
    this.worker.postMessage(
      { type: "session-push", sessionId: this.micSessionId, samples },
      [samples.buffer]
    );
  }
  expect(id) {
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve,
        reject
      });
    });
  }
  settle(id, value) {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    pending.resolve(value);
  }
  settleError(id, error) {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    pending.reject(error);
  }
  terminateWorker(error) {
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.onmessageerror = null;
      this.worker.terminate();
      this.worker = null;
    }
    this.workerReady = false;
    this.workerLanguage = null;
    this.workerStats = null;
    this.initPromise = null;
    this.initLanguage = null;
    for (const [, pending] of this.pending) {
      pending.reject(error ?? new Error("worker closed"));
    }
    this.pending.clear();
  }
  releaseMicStartSlot(slot, emitState = true) {
    if (slot.released) return;
    slot.released = true;
    if (this.micStartSlot === slot) this.micStartSlot = null;
    if (emitState) {
      this.finishOperation(slot.closeToken);
      return;
    }
    if (slot.closeToken === this.closeCount) {
      this.inFlight = Math.max(0, this.inFlight - 1);
    }
    this.scheduleIdle();
  }
  finishOperation(closeToken = this.closeCount) {
    if (closeToken !== this.closeCount) return;
    this.inFlight = Math.max(0, this.inFlight - 1);
    if (this.inFlight === 0 && !this.micActive && this.state === "preparing") {
      this.emitState(this.worker && this.workerReady ? "ready" : "idle");
    }
    this.scheduleIdle();
  }
  clearIdleTimer() {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }
  scheduleIdle() {
    this.clearIdleTimer();
    if (this.inFlight > 0 || this.micActive || this.micStopPromise) return;
    if (!this.worker || !this.workerReady) return;
    if (this.idleTimeoutMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.inFlight > 0 || this.micActive || !this.worker) return;
      this.terminateWorker();
      if (this.state !== "idle") this.emitState("idle");
    }, this.idleTimeoutMs);
  }
  emitState(state) {
    this.state = state;
    this.options.onState?.(state);
  }
  checkCancelled(closeToken, epoch) {
    if (closeToken !== this.closeCount) throw new Error("client closed");
    if (epoch !== this.operationEpoch) {
      throw this.operationError ?? new Error("worker failed");
    }
  }
  reportFailure(error) {
    if (this.lastReportedError === error) return;
    this.lastReportedError = error;
    this.emitState("error");
    this.reportError(error);
  }
  reportError(error) {
    this.options.onError?.(error);
  }
};

// src/widget.ts
function sortedLanguages() {
  return Object.keys(catalog.language_models).filter((code) => {
    try {
      engineLanguage(code);
      return true;
    } catch {
      return false;
    }
  }).sort((a, b) => a.localeCompare(b));
}
var HTMLElementBase = typeof HTMLElement === "undefined" ? class {
} : HTMLElement;
var OtolithClientElement = class extends HTMLElementBase {
  client = null;
  micPending = false;
  state = "idle";
  connectedBefore = false;
  micButton;
  statusEl;
  transcriptEl;
  valueEl = null;
  setStateAttribute(state) {
    this.dataset.state = state;
  }
  connectedCallback() {
    this.mount();
    this.micPending = false;
    const reconnect = this.connectedBefore;
    this.connectedBefore = true;
    this.initClient();
    this.state = "idle";
    this.transcriptEl.textContent = "";
    this.transcriptEl.dataset.partial = "false";
    this.setStateAttribute("idle");
    if (reconnect && this.valueEl) {
      this.valueEl.value = "";
      this.valueEl.dispatchEvent(new Event("input", { bubbles: true }));
    }
    this.statusEl.textContent = "Ready.";
    this.updateControls("idle");
  }
  disconnectedCallback() {
    this.micPending = false;
    const client = this.client;
    this.client = null;
    if (client) void client.close().catch(() => {
    });
  }
  initClient() {
    const idleTimeout = this.numberAttribute("idle-timeout");
    const threads = this.numberAttribute("threads");
    const holder = { client: null };
    const options = {
      onState: (state) => {
        if (this.client === holder.client) this.onState(state);
      },
      onTranscript: (transcript) => {
        if (this.client === holder.client) this.onTranscript(transcript);
      },
      onProgress: (progress) => {
        if (this.client === holder.client) this.onProgress(progress);
      },
      onError: (error) => {
        if (this.client === holder.client) this.showError(error);
      }
    };
    if (idleTimeout !== void 0) options.idleTimeoutMs = idleTimeout;
    if (threads !== void 0 && threads > 1) options.threads = threads;
    const client = new OtolithClient(options);
    holder.client = client;
    this.client = client;
  }
  numberAttribute(name) {
    const value = this.getAttribute(name);
    if (value === null || value === "") return void 0;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : void 0;
  }
  toggleMicrophone() {
    const client = this.client;
    if (!client || this.micPending) return Promise.resolve();
    this.micPending = true;
    this.micButton.disabled = true;
    const run = async () => {
      try {
        if (this.micButton.getAttribute("aria-pressed") === "true") {
          await client.stopMicrophone();
        } else {
          await client.startMicrophone(this.currentLanguage());
        }
      } catch (error) {
        if (this.client === client) {
          this.showError(error instanceof Error ? error : new Error(String(error)));
        }
      } finally {
        if (this.client === client) {
          this.micPending = false;
          const state = this.currentState();
          this.micButton.disabled = state === "preparing" || state === "transcribing";
        }
      }
    };
    return run();
  }
  currentState() {
    return this.state;
  }
  transcribeFile(file) {
    const client = this.client;
    if (!client) return Promise.resolve();
    const run = async () => {
      try {
        await client.transcribeFile(file, this.currentLanguage());
      } catch (error) {
        if (this.client === client) {
          this.showError(error instanceof Error ? error : new Error(String(error)));
        }
      }
    };
    return run();
  }
  onState(state) {
    const previous = this.state;
    this.state = state;
    this.setStateAttribute(state);
    if (state === "preparing") this.statusEl.textContent = "Preparing model\u2026";
    else if (state === "listening") this.statusEl.textContent = "Listening\u2026";
    else if (state === "transcribing") this.statusEl.textContent = "Transcribing\u2026";
    else if (state === "ready" || state === "idle") this.statusEl.textContent = "Ready.";
    else if (state === "error") this.statusEl.textContent = "Error.";
    this.updateControls(state);
    if (this.valueEl && (previous === "listening" || previous === "transcribing") && (state === "ready" || state === "idle")) {
      this.valueEl.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
  onTranscript(transcript) {
    this.transcriptEl.textContent = transcript.text;
    this.transcriptEl.dataset.partial = String(transcript.partial);
    if (this.valueEl) {
      this.valueEl.value = transcript.text;
      this.valueEl.dispatchEvent(new Event("input", { bubbles: true }));
    }
    this.dispatchEvent(new CustomEvent("otolith-transcript", { detail: transcript, bubbles: true }));
  }
  onProgress(progress) {
    if (progress.kind === "download") {
      const loaded = (progress.loaded / 1e6).toFixed(1);
      const total = (progress.total / 1e6).toFixed(1);
      if (progress.cached) {
        this.statusEl.textContent = `Loading cached ${progress.asset} (${total} MB)\u2026`;
      } else if (progress.loaded >= progress.total) {
        this.statusEl.textContent = `Downloaded ${progress.asset} (${total} MB)\u2026`;
      } else {
        this.statusEl.textContent = `Downloading ${progress.asset}: ${loaded} / ${total} MB\u2026`;
      }
    } else {
      this.statusEl.textContent = `Transcribing\u2026 ${Math.round(progress.progress * 100)}%`;
    }
  }
  showError(error) {
    this.statusEl.textContent = `Error: ${error.message}`;
  }
};
var OtolithTranscriberElement = class extends OtolithClientElement {
  rendered = false;
  select;
  fileInput;
  mount() {
    if (!this.rendered) this.render();
    this.select.value = this.initialLanguage();
  }
  currentLanguage() {
    return this.select.value;
  }
  initialLanguage() {
    const languages = sortedLanguages();
    const wanted = this.getAttribute("language");
    if (wanted) {
      const normalized = normalizeLanguage(wanted);
      const match = languages.find((code) => normalizeLanguage(code) === normalized);
      if (match) return match;
    }
    return languages.includes("en") ? "en" : languages[0] ?? "en";
  }
  render() {
    this.rendered = true;
    const id = `otolith-${++elementCount}`;
    const root = document.createElement("div");
    root.dataset.otolith = "root";
    const languageLabel = document.createElement("label");
    languageLabel.htmlFor = `${id}-language`;
    languageLabel.append("Language ");
    const select = document.createElement("select");
    select.id = `${id}-language`;
    select.dataset.language = "";
    for (const language of sortedLanguages()) {
      const option = document.createElement("option");
      option.value = language;
      option.textContent = language;
      select.append(option);
    }
    languageLabel.append(select);
    const fileLabel = document.createElement("label");
    fileLabel.htmlFor = `${id}-file`;
    fileLabel.append("Audio file ");
    const fileInput = document.createElement("input");
    fileInput.id = `${id}-file`;
    fileInput.type = "file";
    fileInput.accept = "audio/*,.wav,.mp3,.m4a,.flac,.ogg,.webm,.opus";
    fileInput.dataset.file = "";
    fileLabel.append(fileInput);
    const micButton = document.createElement("button");
    micButton.type = "button";
    micButton.dataset.mic = "";
    micButton.textContent = "Start microphone";
    micButton.setAttribute("aria-pressed", "false");
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    status.dataset.status = "";
    status.textContent = "Ready.";
    const section = document.createElement("section");
    section.setAttribute("aria-label", "Transcript");
    const transcript = document.createElement("p");
    transcript.dataset.transcript = "";
    transcript.setAttribute("aria-live", "polite");
    transcript.setAttribute("aria-atomic", "true");
    section.append(transcript);
    root.append(languageLabel, fileLabel, micButton, status, section);
    this.append(root);
    this.select = select;
    this.fileInput = fileInput;
    this.micButton = micButton;
    this.statusEl = status;
    this.transcriptEl = transcript;
    micButton.addEventListener("click", () => {
      void this.toggleMicrophone();
    });
    fileInput.addEventListener("change", () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (file) void this.transcribeFile(file);
    });
  }
  updateControls(state) {
    const busy = state === "preparing" || state === "transcribing";
    const listening = state === "listening";
    this.select.disabled = busy || listening;
    this.fileInput.disabled = busy || listening;
    this.micButton.disabled = busy;
    this.micButton.textContent = listening ? "Stop microphone" : "Start microphone";
    this.micButton.setAttribute("aria-pressed", listening ? "true" : "false");
  }
};
var OtolithMicElement = class extends OtolithClientElement {
  mount() {
    const button = this.querySelector("[data-mic]");
    const status = this.querySelector("[data-status]");
    const transcript = this.querySelector("[data-transcript]");
    if (!button || !status || !transcript) {
      throw new Error("otolith-mic requires [data-mic], [data-status] and [data-transcript] children");
    }
    this.statusEl = status;
    this.transcriptEl = transcript;
    this.valueEl = this.querySelector("[data-otolith-value]");
    if (this.micButton !== button) {
      this.micButton = button;
      button.addEventListener("click", () => {
        void this.toggleMicrophone();
      });
    }
  }
  currentLanguage() {
    return this.getAttribute("language")?.trim() || "en";
  }
  setStateAttribute(state) {
    this.statusEl.dataset.state = state;
  }
  updateControls(state) {
    const busy = state === "preparing" || state === "transcribing";
    const listening = state === "listening";
    this.micButton.disabled = busy;
    this.micButton.textContent = listening ? "Stop microphone" : "Start microphone";
    this.micButton.setAttribute("aria-pressed", listening ? "true" : "false");
  }
};
var OtolithFileElement = class extends OtolithClientElement {
  fileInput = null;
  mount() {
    const input = this.querySelector("[data-file]");
    const status = this.querySelector("[data-status]");
    const transcript = this.querySelector("[data-transcript]");
    if (!input || !status || !transcript) {
      throw new Error("otolith-file requires [data-file], [data-status] and [data-transcript] children");
    }
    this.statusEl = status;
    this.transcriptEl = transcript;
    this.valueEl = this.querySelector("[data-otolith-value]");
    if (this.fileInput !== input) {
      this.fileInput = input;
      input.addEventListener("change", () => {
        const file = input.files?.[0];
        input.value = "";
        if (file) void this.transcribeFile(file);
      });
    }
  }
  currentLanguage() {
    return this.getAttribute("language")?.trim() || "en";
  }
  setStateAttribute(state) {
    this.statusEl.dataset.state = state;
  }
  updateControls(state) {
    const busy = state === "preparing" || state === "transcribing";
    const listening = state === "listening";
    if (this.fileInput) this.fileInput.disabled = busy || listening;
  }
};
var elementCount = 0;
function defineOtolithTranscriber(tag = "otolith-transcriber") {
  if (typeof customElements === "undefined") return;
  if (!customElements.get(tag)) customElements.define(tag, OtolithTranscriberElement);
}
function defineOtolithComponents() {
  if (typeof customElements === "undefined") return;
  if (!customElements.get("otolith-mic")) {
    customElements.define("otolith-mic", OtolithMicElement);
  }
  if (!customElements.get("otolith-file")) {
    customElements.define("otolith-file", OtolithFileElement);
  }
}

// src/index.ts
defineOtolithTranscriber();
defineOtolithComponents();
export {
  DEFAULT_CACHE_NAME,
  ModelCache,
  OtolithClient,
  OtolithFileElement,
  OtolithMicElement,
  OtolithTranscriberElement,
  SAMPLE_RATE,
  assetForFile,
  assetForLanguage,
  assetUrl,
  catalog,
  decodeAudioFile,
  defineOtolithComponents,
  defineOtolithTranscriber,
  engineLanguage,
  formatWords,
  gunzip,
  normalizeLanguage,
  sha256Hex
};
//# sourceMappingURL=index.js.map
