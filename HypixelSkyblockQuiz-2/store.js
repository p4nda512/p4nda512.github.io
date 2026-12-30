// クイズの保存・読み込みとデザイン（テーマ）の共通処理。
// エディタ : このブラウザ（IndexedDB）に保存・読み込み（フォルダのファイルには書き込まない）
// 公開ページ（index.html） : 同じフォルダの quiz-data.js・design-data.js だけを表示
// claude.ai の共有リンクで開いたとき : 共有データベースに保存（全員に反映）、画像はアップロード
window.QuizStore = (() => {
  const DOC = "quiz/main";
  // 保存データはフォルダごとに分ける（同じサイト内に複数のクイズを置いても混ざらないように）
  const FOLDER = location.pathname.replace(/[^/]*$/, "");
  const KEY = "quiz:" + FOLDER;
  const LS_KEY = "quiz-maker:" + FOLDER;
  const clone = o => JSON.parse(JSON.stringify(o));
  const wait = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r(null), ms))]);
  const hasClaude = () => !!(window.claude && typeof window.claude.use === "function");

  let dbP, assetsP;
  const getDb = () => hasClaude() ? (dbP = dbP || wait(window.claude.use("db").catch(() => null), 8000)) : Promise.resolve(null);
  const getAssets = () => hasClaude() ? (assetsP = assetsP || wait(window.claude.use("assets").catch(() => null), 8000)) : Promise.resolve(null);

  // ---- IndexedDB（使えなければ localStorage） ----
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open("quiz-maker", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function kv(mode, fn) {
    const d = await idb();
    return new Promise((res, rej) => {
      const t = fn(d.transaction("kv", mode).objectStore("kv"));
      t.onsuccess = () => res(t.result);
      t.onerror = () => rej(t.error);
    });
  }
  const local = {
    async get() {
      // 以前の保存データ（フォルダ分け前）があれば引き継ぐ
      let v = null;
      try { v = await kv("readonly", s => s.get(KEY)); } catch {}
      // IndexedDB に保存できず localStorage に退避したデータも読む
      if (!v) { try { const t = localStorage.getItem(LS_KEY); v = t ? JSON.parse(t) : null; } catch {} }
      return v || null;
    },
    async set(v) {
      try { await kv("readwrite", s => s.put(v, KEY)); }
      catch { localStorage.setItem(LS_KEY, JSON.stringify(v)); }
    },
    async del() {
      try { await kv("readwrite", s => s.delete(KEY)); } catch {}
      try { localStorage.removeItem(LS_KEY); } catch {}
    }
  };

  // ---- ファイルのデータ ----
  // quiz-data.js（クイズ内容：window.QUIZ）と design-data.js（デザイン：window.QUIZ_DESIGN）を合わせる。
  // design-data.js があればそちらのデザインを優先（古い quiz-data.js に theme が入っていても上書き）。
  function fileData() {
    const d = clone(window.QUIZ || {});
    const g = window.QUIZ_DESIGN;
    if (g) { if (g.theme) d.theme = clone(g.theme); if (g.layout) d.layout = g.layout; }
    return d;
  }
  // クイズ内容とデザインに分ける
  const DESIGN_KEYS = ["layout", "theme"];
  function splitDesign(d) {
    const content = clone(d), design = {};
    for (const k of DESIGN_KEYS) { if (k in content) design[k] = content[k]; delete content[k]; }
    return { content, design };
  }

  // 行頭の <left> <center> <right> で、その行の揃え方を指定できる
  const ALIGN_RE = /^\s*<(left|center|right)>\s*/i;
  function plain(text) { return String(text || "").split("\n").map(l => l.replace(ALIGN_RE, "")).join("\n"); }
  function setAligned(el, text) {
    el.replaceChildren();
    let any = false;
    for (const line of String(text || "").split("\n")) {
      const m = ALIGN_RE.exec(line), s = document.createElement("span");
      s.className = "ln";
      if (m) { s.style.textAlign = m[1].toLowerCase(); any = true; }
      s.textContent = (m ? line.slice(m[0].length) : line) || "\u200b";   // 空行も高さを保つ
      el.append(s);
    }
    el.classList.toggle("aligned", any);
  }

  // ---- 読み込み・保存 ----
  // 公開ページ（index.html）が使うのは、同じフォルダの quiz-data.js と design-data.js だけ
  function loadFiles() { return normalize(fileData()); }
  async function load() {
    const db = await getDb();
    if (db) {
      try {
        const snap = await wait(db.doc(DOC).get(), 10000);
        if (snap && snap.exists) return { data: normalize(JSON.parse(snap.data().json)), where: "shared" };
        if (snap) return { data: normalize(fileData()), where: "shared" };
      } catch {}
    }
    // エディタはブラウザの保存データ（②）だけを使う。まだ何もなければ、エディタのフォルダのファイルを最初の内容にする
    const v = await local.get();
    if (v) { const d = clone(v); delete d.__files; delete d.__written; return { data: normalize(d), where: "local" }; }
    return { data: normalize(fileData()), where: hasClaude() ? "none" : "local" };
  }

  async function save(data) {
    const db = await getDb();
    if (db) {
      await db.doc(DOC).set({ json: JSON.stringify(data), updatedAt: new Date().toISOString() });
      return "shared";
    }
    await local.set(clone(data));
    return "local";
  }

  async function clear() {
    const db = await getDb();
    if (db) { try { await db.doc(DOC).delete(); } catch {} }
    await local.del();
  }

  // ---- 画像 ----
  const readUrl = blob => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
  // 大きな写真は縮小（ドット絵やSVG・小さい画像はそのまま）
  async function shrink(file) {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size < 1.2e6) return file;
    const bmp = await createImageBitmap(file);
    const max = 1920, k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise(r => c.toBlob(r, "image/webp", 0.88)) || file;
  }
  async function putImage(file) {
    if (!file || !/^image\//.test(file.type)) throw new Error("画像ファイルを選んでください");
    const small = await shrink(file);
    const assets = await getAssets();
    if (assets) {
      const r = await assets.upload(small);
      return r.url || "/_blob/" + r.id;
    }
    return readUrl(small);
  }

  // ---- デザイン ----
  const FIELDS = [
    { g: "全体", k: "bg", v: "--bg", label: "背景" },
    { g: "全体", k: "ink", v: "--ink", label: "文字" },
    { g: "全体", k: "sub", v: "--sub", label: "補助の文字" },
    { g: "ヘッダー・ボタン", k: "brand", v: "--brand", label: "ヘッダー・ボタン" },
    { g: "ヘッダー・ボタン", k: "brandInk", v: "--brand-ink", label: "その上の文字" },
    { g: "ヘッダー・ボタン", k: "brandText", v: "--brand-text", label: "枠線ボタン・点数" },
    { g: "問題", k: "q", v: "--q", label: "問題文の文字" },
    { g: "問題", k: "card", v: "--card", label: "画像の背景" },
    { g: "選択肢", k: "choiceBg", v: "--choice-bg", label: "背景" },
    { g: "選択肢", k: "choiceInk", v: "--choice-ink", label: "文字" },
    { g: "選択肢", k: "line", v: "--line", label: "枠線" },
    { g: "正解・不正解", k: "ok", v: "--ok", label: "正解の色" },
    { g: "正解・不正解", k: "okBg", v: "--ok-bg", label: "正解の背景" },
    { g: "正解・不正解", k: "ng", v: "--ng", label: "不正解の色" },
    { g: "正解・不正解", k: "ngBg", v: "--ng-bg", label: "不正解の背景" },
    { g: "解説", k: "expBg", v: "--exp-bg", label: "解説欄の背景" },
    { g: "解説", k: "expInk", v: "--exp-ink", label: "解説の文字" }
  ];

  const FONTS = {
    "Zen Kaku Gothic New": "400;700", "M PLUS Rounded 1c": "400;800", "Noto Sans JP": "400;700",
    "Noto Serif JP": "400;700", "Zen Maru Gothic": "400;700", "Kosugi Maru": "", "Kiwi Maru": "400;500",
    "DotGothic16": "", "Mochiy Pop One": "", "Dela Gothic One": "", "RocknRoll One": "", "Reggae One": "",
    "Yusei Magic": "", "Shippori Mincho": "400;700", "Hachi Maru Pop": "", "Klee One": "400;600",
    // 英字向け（Google ドキュメントのフォント一覧にもあるもの）。日本語部分は他のフォントで表示されます
    "Roboto": "400;700", "Open Sans": "400;700", "Lato": "400;700", "Montserrat": "400;700",
    "Oswald": "400;700", "Merriweather": "400;700", "Lora": "400;700", "Playfair Display": "400;700",
    "Caveat": "400;700", "Lobster": "", "Pacifico": "", "Press Start 2P": ""
  };

  // 端末に入っているフォント（Google ドキュメントの標準フォントなど）。
  // ファイルは配信せず名前で指定するだけ。見る人の端末に無い場合は、右側の代わりのフォントで表示されます。
  const SYSTEM_FONTS = {
    "Arial": 'Arial, Helvetica, "Liberation Sans", sans-serif',
    "Verdana": "Verdana, Geneva, sans-serif",
    "Trebuchet MS": '"Trebuchet MS", Helvetica, sans-serif',
    "Times New Roman": '"Times New Roman", Times, "Liberation Serif", serif',
    "Georgia": "Georgia, serif",
    "Courier New": '"Courier New", Courier, monospace',
    "Comic Sans MS": '"Comic Sans MS", "Comic Sans", cursive',
    "Impact": "Impact, Haettenschweiler, sans-serif",
    "メイリオ": 'Meiryo, "Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif',
    "游ゴシック": '"Yu Gothic", YuGothic, "Hiragino Sans", sans-serif',
    "游明朝": '"Yu Mincho", YuMincho, "Hiragino Mincho ProN", serif',
    "MS ゴシック": '"MS Gothic", "Osaka-Mono", monospace',
    "MS 明朝": '"MS Mincho", "Hiragino Mincho ProN", serif',
    "ヒラギノ角ゴ": '"Hiragino Sans", "Hiragino Kaku Gothic ProN", Meiryo, sans-serif',
    "ヒラギノ明朝": '"Hiragino Mincho ProN", "Yu Mincho", serif'
  };
  const fontStack = name => SYSTEM_FONTS[name] || `"${name}", "Zen Kaku Gothic New", sans-serif`;

  const PRESETS = {
    "スタンダード": {
      bg: "#ffffff", ink: "#151821", sub: "#5b6170", brand: "#2357e8", brandInk: "#ffffff", brandText: "#2357e8",
      q: "#151821", card: "#f3f4f7", choiceBg: "#ffffff", choiceInk: "#151821", line: "#dfe2e8",
      ok: "#0f8a4a", okBg: "#e3f6ea", ng: "#d1342b", ngBg: "#fde7e5", expBg: "#f3f4f7", expInk: "#151821",
      titleFont: "M PLUS Rounded 1c", bodyFont: "Zen Kaku Gothic New", choiceFont: "Zen Kaku Gothic New", questionFont: "Zen Kaku Gothic New", expFont: "Zen Kaku Gothic New", scale: 1, radius: 12
    },
    "ナイト": {
      bg: "#10131a", ink: "#eef0f5", sub: "#a3a9b8", brand: "#3b6cff", brandInk: "#ffffff", brandText: "#8fb0ff",
      q: "#eef0f5", card: "#191d27", choiceBg: "#151924", choiceInk: "#eef0f5", line: "#2f3542",
      ok: "#3ccf7f", okBg: "#143524", ng: "#ff6b60", ngBg: "#3a1917", expBg: "#191d27", expInk: "#eef0f5",
      titleFont: "M PLUS Rounded 1c", bodyFont: "Zen Kaku Gothic New", choiceFont: "Zen Kaku Gothic New", questionFont: "Zen Kaku Gothic New", expFont: "Zen Kaku Gothic New", scale: 1, radius: 12
    },
    "ブロック": {
      bg: "#2b2b2b", ink: "#f0f0f0", sub: "#b4b4b4", brand: "#3d7a2a", brandInk: "#ffffff", brandText: "#8fd16a",
      q: "#ffffff", card: "#1a0d22", choiceBg: "#3a3a3a", choiceInk: "#ffffff", line: "#5c5c5c",
      ok: "#55ff55", okBg: "#1f3d1f", ng: "#ff5555", ngBg: "#4a1f1f", expBg: "#1e1e1e", expInk: "#f0f0f0",
      titleFont: "DotGothic16", bodyFont: "DotGothic16", choiceFont: "DotGothic16", questionFont: "DotGothic16", expFont: "DotGothic16", scale: 1, radius: 2
    },
    "ポップ": {
      bg: "#fff5f8", ink: "#2a1b3d", sub: "#7a6a8a", brand: "#ff4f8b", brandInk: "#ffffff", brandText: "#e0306f",
      q: "#2a1b3d", card: "#ffe3ee", choiceBg: "#ffffff", choiceInk: "#2a1b3d", line: "#ffc2d6",
      ok: "#00a37a", okBg: "#d9f7ec", ng: "#e5484d", ngBg: "#ffe4e4", expBg: "#ffffff", expInk: "#2a1b3d",
      titleFont: "Mochiy Pop One", bodyFont: "Zen Maru Gothic", choiceFont: "Zen Maru Gothic", questionFont: "Zen Maru Gothic", expFont: "Zen Maru Gothic", scale: 1, radius: 20
    }
  };

  const loadedFonts = new Set();
  function loadFont(name) {
    if (!name || loadedFonts.has(name) || !(name in FONTS)) return;
    loadedFonts.add(name);
    const w = FONTS[name];
    const l = document.createElement("link");
    l.rel = "stylesheet";
    l.href = "https://fonts.googleapis.com/css2?family=" + name.replace(/ /g, "+") + (w ? ":wght@" + w : "") + "&display=swap";
    document.head.append(l);
  }

  // 文字ごとの大きさ（倍率、1 = 標準）
  const SIZES = { sizeTitle: "--fs-title", sizeQ: "--fs-q", sizeChoice: "--fs-choice", sizeExp: "--fs-exp", sizeBody: "--fs-body" };
  // 文字ごとの太字（オンのとき／オフのときの太さ）
  const BOLDS = { boldTitle: ["--fw-title", 800, 400], boldQ: ["--fw-q", 700, 400], boldChoice: ["--fw-choice", 700, 500], boldExp: ["--fw-exp", 700, 400], boldBody: ["--fw-body", 700, 400] };
  // 初期値（↺ボタンで戻す値）：スタンダードのデザイン＋文字の大きさはすべて100%
  const defaultTheme = () => Object.assign({}, PRESETS["スタンダード"], { chroma: false, chromaSat: 50, chromaSatMax: 90, chromaLight: 45, chromaLightMax: 75, sizeTitle: 1, sizeQ: 1, sizeChoice: 1, sizeExp: 1, sizeBody: 1,
    boldTitle: true, boldQ: true, boldChoice: false, boldExp: false, boldBody: false,
    choiceSize: 1, choiceTiles: false, sizeTile: 1, qBottom: 12, expTop: 50, figH: 46 });

  function applyTheme(t, el = document.documentElement) {
    if (!t) return;
    for (const f of FIELDS) if (t[f.k]) el.style.setProperty(f.v, t[f.k]);
    loadFont(t.titleFont); loadFont(t.bodyFont);
    if (t.titleFont) el.style.setProperty("--font-title", fontStack(t.titleFont));
    if (t.bodyFont) el.style.setProperty("--font-body", fontStack(t.bodyFont));
    for (const [k, v] of [["choiceFont", "--font-choice"], ["questionFont", "--font-q"], ["expFont", "--font-exp"]]) {
      loadFont(t[k]);
      el.style.setProperty(v, fontStack(t[k] || t.bodyFont));
    }
    el.style.setProperty("--fs", t.scale || 1);
    for (const [k, v] of Object.entries(SIZES)) el.style.setProperty(v, t[k] || 1);
    for (const [k, [v, on, off]] of Object.entries(BOLDS)) el.style.setProperty(v, t[k] ? on : off);
    el.style.setProperty("--r", (t.radius ?? 12) + "px");
    el.style.setProperty("--q-b", t.qBottom ?? 12);     // レイアウトE：問題文の下端の位置（画面の高さの%）
    el.style.setProperty("--exp-top", t.expTop ?? 50);  // レイアウトE：解説欄の上端の位置（画面の高さの%）
    el.style.setProperty("--fig-h", t.figH ?? 46);    // レイアウトE：画像枠の高さ（画面の高さの%）
    el.style.setProperty("--ch-s", t.choiceSize ?? 1);
    el.classList.toggle("tiles", !!t.choiceTiles);
    el.style.setProperty("--fs-tile", t.sizeTile ?? 1);    // タイルのときの選択肢の文字の大きさ        // 試験的：選択肢を2×2の色付きタイルにする   // 選択肢のボックスの大きさ（高さ・余白・文字をまとめて拡大縮小）
    el.style.colorScheme = isDark(t.bg) ? "dark" : "light";
  }
  function isDark(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
    if (!m) return false;
    const n = parseInt(m[1], 16);
    return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) < 128;
  }

  // データの形を整える（古い形式や欠けた項目を補う）
  const PAGE_DEFAULTS = {
    pass: { title: "合格！", message: "おめでとうございます！\n{問題数}問中{正解数}問正解（{正答率}%）でした。", image: "" },
    fail: { title: "不合格…", message: "{問題数}問中{正解数}問正解（{正答率}%）でした。\n合格ラインは{合格ライン}%です。もう一度挑戦してみましょう！", image: "" }
  };
  const page = (p, def) => ({
    title: p && typeof p.title === "string" ? p.title : def.title,
    message: p && typeof p.message === "string" ? p.message : def.message,
    image: (p && p.image) || ""
  });

  // PC版（横長画面）のレイアウト候補。スマホなど縦長の画面は共通
  const LAYOUTS = {
    a: { name: "標準", note: "左に問題文と画像、右に選択肢と解説。画面いっぱいに広げる" },
    b: { name: "コンパクト", note: "標準と同じ並びで、中身の大きさに合わせて中央に寄せる" },
    c: { name: "上下", note: "上に問題文と画像、下に選択肢（2×2）と解説を横に並べる" },
    d: { name: "画像左", note: "左に画像だけ、右に問題文・選択肢・解説" },
    e: { name: "問題文が上", note: "上に問題文、下の左右に画像と選択肢・解説" },
    f: { name: "画像左・解説左下", note: "左に画像とその下に解説、右に問題文と選択肢（Dの変化形）" },
    g: { name: "問題文が上・解説左下", note: "上に問題文、左に画像とその下に解説、右に選択肢（Eの変化形）" },
    h: { name: "カード", note: "1枚のカードに問題文・画像・選択肢をまとめ、解説は下に横長（Bの変化形）" },
    i: { name: "3列", note: "上に問題文、下に画像・選択肢・解説を3列に並べる（ワイド画面向け）" }
  };

  // 選択肢のフォントが未設定（以前のデータ）なら本文と同じにする
  function withChoiceFont(t, raw) {
    // 選択肢・問題文・解説のフォントが未設定（以前のデータ）なら本文と同じにする
    for (const k of ["choiceFont", "questionFont", "expFont"]) if (!raw || !raw[k]) t[k] = t.bodyFont;
    return t;
  }

  function normalize(d) {
    d = d || {};
    const qs = Array.isArray(d.questions) ? d.questions : [];
    const rate = Number(d.passRate);
    return {
      title: d.title || "クイズ",
      description: d.description || "",
      cover: d.cover || "",
      shuffleQuestions: d.shuffleQuestions !== false,
      shuffleChoices: d.shuffleChoices !== false,
      layout: LAYOUTS[d.layout] ? d.layout : "e",
      passRate: Number.isFinite(rate) ? Math.min(100, Math.max(0, Math.round(rate))) : 70,
      pass: page(d.pass, PAGE_DEFAULTS.pass),
      fail: page(d.fail, PAGE_DEFAULTS.fail),
      theme: withChoiceFont(Object.assign(defaultTheme(), d.theme || {}), d.theme),
      questions: qs.map(q => ({
        // 画像は複数可（古い形式の image 1枚にも対応）
        images: (Array.isArray(q.images) ? q.images : q.image ? [q.image] : []).filter(Boolean),
        question: q.question || "",
        choices: [0, 1, 2, 3].map(i => (q.choices && q.choices[i]) || ""),
        answer: Math.min(3, Math.max(0, q.answer | 0)),
        explanation: q.explanation || ""
      }))
    };
  }

  // 合格に必要な正解数（合格ライン％から計算、切り上げ）
  const passNeed = (total, rate) => Math.ceil((total * rate) / 100 - 1e-9);
  // メッセージの {正解数} などを置き換える
  const fill = (text, v) => String(text || "").replace(/\{(正解数|問題数|正答率|合格ライン|合格に必要な数)\}/g, (m, k) => (k in v ? v[k] : m));

  return { load, save, clear, putImage, applyTheme, normalize, passNeed, fill, FIELDS, LAYOUTS, SIZES, BOLDS, defaultTheme, PAGE_DEFAULTS, DEFAULT_LAYOUT: "e", DEFAULT_PASS_RATE: 70, FONTS, SYSTEM_FONTS, fontStack, PRESETS, hasClaude, clone, fileData, loadFiles, plain, setAligned, splitDesign, DESIGN_KEYS };
})();
