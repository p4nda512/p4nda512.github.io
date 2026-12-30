{
  const $ = id => document.getElementById(id);
  const shuffle = a => {
    a = a.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  let Q = null;          // クイズデータ
  let preview = false;   // エディタのプレビューとして表示中
  let S = { screen: "loading", order: [], maps: [], idx: 0, picks: [] };

  const hot = window.claude && window.claude.hot;
  if (hot) hot.snapshot(() => (preview ? {} : S));

  function show(name) {
    S.screen = name;
    for (const id of ["loading", "start", "play", "result"]) $(id).hidden = id !== name;
    $("foot").hidden = name !== "play";
    $("progWrap").hidden = name !== "play";
    $("qMenu").hidden = name !== "play";
    closeMenu();
  }

  function begin(indices, opts = {}) {
    if (!indices.length) return;
    const order = opts.fixed || !Q.shuffleQuestions ? indices : shuffle(indices);
    S = {
      screen: "play",
      order,
      maps: order.map(qi => {
        const base = [...Q.questions[qi].choices.keys()];
        return opts.fixed || !Q.shuffleChoices ? base : shuffle(base);
      }),
      idx: 0,
      picks: order.map(() => null)
    };
    show("play");
    render();
  }

  function score() {
    return S.order.reduce((s, qi, k) => s + (S.picks[k] === Q.questions[qi].answer ? 1 : 0), 0);
  }

  // 枠線の Chroma：問題ごとに色相だけランダム（同じ問題は同じ色）
  function chroma() {
    const t = Q.theme || {}, el = document.documentElement;
    if (!t.chroma) { el.style.removeProperty("--chroma"); el.classList.remove("chroma"); return; }
    // 開始時にランダムな色相を1つ決め、問題ごとに黄金角（約137.5°）ずつ回す → 隣の問題と色が離れる
    // 問題ごとに1回だけ色を決める（戻っても同じ色）。色相は全範囲からランダム、
    // 彩度・明るさは指定した範囲からランダム
    S.colors = S.colors || [];
    if (!S.colors[S.idx]) {
      const rnd = (a, b) => { const lo = Math.min(a, b), hi = Math.max(a, b); return Math.round(lo + Math.random() * (hi - lo)); };
      const hue = Math.floor(Math.random() * 360);
      const s0 = t.chromaSat ?? 50, l0 = t.chromaLight ?? 45;
      S.colors[S.idx] = { h: hue, s: rnd(s0, t.chromaSatMax ?? s0), l: rnd(l0, t.chromaLightMax ?? l0) };
    }
    const c = S.colors[S.idx];
    el.style.setProperty("--chroma", `hsl(${c.h} ${c.s}% ${c.l}%)`);
    el.classList.add("chroma");
  }
  // 解説の枠：上と左は動かさず下へ伸ばす。下のボタン欄にぶつかるときだけ文字を小さくする
  function fitExp() {
    const box = $("exp").firstElementChild;
    if (!box) return;
    const root = document.documentElement;
    const limit = () => $("foot").getBoundingClientRect().top - 6;
    let k = 1;
    box.style.maxHeight = ""; box.style.overflowY = "";
    root.style.setProperty("--exp-shrink", k);
    while (box.getBoundingClientRect().bottom > limit() && k > 0.6) {
      k = Math.round((k - 0.05) * 100) / 100;
      root.style.setProperty("--exp-shrink", k);
    }
    // 文字を60%まで小さくしても入りきらないときだけ、枠の中でスクロール
    if (box.getBoundingClientRect().bottom > limit()) {
      box.style.maxHeight = Math.max(60, limit() - box.getBoundingClientRect().top) + "px";
      box.style.overflowY = "auto";
    }
  }
  addEventListener("resize", () => { if (S.screen === "play") fitExp(); });
  function render() {
    chroma();
    const qi = S.order[S.idx];
    const q = Q.questions[qi];
    const map = S.maps[S.idx];
    const pick = S.picks[S.idx];
    const done = pick !== null;

    $("progText").textContent = $("progMini").textContent = `${S.idx + 1} / ${S.order.length}`;
    renderTrack();

    $("qText").textContent = q.question;
    renderImages(q.images);

    const ol = $("choices");
    ol.textContent = "";
    map.forEach((ci, pos) => {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      const no = document.createElement("span"); no.className = "no"; no.textContent = pos + 1;
      const tx = document.createElement("span"); tx.className = "txt"; tx.textContent = q.choices[ci];
      b.append(no, tx);
      if (done) {
        b.disabled = true;
        if (ci === q.answer) b.classList.add("ok");
        else if (ci === pick) b.classList.add("ng");
        else b.classList.add("dim");
      }
      b.addEventListener("click", () => answer(ci));
      li.append(b);
      ol.append(li);
    });

    const exp = document.createElement("div");
    exp.className = "exp-box";
    // 解説の枠は答えてから表示（答える前は場所だけ確保して空のまま → 位置は変わらない）
    $("exp").replaceChildren(...(done ? [exp] : []));
    if (done) {
      const v = document.createElement("p"); v.className = "exp-head";
      v.textContent = "解説";
      const body = document.createElement("p"); body.className = "body";
      body.textContent = q.explanation || "";
      exp.append(v, body);
    }

    fitExp();

    const next = $("nextBtn");
    next.disabled = !done;
    next.textContent = S.idx === S.order.length - 1 ? "結果を見る" : "次の問題";
    $("prevBtn").disabled = S.idx === 0;
    if (done && !preview && document.activeElement && document.activeElement.closest("#choices")) next.focus();
  }

  // 進捗バー：1問ずつの区切り。答えた問題と今の問題はクリックで移動できる
  const frontier = () => { const i = S.picks.indexOf(null); return i < 0 ? S.order.length - 1 : i; };
  function renderTrack() {
    const tr = $("track");
    const n = S.order.length, reach = frontier();
    if (tr.children.length !== n) {
      tr.textContent = "";
      for (let k = 0; k < n; k++) {
        const b = document.createElement("button");
        b.type = "button";
        b.addEventListener("click", () => go(k));
        tr.append(b);
      }
    }
    [...tr.children].forEach((b, k) => {
      const answered = S.picks[k] !== null;
      b.className = (answered ? "done" : "") + (k === S.idx ? " cur" : "");
      b.disabled = k > reach;
      b.dataset.tip = `問${k + 1}`;
      b.setAttribute("aria-label", `問${k + 1}` + (answered ? "（解答済み）へ移動" : k <= reach ? "へ移動" : "（まだ解けません）"));
      if (k === S.idx) b.setAttribute("aria-current", "step"); else b.removeAttribute("aria-current");
    });
  }
  function go(k) {
    if (k < 0 || k >= S.order.length || k > frontier() || k === S.idx) return;
    S.idx = k;
    render();
  }
  const prev = () => go(S.idx - 1);

  // 問題の画像（1枚が基本、複数なら枠内に並べる）
  function renderImages(list) {
    const fig = $("fig");
    const now = [...fig.children].map(i => i.getAttribute("src"));
    $("play").classList.toggle("noimg", !list.length);
    fig.className = "fig " + (list.length >= 5 ? "many" : "n" + list.length);
    if (now.join("\n") === list.join("\n")) return;   // 同じ画像なら作り直さない
    fig.textContent = "";
    list.forEach((src, i) => {
      const im = document.createElement("img");
      im.src = src;
      im.alt = list.length > 1 ? `画像${i + 1}` : "";
      im.addEventListener("click", () => zoom(src));
      fig.append(im);
    });
  }
  function zoom(src) { $("lbImg").src = src; $("lb").hidden = false; $("lbClose").focus(); }
  const unzoom = () => { $("lb").hidden = true; };
  $("lb").addEventListener("click", unzoom);

  function answer(ci) {
    if (S.picks[S.idx] !== null) return;
    S.picks[S.idx] = ci;
    render();
  }

  function next() {
    if (S.picks[S.idx] === null) return;
    if (S.idx < S.order.length - 1) { S.idx++; render(); }
    else finish();
  }

  function finish() {
    show("result");
    const total = S.order.length, sc = score();
    // 合格・不合格の判定（正答率が合格ライン以上なら合格）
    const need = QuizStore.passNeed(total, Q.passRate);
    const passed = sc >= need;
    const pg = passed ? Q.pass : Q.fail;
    const pct = total ? Math.round((sc / total) * 100) : 0;
    const vars = { 正解数: sc, 問題数: total, 正答率: pct, 合格ライン: Q.passRate, 合格に必要な数: need };
    $("result").classList.toggle("fail", !passed);
    QuizStore.setAligned($("resTitle"), QuizStore.fill(pg.title, vars));
    QuizStore.setAligned($("resMsg"), QuizStore.fill(pg.message, vars));
    $("resMsg").hidden = !pg.message.trim();
    $("resFig").hidden = !pg.image;
    if (pg.image) { if ($("resImg").getAttribute("src") !== pg.image) $("resImg").src = pg.image; }
    else $("resImg").removeAttribute("src");
    $("resLine").style.left = Q.passRate + "%";
    $("resLine").hidden = Q.passRate <= 0;
    $("resLineText").textContent = `合格ライン ${Q.passRate}%`;
    $("resScore").textContent = sc;
    $("resTotal").textContent = total;
    $("resBar").style.width = "0";
    requestAnimationFrame(() => requestAnimationFrame(() => { $("resBar").style.width = `${pct}%`; }));
    const ol = $("review");
    ol.textContent = "";
    S.order.forEach((qi, k) => {
      const q = Q.questions[qi];
      const ok = S.picks[k] === q.answer;
      const li = document.createElement("li");
      const m = document.createElement("span"); m.className = "m " + (ok ? "ok" : "ng"); m.textContent = ok ? "○" : "×";
      const t = document.createElement("span"); t.textContent = q.question;
      const a = document.createElement("span"); a.className = "a"; a.textContent = q.choices[q.answer];
      li.append(m, t, a);
      ol.append(li);
    });
    $("retryWrong").hidden = wrongIndices().length === 0;
  }

  function wrongIndices() {
    return S.order.filter((qi, k) => S.picks[k] !== Q.questions[qi].answer);
  }

  // クイズの中身を画面に反映
  // 画像の先読み：開始画面のうちに全問の画像を読み込んでおき、問題を開いたとき一瞬で出るようにする
  const preloaded = new Map();
  function preload(srcs) {
    for (const src of srcs) {
      if (!src || preloaded.has(src)) continue;
      const im = new Image();
      im.decoding = "async";
      im.src = src;
      preloaded.set(src, im);                       // 参照を持っておき、メモリ上に残す
      if (im.decode) im.decode().catch(() => {});   // 表示用の展開も先に済ませる
    }
  }
  function preloadQuiz() {
    preload([Q.cover]);
    preload(Q.questions.flatMap(q => q.images || []));
    preload([Q.pass && Q.pass.image, Q.fail && Q.fail.image]);
  }

  function setQuiz(data) {
    Q = data;
    // 書きかけの問題（問題文や選択肢が空）は本番では出さない
    if (!preview) Q.questions = Q.questions.filter(q => q.question.trim() && q.choices.every(c => c.trim()));
    QuizStore.applyTheme(Q.theme);
    document.documentElement.dataset.layout = Q.layout;
    document.title = QuizStore.plain(Q.title).replace(/\s*\n\s*/g, " ");
    QuizStore.setAligned($("title"), Q.title);
    QuizStore.setAligned($("desc"), Q.description);
    $("desc").hidden = !Q.description;
    const cover = $("cover");
    if (Q.cover) { cover.hidden = false; if (cover.getAttribute("src") !== Q.cover) cover.src = Q.cover; }
    else { cover.hidden = true; cover.removeAttribute("src"); }
    $("count").textContent = "問題がまだありません";
    $("count").hidden = Q.questions.length > 0;   // 問題数は表示しない（問題がないときだけ案内）
    $("startBtn").disabled = !Q.questions.length;
    if (!preview) preloadQuiz();
  }

  $("startBtn").addEventListener("click", () => begin([...Q.questions.keys()]));
  $("nextBtn").addEventListener("click", next);
  $("prevBtn").addEventListener("click", prev);
  // 中断：確認してから結果へ（以降の問題は不正解扱い）
  // スマホ版（縦長の画面）：上のプログレスバーはメニュー（≡）の中に移す
  const phone = matchMedia("(max-aspect-ratio:1/1),(max-width:720px)");
  function placeProg() {
    if (phone.matches) $("qMenuPop").prepend($("progWrap"));
    else $("qMenu").before($("progWrap"));
    document.documentElement.classList.toggle("phone", phone.matches);
  }
  placeProg();
  phone.addEventListener("change", placeProg);
  $("track").addEventListener("click", e => { if (phone.matches && e.target.closest("button:not(:disabled)")) setTimeout(closeMenu); });   // 移動したらメニューを閉じる
  function closeMenu() { $("qMenuPop").hidden = true; $("qMenuBtn").setAttribute("aria-expanded", "false"); }
  $("qMenuBtn").addEventListener("click", e => {
    e.stopPropagation();
    const open = $("qMenuPop").hidden;
    if (open && phone.matches) $("qMenuPop").style.top = Math.round(document.querySelector(".bar").getBoundingClientRect().bottom + 6) + "px";
    else $("qMenuPop").style.top = "";
    $("qMenuPop").hidden = !open; $("qMenuBtn").setAttribute("aria-expanded", String(open));
  });
  document.addEventListener("click", e => { if (!$("qMenu").contains(e.target)) closeMenu(); });
  $("quitBtn").addEventListener("click", () => { closeMenu(); $("quitDlg").showModal(); });
  $("quitCancel").addEventListener("click", () => $("quitDlg").close());
  $("quitOk").addEventListener("click", () => { $("quitDlg").close(); finish(); });
  $("quitDlg").addEventListener("click", e => { if (e.target === $("quitDlg")) $("quitDlg").close(); });   // 外側クリックで閉じる
  $("retryAll").addEventListener("click", () => begin([...Q.questions.keys()]));
  $("retryWrong").addEventListener("click", () => begin(wrongIndices()));

  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !$("lb").hidden) { unzoom(); return; }
    if (e.key === "Escape" && !$("qMenuPop").hidden) { closeMenu(); return; }
    if ($("quitDlg").open) return;   // 確認中はキー操作で回答しない
    if (S.screen !== "play" || e.ctrlKey || e.metaKey || e.altKey) return;
    const n = parseInt(e.key, 10);
    if (n >= 1 && n <= S.maps[S.idx].length) { answer(S.maps[S.idx][n - 1]); e.preventDefault(); }
    else if (e.key === "ArrowLeft") { prev(); e.preventDefault(); }
    else if (S.picks[S.idx] !== null && (e.key === "ArrowRight" || (e.key === "Enter" && document.activeElement.tagName !== "BUTTON"))) { next(); e.preventDefault(); }
  });

  // エディタからのプレビュー表示
  addEventListener("message", e => {
    const m = e.data;
    if (e.source !== window.parent || !m || m.type !== "quiz-preview") return;
    preview = true;
    setQuiz(QuizStore.normalize(m.data));
    const v = m.view || {};
    if (v.screen === "play" && Q.questions[v.q]) {
      // 同じ問題の編集中は、回答した状態を保つ
      if (!v.reset && S.screen === "play" && S.order.length === 1 && S.order[0] === v.q) {
        S.maps = [[...Q.questions[v.q].choices.keys()]];
        render();
      } else begin([v.q], { fixed: true });
      if (Number.isInteger(v.pick) && S.picks[0] === null) answer(v.pick);
    } else if ((v.screen === "pass" || v.screen === "fail") && Q.questions.length) {
      // 合格／不合格画面の見本：合格ラインちょうど（不合格は1問足りない）の成績で表示
      const all = [...Q.questions.keys()];
      const need = QuizStore.passNeed(all.length, Q.passRate);
      const k = v.screen === "pass" ? need : Math.max(0, need - 1);
      S = {
        screen: "result", order: all, idx: all.length - 1,
        maps: all.map(i => [...Q.questions[i].choices.keys()]),
        picks: all.map((i, n) => (n < k ? Q.questions[i].answer : (Q.questions[i].answer + 1) % 4))
      };
      finish();
    } else if (S.screen !== "start" || v.reset) show("start");
  });

  // 起動：ふつうは同じフォルダの quiz-data.js・design-data.js だけを表示（公開時と同じ）。
  // index.html?editor のときだけ、エディタの保存データ（このブラウザ）を表示する（エディタの「全画面プレビュー」）
  const fromEditor = new URLSearchParams(location.search).has("editor");
  function boot(saved) {
    const src = fromEditor || QuizStore.hasClaude() ? QuizStore.load() : Promise.resolve({ data: QuizStore.loadFiles() });
    src.then(r => {
      if (preview) return;
      setQuiz(r.data);
      if (saved && saved.screen && saved.order && saved.order.length && saved.order.every(i => Q.questions[i])) {
        S = saved;
        show(S.screen);
        if (S.screen === "play") render();
        else if (S.screen === "result") finish();
        else show("start");
      } else show("start");
    });
  }
  if (hot && hot.ready) hot.ready(boot); else boot(hot && hot.data);
}
