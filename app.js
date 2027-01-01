import {
  firebaseReady,
  initCloudSync,
  signInWithGoogle,
  signOutGoogle,
  pushCloudPortfolio,
} from "./firebase-sync.js?v=20270101h";

(() => {
  "use strict";

  const STORAGE_KEYS = {
    positions: "stockTest2027_positions_v1",
    watchlist: "stockTest2027_watchlist_v1",
    closed: "stockTest2027_closed_v1",
    settings: "stockTest2027_settings_v1",
  };

  const state = {
    meta: null,
    stocks: [],
    stockMap: new Map(),
    filter: "all",
    search: "",
    sector: "all",
    sort: "signal",
    positions: [],
    watchlist: [],
    closed: [],
    settings: { capital: 1000000, riskPct: 1.0 },
    user: null,
    cloudReady: false,
    activeDetailCode: null,
    chartState: null,
  };

  // ---------- Helpers ----------
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function fmtPrice(v) {
    if (v === null || v === undefined || Number.isNaN(Number(v))) return "--";
    return Number(v).toLocaleString("zh-TW", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtInt(v) {
    if (v === null || v === undefined || Number.isNaN(Number(v))) return "--";
    return Math.round(Number(v)).toLocaleString("zh-TW");
  }

  function fmtPct(v, showPlus = true) {
    if (v === null || v === undefined || Number.isNaN(Number(v))) return "--";
    const num = Number(v);
    const sign = showPlus && num > 0 ? "+" : "";
    return `${sign}${num.toFixed(2)}%`;
  }

  function fmtLots(shares) {
    const lots = Math.floor(shares / 1000);
    const odd = shares % 1000;
    if (lots > 0 && odd > 0) return `${lots} 張 ${odd} 股`;
    if (lots > 0) return `${lots} 張`;
    return `${odd} 股`;
  }

  function changeClass(v) {
    if (v > 0) return "up";
    if (v < 0) return "down";
    return "flat";
  }

  function todayStr() {
    if (state.meta?.latestMarketDate) return state.meta.latestMarketDate;
    return new Date().toISOString().slice(0, 10);
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function yahooQuoteUrl(stockOrCode) {
    const stock = typeof stockOrCode === "string" ? state.stockMap.get(stockOrCode) : stockOrCode;
    const sym = stock?.symbol || `${stock?.code || stockOrCode}.TW`;
    return `https://tw.stock.yahoo.com/quote/${encodeURIComponent(sym)}`;
  }

  // ---------- Toast & Auth UI ----------
  let toastTimer = 0;
  function showToast(message, type = "info") {
    const el = $("#toast");
    if (!el) return;
    el.textContent = message;
    el.className = `toast toast-${type}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.add("hidden");
    }, 3600);
  }

  function updateSyncStatus(text) {
    const el = $("#cloudSyncStatus");
    if (el) el.textContent = text;
  }

  function renderAuthUI(user) {
    const signInBtn = $("#googleSignInBtn");
    const userChip = $("#userChip");
    const avatar = $("#userAvatar");
    const userName = $("#userName");
    const banner = $("#portfolioCloudBanner");
    const bannerText = $("#portfolioCloudText");
    const bannerBtn = $("#portfolioGoogleSignInBtn");
    const watchBanner = $("#watchlistCloudBanner");
    const watchBannerText = $("#watchlistCloudText");
    const watchBannerBtn = $("#watchlistGoogleSignInBtn");

    if (user) {
      signInBtn?.classList.add("hidden");
      userChip?.classList.remove("hidden");
      if (userName) userName.textContent = user.displayName || user.email || "Google 用戶";
      if (avatar) {
        if (user.photoURL) {
          avatar.src = user.photoURL;
          avatar.classList.remove("hidden");
        } else {
          avatar.classList.add("hidden");
        }
      }
      if (banner) banner.classList.add("is-signed-in");
      if (bannerText) {
        bannerText.innerHTML = `☁️ 已登入 <strong>${escapeHtml(user.displayName || user.email)}</strong> 的專屬雲端空間，每次新增買進、加倉或結案都會自動跨裝置即時同步。`;
      }
      bannerBtn?.classList.add("hidden");
      if (watchBanner) watchBanner.classList.add("is-signed-in");
      if (watchBannerText) {
        watchBannerText.innerHTML = `☁️ 已登入 <strong>${escapeHtml(user.displayName || user.email)}</strong>，持續追蹤名單已與雲端即時同步。`;
      }
      watchBannerBtn?.classList.add("hidden");
    } else {
      signInBtn?.classList.remove("hidden");
      if (signInBtn) signInBtn.disabled = !firebaseReady;
      userChip?.classList.add("hidden");
      if (banner) banner.classList.remove("is-signed-in");
      if (bannerText) {
        bannerText.innerHTML =
          "☁️ 目前為<strong>訪客本機模式</strong>。使用 Google 登入後，每位使用者都能把自己的買進、加倉、停損與持續追蹤紀錄儲存在專屬雲端帳號，換手機或電腦也能同步查看！";
      }
      bannerBtn?.classList.remove("hidden");
      if (bannerBtn) bannerBtn.disabled = !firebaseReady;
      if (watchBanner) watchBanner.classList.remove("is-signed-in");
      if (watchBannerText) {
        watchBannerText.innerHTML =
          "☁️ 目前為<strong>訪客本機模式</strong>。登入 Google 後，你的持續追蹤名單也會自動跨裝置雲端同步。";
      }
      watchBannerBtn?.classList.remove("hidden");
      if (watchBannerBtn) watchBannerBtn.disabled = !firebaseReady;
    }
  }

  // ---------- Persistence ----------
  function readGuestStorage() {
    let positions = [];
    let watchlist = [];
    let closed = [];
    let settings = { capital: 1000000, riskPct: 1.0 };
    try {
      const p = JSON.parse(localStorage.getItem(STORAGE_KEYS.positions) || "[]");
      if (Array.isArray(p)) positions = p;
    } catch (_) {}
    try {
      const w = JSON.parse(localStorage.getItem(STORAGE_KEYS.watchlist) || "[]");
      if (Array.isArray(w)) watchlist = w;
    } catch (_) {}
    try {
      const c = JSON.parse(localStorage.getItem(STORAGE_KEYS.closed) || "[]");
      if (Array.isArray(c)) closed = c;
    } catch (_) {}
    try {
      const s = JSON.parse(localStorage.getItem(STORAGE_KEYS.settings) || "null");
      if (s && s.capital > 0) settings = { capital: Number(s.capital), riskPct: Number(s.riskPct || 1) };
    } catch (_) {}
    return { positions, watchlist, closed, settings };
  }

  function loadLocalState() {
    const guest = readGuestStorage();
    state.positions = guest.positions;
    state.watchlist = guest.watchlist;
    state.closed = guest.closed;
    state.settings = guest.settings;
  }

  function saveLocalState() {
    if (state.user && state.cloudReady) {
      pushCloudPortfolio(
        state.user.uid,
        {
          positions: state.positions,
          watchlist: state.watchlist,
          closed: state.closed,
          settings: state.settings,
        },
        {
          onSyncStatus: updateSyncStatus,
          onNotify: showToast,
        }
      );
      return;
    }
    localStorage.setItem(STORAGE_KEYS.positions, JSON.stringify(state.positions));
    localStorage.setItem(STORAGE_KEYS.watchlist, JSON.stringify(state.watchlist));
    localStorage.setItem(STORAGE_KEYS.closed, JSON.stringify(state.closed));
    localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(state.settings));
  }

  // ---------- Turtle Portfolio Evaluation ----------
  function evaluatePosition(pos) {
    const stock = state.stockMap.get(pos.code);
    const tranches = pos.tranches || [];
    const totalShares = tranches.reduce((sum, t) => sum + Number(t.shares || 0), 0);
    const totalCost = tranches.reduce((sum, t) => sum + Number(t.shares || 0) * Number(t.price || 0), 0);
    const avgCost = totalShares > 0 ? totalCost / totalShares : 0;
    const latestTranche = tranches[tranches.length - 1] || { price: avgCost, shares: 0 };
    const unitCount = tranches.length;
    const maxUnits = Number(pos.maxUnits || 4);
    const entryN = Number(pos.entryN || stock?.n || 1);

    // Classic Turtle trailing stop: latest entry - 2 * entryN (never moves down)
    let hardStop = Math.max(0.01, Number(latestTranche.price) - 2 * entryN);
    if (pos.stopPrice && pos.stopPrice > hardStop) {
      hardStop = Number(pos.stopPrice);
    }

    const currentPrice = stock ? stock.close : avgCost;
    const exitChannelLow = stock
      ? pos.system === "S2"
        ? stock.low20
        : stock.low10
      : Math.max(0.01, avgCost - 2 * entryN);
    const exitChannelLabel = pos.system === "S2" ? "20日低點" : "10日低點";
    const nextAddPrice = Number(latestTranche.price) + 0.5 * entryN;

    const marketValue = currentPrice * totalShares;
    const pnl = marketValue - totalCost;
    const pnlPct = totalCost > 0 ? (pnl / totalCost) * 100 : 0;

    // Effective defense floor is the higher of hard 2N stop and Donchian exit low
    const distToStopPct = ((currentPrice - hardStop) / currentPrice) * 100;
    const distToExitPct = ((currentPrice - exitChannelLow) / currentPrice) * 100;
    const distToAddPct = ((nextAddPrice - currentPrice) / currentPrice) * 100;

    let status = "hold";
    let badge = "🔵 安全續抱中";
    let actionText = `目前股價位於停損線（${fmtPrice(hardStop)}）與下次加倉點（${fmtPrice(nextAddPrice)}）之間，維持紀律續抱。`;

    if (currentPrice <= hardStop) {
      status = "stop";
      badge = "🔴 咬小虧退場（觸及 2N 停損）";
      actionText = `最新收盤 ${fmtPrice(currentPrice)} 已跌破 2N 停損線 ${fmtPrice(hardStop)}！依海龜紀律應果斷停損退場，避免小虧變大賠。`;
    } else if (stock && currentPrice < exitChannelLow) {
      status = "exit";
      badge = `🟡 跌破${exitChannelLabel}（趨勢結束出場）`;
      actionText = `最新收盤 ${fmtPrice(currentPrice)} 跌破近${exitChannelLabel} ${fmtPrice(exitChannelLow)}，波段趨勢轉弱，建議全數出場鎖住獲利。`;
    } else if (unitCount < maxUnits && currentPrice >= nextAddPrice) {
      const addUnitShares = calcRecommendedShares(entryN, currentPrice);
      const nextStopIfAdded = Math.max(hardStop, currentPrice - 2 * entryN);
      status = "add";
      badge = `🟢 觸發第 ${unitCount + 1} 倉加倉（+0.5N）`;
      actionText = `股價已站上加倉價 ${fmtPrice(nextAddPrice)}！建議加倉約 ${fmtInt(addUnitShares)} 股（${fmtLots(addUnitShares)}），加倉後請將全部持股停損線上移至 ${fmtPrice(nextStopIfAdded)}。`;
    } else if (unitCount >= maxUnits) {
      actionText = `已達最大 ${maxUnits} 倉上限，不再加碼；持續以 2N 停損 ${fmtPrice(hardStop)} 與 ${exitChannelLabel} ${fmtPrice(exitChannelLow)} 防守獲利。`;
    }

    return {
      stock,
      totalShares,
      totalCost,
      avgCost,
      latestTranche,
      unitCount,
      maxUnits,
      entryN,
      hardStop,
      exitChannelLow,
      exitChannelLabel,
      nextAddPrice,
      currentPrice,
      marketValue,
      pnl,
      pnlPct,
      distToStopPct,
      distToExitPct,
      distToAddPct,
      status,
      badge,
      actionText,
    };
  }

  function calcRecommendedShares(nVal, price) {
    const capital = Number(state.settings.capital || 1000000);
    const riskPct = Number(state.settings.riskPct || 1) / 100;
    const safeN = Math.max(Number(nVal || 0.1), 0.01);
    // Strict 2N stop risk = capital * riskPct => shares = (capital * riskPct) / (2 * N)
    const rawShares = Math.floor((capital * riskPct) / (2 * safeN));
    const maxByCash = price > 0 ? Math.floor((capital * 0.25) / price) : rawShares;
    return Math.max(10, Math.min(rawShares, maxByCash || rawShares));
  }

  // ---------- Rendering: KPIs & Alerts ----------
  function renderKPIs() {
    if (state.meta) {
      $("#marketDateChip").textContent = `資料日期：${state.meta.latestMarketDate}（共 ${state.meta.totalStocks} 檔）`;
      $("#footerUpdated").textContent = `最近自動更新：${state.meta.updatedAt}`;
      $("#kpiBreakout20").textContent = `${state.meta.breakout20Count} 檔`;
      $("#kpiNear20").textContent = `${state.meta.near20Count} 檔`;
      $("#kpiTopGrade").textContent = `${state.meta.topGradeCount} 檔`;
    }

    const evals = state.positions.map((p) => ({ pos: p, ev: evaluatePosition(p) }));
    const urgent = evals.filter((x) => x.ev.status !== "hold");

    $("#portfolioCountBadge").textContent = String(state.positions.length);
    $("#kpiAlerts").textContent = `${urgent.length} 筆`;

    const kpiCard = $("#kpiPortfolioCard");
    if (state.positions.length === 0) {
      $("#kpiAlertsSub").textContent = "點擊登錄買進開始追蹤";
      kpiCard.classList.remove("has-urgent");
    } else if (urgent.length === 0) {
      $("#kpiAlertsSub").textContent = `追蹤中 ${state.positions.length} 檔，皆安全續抱`;
      kpiCard.classList.remove("has-urgent");
    } else {
      const stopCnt = urgent.filter((x) => x.ev.status === "stop").length;
      const exitCnt = urgent.filter((x) => x.ev.status === "exit").length;
      const addCnt = urgent.filter((x) => x.ev.status === "add").length;
      const parts = [];
      if (stopCnt) parts.push(`停損 ${stopCnt}`);
      if (exitCnt) parts.push(`出場 ${exitCnt}`);
      if (addCnt) parts.push(`加倉 ${addCnt}`);
      $("#kpiAlertsSub").textContent = parts.join("・");
      kpiCard.classList.add("has-urgent");
    }

    const banner = $("#urgentBanner");
    if (urgent.length === 0) {
      banner.classList.add("hidden");
      banner.innerHTML = "";
    } else {
      banner.classList.remove("hidden");
      banner.innerHTML = `
        <div class="urgent-banner-title">
          <span>🚨 今日持倉操作提醒（共 ${urgent.length} 檔觸發海龜訊號）</span>
          <button class="btn btn-sm btn-ghost" id="bannerGoPortfolio" type="button">前往實際買進持倉 →</button>
        </div>
        <div class="urgent-items">
          ${urgent
            .map(
              ({ pos, ev }) => `
            <span class="urgent-pill ${ev.status}" data-jump-portfolio="1">
              ${escapeHtml(pos.code)} ${escapeHtml(pos.name)}：${escapeHtml(ev.badge)}
            </span>`
            )
            .join("")}
        </div>
      `;
      banner.querySelector("#bannerGoPortfolio")?.addEventListener("click", () => switchTab("portfolio"));
      banner.querySelectorAll("[data-jump-portfolio]").forEach((el) => {
        el.addEventListener("click", () => switchTab("portfolio"));
      });
    }
  }

  // ---------- Rendering: Radar Table ----------
  function getSignalClass(code) {
    switch (code) {
      case "BREAKOUT_55": return "sig-breakout55";
      case "BREAKOUT_20": return "sig-breakout20";
      case "TOUCH_20": return "sig-touch20";
      case "NEAR_20": return "sig-near20";
      case "BELOW_10": return "sig-below10";
      default: return "sig-neutral";
    }
  }

  function getFilteredStocks() {
    const q = state.search.trim().toLowerCase();
    let list = state.stocks.filter((s) => {
      if (state.sector !== "all" && s.sector !== state.sector) return false;
      if (q && !s.code.toLowerCase().includes(q) && !s.name.toLowerCase().includes(q)) return false;

      if (state.filter === "breakout20") return s.is20dBreakout;
      if (state.filter === "near20") return s.isNear20;
      if (state.filter === "breakout55") return s.is55dBreakout;
      if (state.filter === "topGrade") return s.backtest.grade === "S" || s.backtest.grade === "A";
      if (state.filter === "below10") return s.isBelow10Low;
      return true;
    });

    list = [...list];
    if (state.sort === "distHigh20") {
      list.sort((a, b) => b.distToHigh20Pct - a.distToHigh20Pct);
    } else if (state.sort === "suitability") {
      list.sort((a, b) => b.backtest.suitabilityScore - a.backtest.suitabilityScore);
    } else if (state.sort === "changePct") {
      list.sort((a, b) => b.changePct - a.changePct);
    } else if (state.sort === "returnPct") {
      list.sort((a, b) => b.backtest.totalReturnPct - a.backtest.totalReturnPct);
    }
    return list;
  }

  function renderRadarTable() {
    const rows = getFilteredStocks();
    $("#tableCountText").textContent = `顯示 ${rows.length} / ${state.stocks.length} 檔標的`;

    const tbody = $("#radarTableBody");
    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-cell">找不到符合篩選條件的台股標的，請切換篩選或清除關鍵字。</td></tr>`;
      return;
    }

    tbody.innerHTML = rows
      .map((s) => {
        const chgCls = changeClass(s.change);
        const bt = s.backtest;
        const retCls = changeClass(bt.totalReturnPct);
        const distLabel = s.distToHigh20Pct >= 0
          ? `突破 ${fmtPct(s.distToHigh20Pct)}`
          : `距高點 ${fmtPct(s.distToHigh20Pct, false)}`;
        return `
          <tr data-code="${escapeHtml(s.code)}">
            <td>
              <div class="stock-title">
                <div class="stock-code-row">
                  <span>${escapeHtml(s.code)}</span>
                  <span>${escapeHtml(s.name)}</span>
                  <span class="sector-tag">${escapeHtml(s.sector)}</span>
                </div>
                <span class="sub-val">成交 ${fmtInt(s.volumeLots)} 張（量比 ${s.volRatio}x）</span>
              </div>
            </td>
            <td class="num">
              <div class="${chgCls}">${fmtPrice(s.close)}</div>
              <span class="sub-val ${chgCls}">${s.change > 0 ? "+" : ""}${fmtPrice(s.change)} (${fmtPct(s.changePct)})</span>
            </td>
            <td class="num">
              <div>${fmtPrice(s.high20)}</div>
              <span class="sub-val ${s.distToHigh20Pct >= 0 ? "up" : ""}">${distLabel}</span>
            </td>
            <td class="num">
              <div>${fmtPrice(s.low10)}</div>
              <span class="sub-val">緩衝 ${fmtPct(s.distToLow10Pct, false)}</span>
            </td>
            <td class="num">
              <div>${fmtPrice(s.n)}</div>
              <span class="sub-val">波動 ${s.nPct}%｜2N止損 ${fmtPrice(s.stop2N)}</span>
            </td>
            <td>
              <div>
                <span class="grade-badge grade-${bt.grade}">${bt.grade}</span>
                <strong>${bt.suitabilityScore}分</strong>
                <span class="sub-val">2年報酬 <span class="${retCls}">${fmtPct(bt.totalReturnPct)}</span>｜PF ${bt.profitFactor}｜勝率 ${bt.winRatePct}%</span>
              </div>
            </td>
            <td>
              <span class="signal-pill ${getSignalClass(s.signalCode)}">${escapeHtml(s.signalLabel)}</span>
            </td>
            <td class="actions-col">
              <div class="row-actions">
                <a class="btn btn-yahoo btn-sm" href="${yahooQuoteUrl(s)}" target="_blank" rel="noopener noreferrer" data-external="1" title="在 Yahoo 奇摩股市查看 ${escapeHtml(s.code)} ${escapeHtml(s.name)}">Yahoo ↗</a>
                <button class="btn btn-ghost btn-sm" data-action="detail" data-code="${escapeHtml(s.code)}" type="button">📊 圖表</button>
                <button class="btn btn-primary btn-sm" data-action="buy" data-code="${escapeHtml(s.code)}" type="button">➕ 追蹤</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join("");
  }

  // ---------- Rendering: Portfolio Tab ----------
  function renderPortfolio() {
    $("#globalCapitalInput").value = state.settings.capital;
    $("#globalRiskInput").value = state.settings.riskPct;

    const evals = state.positions.map((pos) => ({ pos, ev: evaluatePosition(pos) }));
    const totalInvested = evals.reduce((s, x) => s + x.ev.totalCost, 0);
    const totalVal = evals.reduce((s, x) => s + x.ev.marketValue, 0);
    const totalPnl = totalVal - totalInvested;
    const totalPnlPct = totalInvested > 0 ? (totalPnl / totalInvested) * 100 : 0;

    $("#portfolioSummaryStrip").innerHTML = `
      <div><span class="muted">目前總投入成本</span><strong>NT$ ${fmtInt(totalInvested)}</strong></div>
      <div><span class="muted">最新持倉市值</span><strong>NT$ ${fmtInt(totalVal)}</strong></div>
      <div><span class="muted">未實現總損益</span><strong class="${changeClass(totalPnl)}">${totalPnl >= 0 ? "+" : ""}NT$ ${fmtInt(totalPnl)} (${fmtPct(totalPnlPct)})</strong></div>
    `;

    const container = $("#portfolioList");
    if (evals.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <h3>尚未登錄任何投資持倉</h3>
          <p class="muted">你可以從「🔥 20日新高雷達」點選任意台股按「➕ 追蹤」，或先按「🧪 載入範例體驗」查看停損／加倉／續抱三種提醒效果。</p>
          <div style="margin-top:14px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
            <button class="btn btn-primary" id="emptyAddBtn" type="button">➕ 登錄第一筆買進</button>
            <button class="btn btn-ghost" id="emptyDemoBtn" type="button">🧪 載入範例持倉體驗</button>
          </div>
        </div>
      `;
      $("#emptyAddBtn")?.addEventListener("click", () => openAddPosModal());
      $("#emptyDemoBtn")?.addEventListener("click", loadDemoPositions);
    } else {
      // Sort urgent actions first: stop -> exit -> add -> hold
      const prio = { stop: 0, exit: 1, add: 2, hold: 3 };
      evals.sort((a, b) => prio[a.ev.status] - prio[b.ev.status]);

      container.innerHTML = evals
        .map(({ pos, ev }) => {
          const floor = Math.min(ev.hardStop, ev.exitChannelLow);
          const ceil = ev.nextAddPrice;
          const span = Math.max(ceil - floor, 0.01);
          const markerPct = Math.max(2, Math.min(98, ((ev.currentPrice - floor) / span) * 100));

          const tranchesHtml = (pos.tranches || [])
            .map(
              (t, idx) =>
                `<div><span>第 ${idx + 1} 倉（${escapeHtml(t.date || "")}）</span><span>${fmtPrice(t.price)} × ${fmtInt(t.shares)} 股</span></div>`
            )
            .join("");

          return `
            <article class="pos-card status-${ev.status}">
              <div class="pos-top">
                <div>
                  <div class="pos-title">${escapeHtml(pos.code)} ${escapeHtml(pos.name)}</div>
                  <div class="pos-sub">第 ${ev.unitCount} / ${ev.maxUnits} 倉・進場 N = ${fmtPrice(ev.entryN)}・${ev.exitChannelLabel}出場</div>
                </div>
                <div class="pos-top-actions">
                  <a class="btn btn-yahoo btn-sm" href="${yahooQuoteUrl(pos.code)}" target="_blank" rel="noopener noreferrer" title="在 Yahoo 奇摩股市查看 ${escapeHtml(pos.code)}">Yahoo ↗</a>
                  <button class="btn btn-ghost btn-sm" data-pos-detail="${escapeHtml(pos.code)}" type="button">📊 看圖</button>
                </div>
              </div>

              <div class="action-banner ${ev.status}">
                <div>${escapeHtml(ev.badge)}</div>
                <div style="font-weight:500;font-size:0.83rem;margin-top:4px;">${escapeHtml(ev.actionText)}</div>
              </div>

              <div class="pos-stats">
                <div>
                  <div class="pos-stat-label">最新收盤</div>
                  <div class="pos-stat-val">${fmtPrice(ev.currentPrice)}</div>
                </div>
                <div>
                  <div class="pos-stat-label">平均成本</div>
                  <div class="pos-stat-val">${fmtPrice(ev.avgCost)}</div>
                </div>
                <div>
                  <div class="pos-stat-label">未實現損益</div>
                  <div class="pos-stat-val ${changeClass(ev.pnl)}">${ev.pnl >= 0 ? "+" : ""}${fmtInt(ev.pnl)} (${fmtPct(ev.pnlPct)})</div>
                </div>
                <div>
                  <div class="pos-stat-label">總持股數</div>
                  <div class="pos-stat-val">${fmtInt(ev.totalShares)} 股</div>
                </div>
                <div>
                  <div class="pos-stat-label">2N 硬停損線</div>
                  <div class="pos-stat-val" style="color:var(--stop)">${fmtPrice(ev.hardStop)}</div>
                </div>
                <div>
                  <div class="pos-stat-label">${ev.exitChannelLabel}</div>
                  <div class="pos-stat-val" style="color:var(--exit)">${fmtPrice(ev.exitChannelLow)}</div>
                </div>
              </div>

              <div class="gauge-block">
                <div class="gauge-labels">
                  <span>🛑 停損 ${fmtPrice(ev.hardStop)}</span>
                  <span>現價 ${fmtPrice(ev.currentPrice)}</span>
                  <span>⬆️ 加倉 ${ev.unitCount < ev.maxUnits ? fmtPrice(ev.nextAddPrice) : "已滿倉"}</span>
                </div>
                <div class="gauge-track">
                  <div class="gauge-marker" style="left:${markerPct}%"></div>
                </div>
              </div>

              <div class="tranche-list">${tranchesHtml}</div>

              <div class="pos-card-actions">
                ${
                  ev.unitCount < ev.maxUnits
                    ? `<button class="btn ${ev.status === "add" ? "btn-success" : "btn-ghost"} btn-sm" data-pos-pyramid="${pos.id}" type="button">⬆️ 執行加倉</button>`
                    : ""
                }
                <button class="btn ${ev.status === "stop" || ev.status === "exit" ? "btn-danger" : "btn-ghost"} btn-sm" data-pos-close="${pos.id}" type="button">✅ 賣出結案</button>
                <button class="btn btn-ghost btn-sm" data-pos-delete="${pos.id}" type="button" style="margin-left:auto;">🗑️ 刪除</button>
              </div>
            </article>
          `;
        })
        .join("");
    }

    renderWatchlist();
    renderClosedTrades();
  }

  function addToWatchlist(code, resetIfExists = false) {
    const stock = state.stockMap.get(code);
    if (!stock) return;
    const existingIdx = state.watchlist.findIndex((w) => w.code === code);
    if (existingIdx >= 0 && !resetIfExists) {
      const ex = state.watchlist[existingIdx];
      showToast(`${stock.code} ${stock.name} 已在持續追蹤區（基準日 ${ex.addedDate}・基準價 ${fmtPrice(ex.basePrice)}）`, "info");
      updateDetailWatchBtn(code);
      return;
    }

    const entry = {
      id: existingIdx >= 0 ? state.watchlist[existingIdx].id : "watch-" + Date.now(),
      code: stock.code,
      name: stock.name,
      basePrice: stock.close,
      addedDate: stock.date,
      addedAt: new Date().toISOString().slice(0, 10),
    };

    if (existingIdx >= 0) {
      state.watchlist[existingIdx] = entry;
      showToast(`已重設 ${stock.code} ${stock.name} 比較基準為 ${stock.date} 收盤價 ${fmtPrice(stock.close)}`, "success");
    } else {
      state.watchlist.unshift(entry);
      showToast(`已將 ${stock.code} ${stock.name} 加入持續追蹤區（基準價 ${fmtPrice(stock.close)}）！`, "success");
    }

    saveLocalState();
    renderWatchlist();
    updateDetailWatchBtn(code);
  }

  function updateDetailWatchBtn(code) {
    const btn = $("#detailWatchBtn");
    if (!btn) return;
    const existing = state.watchlist.find((w) => w.code === code);
    if (existing) {
      btn.textContent = "✅ 已在持續追蹤（前往查看）";
      btn.classList.add("is-watched");
    } else {
      btn.textContent = "👀 加入持續追蹤（今日基準）";
      btn.classList.remove("is-watched");
    }
  }

  function renderWatchlist() {
    const tabBadge = $("#watchlistTabBadge");
    if (tabBadge) tabBadge.textContent = String(state.watchlist.length);
    const grid = $("#watchlistGrid");
    const summaryEl = $("#watchlistSummaryStrip");
    if (!grid) return;

    // Summary stats across continuous watchlist
    let upCnt = 0;
    let downCnt = 0;
    let breakoutCnt = 0;
    state.watchlist.forEach((item) => {
      const s = state.stockMap.get(item.code);
      const latest = s ? s.close : Number(item.basePrice || 0);
      const diff = latest - Number(item.basePrice || 0);
      if (diff > 0) upCnt++;
      else if (diff < 0) downCnt++;
      if (s?.is20dBreakout) breakoutCnt++;
    });

    if (summaryEl) {
      summaryEl.innerHTML = `
        <div><span class="muted">持續追蹤個股</span><strong>${state.watchlist.length} 檔</strong></div>
        <div><span class="muted">較放入日上漲</span><strong class="up">${upCnt} 檔</strong></div>
        <div><span class="muted">較放入日下跌</span><strong class="down">${downCnt} 檔</strong></div>
        <div><span class="muted">今日突破 20 日新高</span><strong style="color:#fbbf24">${breakoutCnt} 檔</strong></div>
      `;
    }

    if (state.watchlist.length === 0) {
      grid.innerHTML = `
        <div class="watch-empty">
          目前還沒有持續追蹤的個股。你可以點開任一股票的「📊 圖表」按右下角 <strong>「👀 加入持續追蹤（今日基準）」</strong>，或從右上方選單直接加入，系統就會以當天收盤價為基準每天自動比較漲跌！
        </div>
      `;
      return;
    }

    grid.innerHTML = state.watchlist
      .map((item) => {
        const stock = state.stockMap.get(item.code);
        const basePrice = Number(item.basePrice || 0);
        const latestPrice = stock ? stock.close : basePrice;
        const latestDate = stock ? stock.date : item.addedDate;
        const diff = latestPrice - basePrice;
        const diffPct = basePrice > 0 ? (diff / basePrice) * 100 : 0;
        const cls = changeClass(diff);

        // Daily comparison history from addedDate onward
        const sinceBars = (stock?.history || []).filter((b) => b[0] >= item.addedDate);
        const trackedDays = Math.max(1, sinceBars.length);
        const dailyChipsHtml = (sinceBars.length > 0 ? sinceBars.slice(-10) : [[item.addedDate, 0, 0, 0, basePrice]])
          .map((b) => {
            const dClose = Number(b[4]);
            const dPct = basePrice > 0 ? ((dClose - basePrice) / basePrice) * 100 : 0;
            return `
              <div class="daily-chip">
                <span class="daily-date">${escapeHtml(b[0].slice(5))}</span>
                <span class="daily-price">${fmtPrice(dClose)}</span>
                <span class="daily-pct ${changeClass(dClose - basePrice)}">${fmtPct(dPct)}</span>
              </div>
            `;
          })
          .join("");

        const dist20 = stock
          ? stock.distToHigh20Pct >= 0
            ? `已突破20日高 (${fmtPct(stock.distToHigh20Pct)})`
            : `距20日高 ${fmtPct(stock.distToHigh20Pct, false)}`
          : "--";

        return `
          <article class="watch-card">
            <div class="watch-top">
              <div>
                <div class="watch-title">
                  <span>${escapeHtml(item.code)} ${escapeHtml(stock?.name || item.name)}</span>
                  ${stock ? `<span class="grade-badge grade-${stock.backtest.grade}" style="width:22px;height:22px;font-size:0.75rem;margin-right:0;">${stock.backtest.grade}</span>` : ""}
                </div>
                <div class="pos-sub">
                  追蹤第 ${trackedDays} 個交易日・${stock ? escapeHtml(stock.signalLabel) : "觀察中"}・${dist20}
                </div>
              </div>
              <div class="watch-change-pill ${cls}">
                <div class="watch-change-pct">${fmtPct(diffPct)}</div>
                <div class="watch-change-amt">${diff >= 0 ? "+" : ""}${fmtPrice(diff)}</div>
              </div>
            </div>

            <div class="watch-compare-bar">
              <div class="watch-col">
                <span class="pos-stat-label">放入日基準（${escapeHtml(item.addedDate)}）</span>
                <strong>${fmtPrice(basePrice)}</strong>
              </div>
              <div class="watch-arrow" aria-hidden="true">→</div>
              <div class="watch-col">
                <span class="pos-stat-label">最新收盤（${escapeHtml(latestDate)}）</span>
                <strong class="${cls}">${fmtPrice(latestPrice)}</strong>
              </div>
              <div class="watch-col">
                <span class="pos-stat-label">20日高 / 10日低</span>
                <strong>${stock ? `${fmtPrice(stock.high20)} / ${fmtPrice(stock.low10)}` : "--"}</strong>
              </div>
            </div>

            <div class="daily-strip-wrap">
              <div class="daily-strip-label">📅 每日收盤 vs. 基準價（${fmtPrice(basePrice)}）：</div>
              <div class="daily-strip">${dailyChipsHtml}</div>
            </div>

            <div class="pos-card-actions">
              <button class="btn btn-primary btn-sm" data-watch-buy="${escapeHtml(item.code)}" type="button">➕ 買進轉持倉</button>
              <button class="btn btn-ghost btn-sm" data-watch-detail="${escapeHtml(item.code)}" type="button">📊 看圖</button>
              <a class="btn btn-yahoo btn-sm" href="${yahooQuoteUrl(item.code)}" target="_blank" rel="noopener noreferrer">Yahoo ↗</a>
              <button class="btn btn-ghost btn-sm" data-watch-reset="${escapeHtml(item.code)}" type="button" title="將比較基準重設為今日最新收盤價">🔄 重設基準</button>
              <button class="btn btn-ghost btn-sm" data-watch-delete="${escapeHtml(item.id)}" type="button" style="margin-left:auto;">🗑️ 移除</button>
            </div>
          </article>
        `;
      })
      .join("");
  }

  function renderClosedTrades() {
    const listEl = $("#closedTradesList");
    if (state.closed.length === 0) {
      listEl.innerHTML = `<p class="muted" style="margin:0;">尚無已結案紀錄。當你點選「賣出結案」後，系統會記錄每次大賺或小虧的結果。</p>`;
      return;
    }

    const totalRealized = state.closed.reduce((s, t) => s + Number(t.pnl || 0), 0);
    const wins = state.closed.filter((t) => t.pnl > 0).length;
    const winRate = ((wins / state.closed.length) * 100).toFixed(1);

    listEl.innerHTML = `
      <div style="margin-bottom:10px;font-size:0.86rem;" class="muted">
        累計 ${state.closed.length} 筆｜勝率 ${winRate}%｜已實現總損益：
        <strong class="${changeClass(totalRealized)}">${totalRealized >= 0 ? "+" : ""}NT$ ${fmtInt(totalRealized)}</strong>
      </div>
      ${state.closed
        .slice(0, 30)
        .map(
          (t) => `
          <div class="closed-row">
            <div>
              <strong>${escapeHtml(t.code)} ${escapeHtml(t.name)}</strong>
              <span class="muted">（${escapeHtml(t.closedDate)}｜${escapeHtml(t.reason)}）</span>
            </div>
            <div class="muted">均價 ${fmtPrice(t.avgCost)} → 賣出 ${fmtPrice(t.exitPrice)} × ${fmtInt(t.shares)} 股</div>
            <div class="${changeClass(t.pnl)}">${t.pnl >= 0 ? "+" : ""}NT$ ${fmtInt(t.pnl)} (${fmtPct(t.pnlPct)})</div>
          </div>
        `
        )
        .join("")}
    `;
  }

  // ---------- Calculator Tab ----------
  function populateStockSelects() {
    const options = state.stocks
      .map(
        (s) =>
          `<option value="${escapeHtml(s.code)}">${escapeHtml(s.code)} ${escapeHtml(s.name)}（現價 ${fmtPrice(s.close)} / N=${fmtPrice(s.n)}）</option>`
      )
      .join("");
    $("#calcStockSelect").innerHTML = options;
    $("#posStockSelect").innerHTML = options;
    const watchSel = $("#watchlistQuickSelect");
    if (watchSel) watchSel.innerHTML = options;
  }

  function syncCalcFromStock(code) {
    const stock = state.stockMap.get(code) || state.stocks[0];
    if (!stock) return;
    $("#calcStockSelect").value = stock.code;
    $("#calcEntryPrice").value = stock.close;
    $("#calcNValue").value = stock.n;
    $("#calcCapital").value = state.settings.capital;
    $("#calcRiskPct").value = state.settings.riskPct;
    const calcYahoo = $("#calcYahooLink");
    if (calcYahoo) calcYahoo.href = yahooQuoteUrl(stock);
    renderCalculator();
  }

  function renderCalculator() {
    const capital = Math.max(10000, Number($("#calcCapital").value || 1000000));
    const riskPct = Math.max(0.1, Number($("#calcRiskPct").value || 1));
    const entry = Math.max(0.01, Number($("#calcEntryPrice").value || 100));
    const nVal = Math.max(0.01, Number($("#calcNValue").value || 2));
    const maxUnits = Number($("#calcMaxUnits").value || 4);

    const maxLossPerUnit = capital * (riskPct / 100);
    // Strict 2N stop risk per unit:
    const unitShares = Math.max(1, Math.floor(maxLossPerUnit / (2 * nVal)));
    const unitCost = unitShares * entry;
    const initStop = Math.max(0.01, entry - 2 * nVal);

    let rowsHtml = "";
    let cumShares = 0;
    let cumCost = 0;
    for (let u = 1; u <= maxUnits; u++) {
      const p = entry + (u - 1) * 0.5 * nVal;
      const stopAfter = Math.max(0.01, p - 2 * nVal);
      cumShares += unitShares;
      cumCost += unitShares * p;
      const avg = cumCost / cumShares;
      const worstPnl = (stopAfter - avg) * cumShares;
      rowsHtml += `
        <tr>
          <td>第 ${u} 倉${u === 1 ? "（進場）" : "（+0.5N 加碼）"}</td>
          <td>${fmtPrice(p)}</td>
          <td>${fmtInt(unitShares)} 股</td>
          <td style="color:var(--stop)">${fmtPrice(stopAfter)}</td>
          <td>${fmtInt(cumShares)} 股</td>
          <td class="${changeClass(worstPnl)}">${worstPnl >= 0 ? "+" : ""}${fmtInt(worstPnl)}</td>
        </tr>
      `;
    }

    const totalPct = ((cumCost / capital) * 100).toFixed(1);
    $("#calcResultBody").innerHTML = `
      <div class="calc-kpi-row">
        <div class="calc-kpi">
          <span>每 1 倉建議買進</span>
          <strong>${fmtInt(unitShares)} 股</strong>
          <span>${fmtLots(unitShares)}（約 NT$ ${fmtInt(unitCost)}）</span>
        </div>
        <div class="calc-kpi">
          <span>初始 2N 停損價</span>
          <strong style="color:var(--stop)">${fmtPrice(initStop)}</strong>
          <span>觸及停損約虧 NT$ ${fmtInt(unitShares * (entry - initStop))}</span>
        </div>
        <div class="calc-kpi">
          <span>滿 ${maxUnits} 倉總投入</span>
          <strong>NT$ ${fmtInt(cumCost)}</strong>
          <span>佔總本金 ${totalPct}%</span>
        </div>
      </div>

      <table class="mini-table">
        <thead>
          <tr>
            <th>倉位階段</th>
            <th>觸發價</th>
            <th>單倉股數</th>
            <th>上移後全倉停損</th>
            <th>累計股數</th>
            <th>若打停損預估損益</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <p class="muted" style="margin:12px 0 0;font-size:0.82rem;">
        💡 觀察最後一欄：當你順利加到第 3～4 倉並把停損線上移後，即使行情反轉打到停損，原本的虧損風險會大幅縮小甚至轉為正報酬！
      </p>
    `;
  }

  // ---------- Stock Detail Modal & Canvas Chart ----------
  function openDetailModal(code) {
    const stock = state.stockMap.get(code);
    if (!stock) return;
    state.activeDetailCode = code;

    $("#detailModalTitle").textContent = `${stock.code} ${stock.name}（${stock.sector}）`;
    $("#detailModalSubtitle").textContent =
      `收盤 ${fmtPrice(stock.close)}（${stock.change >= 0 ? "+" : ""}${fmtPrice(stock.change)} / ${fmtPct(stock.changePct)}）｜資料日 ${stock.date}｜${stock.signalLabel}`;
    const detailYahoo = $("#detailYahooLink");
    if (detailYahoo) detailYahoo.href = yahooQuoteUrl(stock);
    updateDetailWatchBtn(code);

    const bt = stock.backtest;
    $("#detailMetrics").innerHTML = `
      <div class="metric-box"><span>海龜適合度</span><strong>${bt.grade} 級（${bt.suitabilityScore} 分）</strong></div>
      <div class="metric-box"><span>2年海龜報酬</span><strong class="${changeClass(bt.totalReturnPct)}">${fmtPct(bt.totalReturnPct)}</strong></div>
      <div class="metric-box"><span>同期買進持有</span><strong class="${changeClass(bt.buyHoldReturnPct)}">${fmtPct(bt.buyHoldReturnPct)}</strong></div>
      <div class="metric-box"><span>獲利因子 (PF)</span><strong>${bt.profitFactor}</strong></div>
      <div class="metric-box"><span>勝率 / 交易數</span><strong>${bt.winRatePct}% / ${bt.tradeCount} 次</strong></div>
      <div class="metric-box"><span>平均盈虧比</span><strong>${bt.avgWinLossRatio} : 1</strong></div>
      <div class="metric-box"><span>最大回撤 (MDD)</span><strong style="color:var(--exit)">-${bt.maxDrawdownPct}%</strong></div>
      <div class="metric-box"><span>N 值 / 2N停損參考</span><strong>${fmtPrice(stock.n)} / ${fmtPrice(stock.stop2N)}</strong></div>
    `;

    $("#detailVerdict").innerHTML = `
      <strong>🐢 海龜診斷：</strong>${escapeHtml(bt.verdict)}
      <span class="muted">（近20日均成交額約 NT$ ${fmtInt(bt.avgTurnoverM)} 百萬；55日高點：${fmtPrice(stock.high55)}、20日低點：${fmtPrice(stock.low20)}）</span>
    `;

    openModal("detailModal");
    drawStockChart(stock, -1);
  }

  function drawStockChart(stock, hoverIdx = -1) {
    const canvas = $("#stockChartCanvas");
    const ctx = canvas.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(320, rect.width || 760);
    const cssH = 270;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const bars = stock.history || [];
    if (bars.length < 2) return;

    const pad = { top: 18, right: 62, bottom: 28, left: 14 };
    const plotW = cssW - pad.left - pad.right;
    const plotH = cssH - pad.top - pad.bottom;

    let minP = Infinity;
    let maxP = -Infinity;
    for (const b of bars) {
      const vals = [b[2], b[3], b[5], b[6]].filter((v) => v !== null && v !== undefined);
      for (const v of vals) {
        if (v < minP) minP = v;
        if (v > maxP) maxP = v;
      }
    }
    const margin = (maxP - minP) * 0.08 || 1;
    minP -= margin;
    maxP += margin;

    const xOf = (i) => pad.left + (i / (bars.length - 1)) * plotW;
    const yOf = (p) => pad.top + ((maxP - p) / (maxP - minP)) * plotH;

    state.chartState = { stock, bars, pad, plotW, plotH, xOf, yOf };

    ctx.clearRect(0, 0, cssW, cssH);

    // Horizontal grid & price labels
    ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
    ctx.fillStyle = "#93a4c6";
    ctx.font = "11px sans-serif";
    ctx.textAlign = "left";
    const gridSteps = 4;
    for (let g = 0; g <= gridSteps; g++) {
      const y = pad.top + (g / gridSteps) * plotH;
      const val = maxP - (g / gridSteps) * (maxP - minP);
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(cssW - pad.right, y);
      ctx.stroke();
      ctx.fillText(fmtPrice(val), cssW - pad.right + 6, y + 4);
    }

    // X-axis dates
    ctx.textAlign = "center";
    const dateTicks = [0, Math.floor(bars.length / 2), bars.length - 1];
    for (const idx of dateTicks) {
      const x = xOf(idx);
      ctx.fillText(bars[idx][0].slice(5), x, cssH - 8);
    }

    // Donchian 20D High line (amber dashed)
    ctx.save();
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    let started = false;
    bars.forEach((b, i) => {
      if (b[5] == null) return;
      const x = xOf(i);
      const y = yOf(b[5]);
      if (!started) { ctx.moveTo(x, y); started = true; } else { ctx.lineTo(x, y); }
    });
    ctx.stroke();

    // Donchian 10D Low line (cyan dashed)
    ctx.strokeStyle = "#22d3ee";
    ctx.beginPath();
    started = false;
    bars.forEach((b, i) => {
      if (b[6] == null) return;
      const x = xOf(i);
      const y = yOf(b[6]);
      if (!started) { ctx.moveTo(x, y); started = true; } else { ctx.lineTo(x, y); }
    });
    ctx.stroke();
    ctx.restore();

    // Candlesticks (Taiwan convention: red = close >= open, green = close < open)
    const candleW = Math.max(2, Math.min(8, (plotW / bars.length) * 0.62));
    bars.forEach((b, i) => {
      const [, o, h, l, c] = b;
      const x = xOf(i);
      const isUp = c >= o;
      const color = isUp ? "#f87171" : "#34d399";
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.2;

      ctx.beginPath();
      ctx.moveTo(x, yOf(h));
      ctx.lineTo(x, yOf(l));
      ctx.stroke();

      const bodyTop = yOf(Math.max(o, c));
      const bodyBot = yOf(Math.min(o, c));
      const bodyH = Math.max(1.5, bodyBot - bodyTop);
      ctx.fillRect(x - candleW / 2, bodyTop, candleW, bodyH);
    });

    // Hover crosshair
    if (hoverIdx >= 0 && hoverIdx < bars.length) {
      const b = bars[hoverIdx];
      const x = xOf(hoverIdx);
      const y = yOf(b[4]);
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.45)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, pad.top);
      ctx.lineTo(x, cssH - pad.bottom);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = "#38bdf8";
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();

      $("#chartHoverInfo").textContent =
        `${b[0]}｜開 ${fmtPrice(b[1])} 高 ${fmtPrice(b[2])} 低 ${fmtPrice(b[3])} 收 ${fmtPrice(b[4])}｜20高 ${fmtPrice(b[5])} / 10低 ${fmtPrice(b[6])}`;
    } else {
      const last = bars[bars.length - 1];
      $("#chartHoverInfo").textContent =
        `最新 ${last[0]}｜收 ${fmtPrice(last[4])}｜20日高 ${fmtPrice(last[5])}｜10日低 ${fmtPrice(last[6])}`;
    }
  }

  // ---------- Modals ----------
  function openModal(id) {
    $(`#${id}`).classList.remove("hidden");
  }

  function closeModal(id) {
    $(`#${id}`).classList.add("hidden");
  }

  function syncSharesToLotInputs(prefix, totalShares) {
    const safe = Math.max(0, Math.floor(Number(totalShares || 0)));
    const lots = Math.floor(safe / 1000);
    const odd = safe % 1000;
    const lotsEl = $(`#${prefix}Lots`);
    const oddEl = $(`#${prefix}OddShares`);
    const sharesEl = $(`#${prefix}Shares`);
    const badgeEl = $(`#${prefix}LotTypeBadge`);
    if (lotsEl) lotsEl.value = lots;
    if (oddEl) oddEl.value = odd;
    if (sharesEl) sharesEl.value = safe;
    if (badgeEl) {
      if (lots > 0 && odd > 0) badgeEl.textContent = `整股＋零股（${lots}張 ${odd}股）`;
      else if (lots > 0) badgeEl.textContent = `整股（${lots}張）`;
      else if (odd > 0) badgeEl.textContent = `零股（${odd}股）`;
      else badgeEl.textContent = "請輸入股數";
    }
  }

  function syncLotInputsToShares(prefix) {
    const lots = Math.max(0, Math.floor(Number($(`#${prefix}Lots`)?.value || 0)));
    const odd = Math.max(0, Math.floor(Number($(`#${prefix}OddShares`)?.value || 0)));
    const total = lots * 1000 + odd;
    syncSharesToLotInputs(prefix, total);
    return total;
  }

  function calcBuyFee(cost, isOddLot) {
    if (cost <= 0) return { standard: 0, discount28: 0 };
    const raw = cost * 0.001425;
    const minFee = isOddLot ? 1 : 20;
    const standard = Math.max(minFee, Math.floor(raw));
    const discount28 = Math.max(1, Math.floor(raw * 0.28));
    return { standard, discount28 };
  }

  function calcSharesByBudget(budget, price) {
    if (budget <= 0 || price <= 0) return 0;
    // Include 0.1425% buy fee buffer so total cash does not exceed budget
    const shares = Math.floor(budget / (price * 1.001425));
    return Math.max(0, shares);
  }

  function openAddPosModal(prefillCode, prefillPrice, prefillShares, prefillN) {
    const code = prefillCode || state.stocks[0]?.code;
    const stock = state.stockMap.get(code) || state.stocks[0];
    if (!stock) return;

    $("#posStockSelect").value = stock.code;
    const price = prefillPrice || stock.close;
    const nVal = prefillN || stock.n;
    const shares = prefillShares || calcRecommendedShares(nVal, price);

    $("#posEntryPrice").value = price;
    $("#posEntryN").value = nVal;
    syncSharesToLotInputs("pos", shares);
    $("#posBudgetInput").value = "";
    const hintEl = $("#posBudgetHint");
    if (hintEl) hintEl.textContent = "輸入金額或點選下方快捷金額，將依買進價自動換算可買股數";
    $("#posEntryDate").value = todayStr();
    updateAddPosPreview();
    openModal("addPosModal");
  }

  function updateAddPosPreview() {
    const price = Number($("#posEntryPrice").value || 0);
    const shares = Math.max(0, Math.floor(Number($("#posShares").value || 0)));
    const nVal = Number($("#posEntryN").value || 0);
    const stop = Math.max(0.01, price - 2 * nVal);
    const nextAdd = price + 0.5 * nVal;
    const cost = price * shares;
    const isOddOnly = shares > 0 && shares < 1000;
    const fees = calcBuyFee(cost, isOddOnly);
    const totalPay = cost + fees.standard;
    const maxLoss = (price - stop) * shares;

    $("#addPosPreview").innerHTML = `
      <strong>🐢 建立後的海龜追蹤參數（${fmtLots(shares)}，共 ${fmtInt(shares)} 股）：</strong><br />
      買進股款 <strong>NT$ ${fmtInt(cost)}</strong> ＋ 預估手續費約 NT$ ${fmtInt(fees.standard)}（電子28折約 NT$ ${fmtInt(fees.discount28)}）＝ 合計約 <strong>NT$ ${fmtInt(totalPay)}</strong><br />
      🔴 <strong>2N 咬小虧停損線</strong>：<code>${fmtPrice(stop)}</code>（若觸發約虧 NT$ ${fmtInt(maxLoss)}）<br />
      🟢 <strong>第 2 倉加倉觸發價</strong>：<code>${fmtPrice(nextAdd)}</code>（+0.5N）
    `;
  }

  function openPyramidModal(posId) {
    const pos = state.positions.find((p) => p.id === posId);
    if (!pos) return;
    const ev = evaluatePosition(pos);

    $("#pyrPosId").value = pos.id;
    $("#pyrPrice").value = ev.currentPrice;
    const initShares = ev.latestTranche.shares || calcRecommendedShares(ev.entryN, ev.currentPrice);
    syncSharesToLotInputs("pyr", initShares);
    $("#pyrDate").value = todayStr();

    $("#pyrContextBox").innerHTML = `
      <strong>${escapeHtml(pos.code)} ${escapeHtml(pos.name)}</strong>（目前第 ${ev.unitCount} / ${ev.maxUnits} 倉）<br />
      上次買進價：${fmtPrice(ev.latestTranche.price)}｜建議加倉價（+0.5N）：<strong>${fmtPrice(ev.nextAddPrice)}</strong>｜目前停損線：${fmtPrice(ev.hardStop)}
    `;
    updatePyramidPreview();
    openModal("pyramidModal");
  }

  function updatePyramidPreview() {
    const pos = state.positions.find((p) => p.id === $("#pyrPosId").value);
    if (!pos) return;
    const ev = evaluatePosition(pos);
    const newPrice = Number($("#pyrPrice").value || 0);
    const newShares = Math.max(0, Math.floor(Number($("#pyrShares").value || 0)));
    const newStop = Math.max(ev.hardStop, Math.max(0.01, newPrice - 2 * ev.entryN));
    const nextAdd = newPrice + 0.5 * ev.entryN;
    const totalShares = ev.totalShares + newShares;
    const addCost = newPrice * newShares;
    const fees = calcBuyFee(addCost, newShares > 0 && newShares < 1000);
    const newAvg = (ev.totalCost + addCost) / Math.max(totalShares, 1);

    $("#pyrNewStopPreview").innerHTML = `
      <strong>⬆️ 本次加倉 ${fmtLots(newShares)}（股款 NT$ ${fmtInt(addCost)}，手續費約 NT$ ${fmtInt(fees.standard)}）：</strong><br />
      累計持股：<strong>${fmtLots(totalShares)}（${fmtInt(totalShares)} 股）</strong>｜新均價 ${fmtPrice(newAvg)}<br />
      🔴 <strong>全倉新停損線上移至</strong>：<strong style="color:var(--stop)">${fmtPrice(newStop)}</strong>（原 ${fmtPrice(ev.hardStop)}）<br />
      🟢 下一次加倉觸發價：${fmtPrice(nextAdd)}
    `;
  }

  function openClosePosModal(posId) {
    const pos = state.positions.find((p) => p.id === posId);
    if (!pos) return;
    const ev = evaluatePosition(pos);

    $("#closePosId").value = pos.id;
    $("#closePrice").value = ev.currentPrice;
    if (ev.status === "stop") $("#closeReason").value = "2N停損（咬小虧退場）";
    else if (ev.status === "exit") $("#closeReason").value = "跌破10日低點（趨勢結束停利）";
    else $("#closeReason").value = "手動調整／提前獲利了結";

    $("#closePosContext").innerHTML = `
      <strong>${escapeHtml(pos.code)} ${escapeHtml(pos.name)}</strong><br />
      持有 ${fmtInt(ev.totalShares)} 股｜平均成本 ${fmtPrice(ev.avgCost)}｜最新價 ${fmtPrice(ev.currentPrice)}<br />
      預估損益：<strong class="${changeClass(ev.pnl)}">${ev.pnl >= 0 ? "+" : ""}NT$ ${fmtInt(ev.pnl)} (${fmtPct(ev.pnlPct)})</strong>
    `;
    openModal("closePosModal");
  }

  // ---------- Demo Data ----------
  function loadDemoPositions() {
    if (state.stocks.length < 3) return;
    if (state.positions.length > 0 && !confirm("這會新增 3 筆範例持倉（分別展示「咬小虧退場」、「觸發加倉」、「安全續抱」效果），確定要載入嗎？")) {
      return;
    }

    const s1 = state.stockMap.get("2330") || state.stocks[0];
    const s2 = state.stockMap.get("0050") || state.stocks[1];
    const s3 = state.stockMap.get("2317") || state.stocks[2];

    const demos = [
      {
        id: "demo-add-" + Date.now(),
        code: s1.code,
        name: s1.name,
        entryN: s1.n,
        system: "S1",
        maxUnits: 4,
        // Bought 0.8N below current price => triggers +0.5N pyramiding!
        stopPrice: Number((s1.close - 2.8 * s1.n).toFixed(2)),
        tranches: [{ date: todayStr(), price: Number((s1.close - 0.8 * s1.n).toFixed(2)), shares: 200 }],
      },
      {
        id: "demo-stop-" + (Date.now() + 1),
        code: s2.code,
        name: s2.name,
        entryN: s2.n,
        system: "S1",
        maxUnits: 4,
        // Bought 2.3N above current price => triggers 2N stop loss!
        stopPrice: Number((s2.close + 0.3 * s2.n).toFixed(2)),
        tranches: [{ date: todayStr(), price: Number((s2.close + 2.3 * s2.n).toFixed(2)), shares: 1000 }],
      },
      {
        id: "demo-hold-" + (Date.now() + 2),
        code: s3.code,
        name: s3.name,
        entryN: s3.n,
        system: "S1",
        maxUnits: 4,
        // Bought right near current price => safe hold
        stopPrice: Number((s3.close - 2.0 * s3.n).toFixed(2)),
        tranches: [{ date: todayStr(), price: Number(s3.close.toFixed(2)), shares: 500 }],
      },
    ];

    state.positions.push(...demos);
    saveLocalState();
    renderKPIs();
    renderPortfolio();
  }

  // ---------- Tab Navigation ----------
  function switchTab(tabName) {
    $$(".tab").forEach((t) => {
      const active = t.dataset.tab === tabName;
      t.classList.toggle("active", active);
      t.setAttribute("aria-selected", String(active));
    });
    $$(".tab-panel").forEach((p) => {
      p.classList.toggle("active", p.id === `panel-${tabName}`);
    });
  }

  // ---------- Event Bindings ----------
  function bindEvents() {
    $$(".tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // KPI jump shortcuts
    $$("[data-jump-filter]").forEach((card) => {
      card.addEventListener("click", () => {
        const f = card.dataset.jumpFilter;
        state.filter = f;
        $$("#radarFilterPills .pill").forEach((p) => p.classList.toggle("active", p.dataset.filter === f));
        switchTab("radar");
        renderRadarTable();
      });
    });
    $("#kpiPortfolioCard").addEventListener("click", () => switchTab("portfolio"));

    // Radar filters
    $("#radarFilterPills").addEventListener("click", (e) => {
      const pill = e.target.closest(".pill");
      if (!pill) return;
      state.filter = pill.dataset.filter;
      $$("#radarFilterPills .pill").forEach((p) => p.classList.toggle("active", p === pill));
      renderRadarTable();
    });

    $("#searchInput").addEventListener("input", (e) => {
      state.search = e.target.value;
      renderRadarTable();
    });
    $("#sectorSelect").addEventListener("change", (e) => {
      state.sector = e.target.value;
      renderRadarTable();
    });
    $("#sortSelect").addEventListener("change", (e) => {
      state.sort = e.target.value;
      renderRadarTable();
    });

    // Radar table click delegation
    $("#radarTableBody").addEventListener("click", (e) => {
      if (e.target.closest("a[data-external]")) return;
      const btn = e.target.closest("button[data-action]");
      if (btn) {
        e.stopPropagation();
        const code = btn.dataset.code;
        if (btn.dataset.action === "detail") openDetailModal(code);
        if (btn.dataset.action === "buy") openAddPosModal(code);
        return;
      }
      const tr = e.target.closest("tr[data-code]");
      if (tr) openDetailModal(tr.dataset.code);
    });

    // Quick add buttons
    $("#quickAddPosBtn").addEventListener("click", () => openAddPosModal());
    $("#openAddPosBtn").addEventListener("click", () => openAddPosModal());
    $("#loadDemoPosBtn").addEventListener("click", loadDemoPositions);

    // Global risk settings
    $("#globalCapitalInput").addEventListener("change", (e) => {
      state.settings.capital = Math.max(10000, Number(e.target.value || 1000000));
      saveLocalState();
      $("#calcCapital").value = state.settings.capital;
      renderCalculator();
      renderPortfolio();
    });
    $("#globalRiskInput").addEventListener("change", (e) => {
      state.settings.riskPct = Math.max(0.1, Number(e.target.value || 1));
      saveLocalState();
      $("#calcRiskPct").value = state.settings.riskPct;
      renderCalculator();
      renderPortfolio();
    });

    // Portfolio card buttons
    $("#portfolioList").addEventListener("click", (e) => {
      const detailBtn = e.target.closest("[data-pos-detail]");
      if (detailBtn) return openDetailModal(detailBtn.dataset.posDetail);

      const pyrBtn = e.target.closest("[data-pos-pyramid]");
      if (pyrBtn) return openPyramidModal(pyrBtn.dataset.posPyramid);

      const closeBtn = e.target.closest("[data-pos-close]");
      if (closeBtn) return openClosePosModal(closeBtn.dataset.posClose);

      const delBtn = e.target.closest("[data-pos-delete]");
      if (delBtn) {
        if (!confirm("確定要刪除此筆持倉紀錄嗎？")) return;
        state.positions = state.positions.filter((p) => p.id !== delBtn.dataset.posDelete);
        saveLocalState();
        renderKPIs();
        renderPortfolio();
      }
    });

    // Export / Import portfolio
    $("#exportPortfolioBtn").addEventListener("click", () => {
      const blob = new Blob(
        [
          JSON.stringify(
            {
              positions: state.positions,
              watchlist: state.watchlist,
              closed: state.closed,
              settings: state.settings,
            },
            null,
            2
          ),
        ],
        { type: "application/json" }
      );
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `stock-test-2027-portfolio-${todayStr()}.json`;
      a.click();
    });

    $("#importPortfolioInput").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          if (Array.isArray(parsed.positions)) state.positions = parsed.positions;
          if (Array.isArray(parsed.watchlist)) state.watchlist = parsed.watchlist;
          if (Array.isArray(parsed.closed)) state.closed = parsed.closed;
          if (parsed.settings?.capital) state.settings = parsed.settings;
          saveLocalState();
          renderKPIs();
          renderPortfolio();
          alert("已成功匯入持倉與持續追蹤備份！");
        } catch (_) {
          alert("匯入失敗：檔案格式不正確。");
        }
      };
      reader.readAsText(file);
      e.target.value = "";
    });

    // Continuous Watchlist actions
    $("#watchlistQuickAddBtn")?.addEventListener("click", () => {
      const code = $("#watchlistQuickSelect")?.value;
      if (code) addToWatchlist(code, false);
    });
    $("#watchlistGrid")?.addEventListener("click", (e) => {
      const buyBtn = e.target.closest("[data-watch-buy]");
      if (buyBtn) return openAddPosModal(buyBtn.dataset.watchBuy);

      const detailBtn = e.target.closest("[data-watch-detail]");
      if (detailBtn) return openDetailModal(detailBtn.dataset.watchDetail);

      const resetBtn = e.target.closest("[data-watch-reset]");
      if (resetBtn) {
        const code = resetBtn.dataset.watchReset;
        if (confirm(`要把 ${code} 的比較基準重設為最新收盤價嗎？`)) {
          addToWatchlist(code, true);
        }
        return;
      }

      const delBtn = e.target.closest("[data-watch-delete]");
      if (delBtn) {
        state.watchlist = state.watchlist.filter((w) => w.id !== delBtn.dataset.watchDelete);
        saveLocalState();
        renderWatchlist();
        if (state.activeDetailCode) updateDetailWatchBtn(state.activeDetailCode);
        showToast("已從持續追蹤區移除。", "info");
      }
    });

    $("#clearClosedBtn").addEventListener("click", () => {
      if (state.closed.length === 0) return;
      if (!confirm("確定要清除全部已結案紀錄嗎？")) return;
      state.closed = [];
      saveLocalState();
      renderClosedTrades();
    });

    // Calculator events
    $("#calcStockSelect").addEventListener("change", (e) => syncCalcFromStock(e.target.value));
    ["#calcCapital", "#calcRiskPct", "#calcEntryPrice", "#calcNValue", "#calcMaxUnits"].forEach((id) => {
      $(id).addEventListener("input", renderCalculator);
    });
    $("#calcToPortfolioBtn").addEventListener("click", () => {
      const code = $("#calcStockSelect").value;
      const entry = Number($("#calcEntryPrice").value);
      const nVal = Number($("#calcNValue").value);
      const capital = Number($("#calcCapital").value || 1000000);
      const riskPct = Number($("#calcRiskPct").value || 1) / 100;
      const shares = Math.max(1, Math.floor((capital * riskPct) / (2 * Math.max(nVal, 0.01))));
      openAddPosModal(code, entry, shares, nVal);
    });

    // Detail modal actions
    $("#detailToCalcBtn").addEventListener("click", () => {
      closeModal("detailModal");
      syncCalcFromStock(state.activeDetailCode);
      switchTab("calculator");
    });
    $("#detailAddPosBtn").addEventListener("click", () => {
      const code = state.activeDetailCode;
      closeModal("detailModal");
      openAddPosModal(code);
    });
    $("#detailWatchBtn")?.addEventListener("click", () => {
      const code = state.activeDetailCode;
      if (!code) return;
      const already = state.watchlist.some((w) => w.code === code);
      if (already) {
        closeModal("detailModal");
        switchTab("watchlist");
      } else {
        addToWatchlist(code, false);
      }
    });

    // Canvas hover interaction
    const canvas = $("#stockChartCanvas");
    canvas.addEventListener("mousemove", (e) => {
      if (!state.chartState) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const { stock, bars, pad, plotW } = state.chartState;
      const ratio = (x - pad.left) / Math.max(plotW, 1);
      const idx = Math.max(0, Math.min(bars.length - 1, Math.round(ratio * (bars.length - 1))));
      drawStockChart(stock, idx);
    });
    canvas.addEventListener("mouseleave", () => {
      if (state.chartState) drawStockChart(state.chartState.stock, -1);
    });

    // Add Position Form
    $("#posStockSelect").addEventListener("change", (e) => {
      const s = state.stockMap.get(e.target.value);
      if (!s) return;
      $("#posEntryPrice").value = s.close;
      $("#posEntryN").value = s.n;
      syncSharesToLotInputs("pos", calcRecommendedShares(s.n, s.close));
      updateAddPosPreview();
    });
    $("#autoSizePosBtn").addEventListener("click", () => {
      const price = Number($("#posEntryPrice").value || 1);
      const nVal = Number($("#posEntryN").value || 1);
      syncSharesToLotInputs("pos", calcRecommendedShares(nVal, price));
      updateAddPosPreview();
    });
    $("#posShares").addEventListener("input", () => {
      const raw = Math.max(0, Math.floor(Number($("#posShares").value || 0)));
      const lots = Math.floor(raw / 1000);
      const odd = raw % 1000;
      $("#posLots").value = lots;
      $("#posOddShares").value = odd;
      const badgeEl = $("#posLotTypeBadge");
      if (badgeEl) {
        if (lots > 0 && odd > 0) badgeEl.textContent = `整股＋零股（${lots}張 ${odd}股）`;
        else if (lots > 0) badgeEl.textContent = `整股（${lots}張）`;
        else if (odd > 0) badgeEl.textContent = `零股（${odd}股）`;
        else badgeEl.textContent = "請輸入股數";
      }
      updateAddPosPreview();
    });
    ["#posLots", "#posOddShares"].forEach((id) => {
      $(id).addEventListener("input", () => {
        syncLotInputsToShares("pos");
        updateAddPosPreview();
      });
    });
    $("#posOddQuickBtns").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      const action = btn.dataset.oddAction;
      const addVal = Number(btn.dataset.oddAdd || 0);
      if (action === "clear") {
        syncSharesToLotInputs("pos", 0);
      } else if (action === "zeroLots") {
        const curOdd = Math.max(0, Math.floor(Number($("#posOddShares").value || 0)));
        syncSharesToLotInputs("pos", curOdd > 0 ? curOdd : 100);
      } else if (addVal > 0) {
        const cur = Math.max(0, Math.floor(Number($("#posShares").value || 0)));
        syncSharesToLotInputs("pos", cur + addVal);
      }
      updateAddPosPreview();
    });
    const updateBudgetHint = () => {
      const hintEl = $("#posBudgetHint");
      if (!hintEl) return;
      const price = Number($("#posEntryPrice").value || 0);
      const budget = Number($("#posBudgetInput").value || 0);
      if (budget > 0 && price > 0) {
        const estShares = calcSharesByBudget(budget, price);
        hintEl.textContent =
          estShares > 0
            ? `💡 預算 NT$ ${fmtInt(budget)} 依買進價 ${fmtPrice(price)} 約可買 ${fmtLots(estShares)}（${fmtInt(estShares)} 股）`
            : `⚠️ 預算 NT$ ${fmtInt(budget)} 低於 1 股價格（${fmtPrice(price)}）`;
      } else {
        hintEl.textContent = "輸入金額或點選下方快捷金額，將依買進價自動換算可買股數";
      }
    };
    const applyPosBudget = (budgetVal) => {
      const price = Number($("#posEntryPrice").value || 0);
      const budget = Number(budgetVal !== undefined ? budgetVal : $("#posBudgetInput").value || 0);
      if (price <= 0) {
        showToast("請先輸入有效的買進價再換算零股。", "error");
        return;
      }
      if (budget <= 0) {
        showToast("請先輸入預計投入金額（例如 10000），或點下方 5千／1萬 快捷鍵。", "error");
        $("#posBudgetInput")?.focus();
        return;
      }
      $("#posBudgetInput").value = budget;
      const shares = calcSharesByBudget(budget, price);
      updateBudgetHint();
      if (shares <= 0) {
        showToast(`預算 NT$ ${fmtInt(budget)} 不足以購買 1 股（現價 ${fmtPrice(price)}）。`, "error");
        return;
      }
      syncSharesToLotInputs("pos", shares);
      updateAddPosPreview();
      showToast(`已依預算 NT$ ${fmtInt(budget)} 換算為 ${fmtLots(shares)}（共 ${fmtInt(shares)} 股）`, "success");
    };
    $("#posCalcBudgetBtn").addEventListener("click", () => applyPosBudget());
    $("#posBudgetInput").addEventListener("input", updateBudgetHint);
    $("#posBudgetInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        applyPosBudget();
      }
    });
    $("#posBudgetQuickBtns").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-budget]");
      if (!btn) return;
      applyPosBudget(Number(btn.dataset.budget));
    });
    ["#posEntryPrice", "#posEntryN"].forEach((id) => {
      $(id).addEventListener("input", () => {
        updateBudgetHint();
        updateAddPosPreview();
      });
    });
    $("#addPosForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const code = $("#posStockSelect").value;
      const stock = state.stockMap.get(code);
      const price = Number($("#posEntryPrice").value);
      const shares = Math.floor(Number($("#posShares").value));
      if (!shares || shares < 1) {
        showToast("請輸入至少 1 股（零股或整張）再儲存。", "error");
        return;
      }
      const entryN = Number($("#posEntryN").value);
      const date = $("#posEntryDate").value;
      const system = $("#posSystem").value;
      const maxUnits = Number($("#posMaxUnits").value);

      state.positions.unshift({
        id: "pos-" + Date.now(),
        code,
        name: stock ? stock.name : code,
        entryN,
        system,
        maxUnits,
        stopPrice: Number(Math.max(0.01, price - 2 * entryN).toFixed(2)),
        tranches: [{ date, price, shares }],
      });
      saveLocalState();
      closeModal("addPosModal");
      renderKPIs();
      renderPortfolio();
      switchTab("portfolio");
    });

    // Pyramid Form
    $("#pyrPrice").addEventListener("input", updatePyramidPreview);
    $("#pyrShares").addEventListener("input", () => {
      const raw = Math.max(0, Math.floor(Number($("#pyrShares").value || 0)));
      const lots = Math.floor(raw / 1000);
      const odd = raw % 1000;
      $("#pyrLots").value = lots;
      $("#pyrOddShares").value = odd;
      const badgeEl = $("#pyrLotTypeBadge");
      if (badgeEl) {
        if (lots > 0 && odd > 0) badgeEl.textContent = `整股＋零股（${lots}張 ${odd}股）`;
        else if (lots > 0) badgeEl.textContent = `整股（${lots}張）`;
        else if (odd > 0) badgeEl.textContent = `零股（${odd}股）`;
        else badgeEl.textContent = "請輸入股數";
      }
      updatePyramidPreview();
    });
    ["#pyrLots", "#pyrOddShares"].forEach((id) => {
      $(id).addEventListener("input", () => {
        syncLotInputsToShares("pyr");
        updatePyramidPreview();
      });
    });
    $("#pyrOddQuickBtns").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      if (btn.dataset.pyrAction === "clear") {
        syncSharesToLotInputs("pyr", 0);
      } else if (btn.dataset.pyrAdd) {
        const cur = Math.max(0, Math.floor(Number($("#pyrShares").value || 0)));
        syncSharesToLotInputs("pyr", cur + Number(btn.dataset.pyrAdd));
      } else if (btn.dataset.pyrBudget) {
        const price = Number($("#pyrPrice").value || 0);
        const shares = calcSharesByBudget(Number(btn.dataset.pyrBudget), price);
        if (shares > 0) syncSharesToLotInputs("pyr", shares);
      }
      updatePyramidPreview();
    });
    $("#pyramidForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const pos = state.positions.find((p) => p.id === $("#pyrPosId").value);
      if (!pos) return;
      const price = Number($("#pyrPrice").value);
      const shares = Math.floor(Number($("#pyrShares").value));
      if (!shares || shares < 1) {
        showToast("請輸入至少 1 股加倉股數。", "error");
        return;
      }
      const date = $("#pyrDate").value;

      pos.tranches.push({ date, price, shares });
      const candidateStop = Number(Math.max(0.01, price - 2 * Number(pos.entryN)).toFixed(2));
      pos.stopPrice = Math.max(Number(pos.stopPrice || 0), candidateStop);

      saveLocalState();
      closeModal("pyramidModal");
      renderKPIs();
      renderPortfolio();
    });

    // Close Position Form
    $("#closePosForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const posId = $("#closePosId").value;
      const pos = state.positions.find((p) => p.id === posId);
      if (!pos) return;
      const ev = evaluatePosition(pos);
      const exitPrice = Number($("#closePrice").value);
      const reason = $("#closeReason").value;
      const pnl = (exitPrice - ev.avgCost) * ev.totalShares;
      const pnlPct = ev.totalCost > 0 ? (pnl / ev.totalCost) * 100 : 0;

      state.closed.unshift({
        code: pos.code,
        name: pos.name,
        avgCost: ev.avgCost,
        exitPrice,
        shares: ev.totalShares,
        pnl,
        pnlPct,
        reason,
        closedDate: todayStr(),
      });
      state.positions = state.positions.filter((p) => p.id !== posId);
      saveLocalState();
      closeModal("closePosModal");
      renderKPIs();
      renderPortfolio();
    });

    // Modal closing
    $$("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
    });
    $$(".modal-backdrop").forEach((backdrop) => {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) backdrop.classList.add("hidden");
      });
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") $$(".modal-backdrop").forEach((b) => b.classList.add("hidden"));
    });

    // Firebase Google Auth buttons
    $("#googleSignInBtn")?.addEventListener("click", () => signInWithGoogle(showToast));
    $("#portfolioGoogleSignInBtn")?.addEventListener("click", () => signInWithGoogle(showToast));
    $("#watchlistGoogleSignInBtn")?.addEventListener("click", () => signInWithGoogle(showToast));
    $("#googleSignOutBtn")?.addEventListener("click", () => signOutGoogle(showToast));
  }

  // ---------- Bootstrap ----------
  async function init() {
    loadLocalState();
    renderAuthUI(null);
    bindEvents();

    initCloudSync({
      getGuestSnapshot: readGuestStorage,
      onAuthChange: (user) => {
        state.user = user;
        renderAuthUI(user);
        if (!user) {
          state.cloudReady = false;
          loadLocalState();
          renderKPIs();
          renderPortfolio();
          if (state.stocks.length > 0) {
            $("#calcCapital").value = state.settings.capital;
            $("#calcRiskPct").value = state.settings.riskPct;
            renderCalculator();
          }
        }
      },
      onCloudSnapshot: (cloud) => {
        state.positions = cloud.positions || [];
        state.watchlist = cloud.watchlist || [];
        state.closed = cloud.closed || [];
        state.settings = cloud.settings || { capital: 1000000, riskPct: 1.0 };
        state.cloudReady = true;
        renderKPIs();
        renderPortfolio();
        if (state.stocks.length > 0) {
          $("#calcCapital").value = state.settings.capital;
          $("#calcRiskPct").value = state.settings.riskPct;
          renderCalculator();
        }
      },
      onSyncStatus: updateSyncStatus,
      onNotify: showToast,
    });

    try {
      const resp = await fetch(`./data/stocks.json?t=${Date.now()}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload = await resp.json();
      state.meta = payload.meta;
      state.stocks = payload.stocks || [];
      state.stockMap = new Map(state.stocks.map((s) => [s.code, s]));

      // Populate sectors
      const sectors = Array.from(new Set(state.stocks.map((s) => s.sector))).sort();
      $("#sectorSelect").innerHTML =
        `<option value="all">全部族群 (${sectors.length})</option>` +
        sectors.map((sec) => `<option value="${escapeHtml(sec)}">${escapeHtml(sec)}</option>`).join("");

      populateStockSelects();
      syncCalcFromStock(state.stocks[0]?.code);
      renderKPIs();
      renderRadarTable();
      renderPortfolio();
    } catch (err) {
      console.error(err);
      $("#radarTableBody").innerHTML = `
        <tr><td colspan="8" class="empty-cell">
          無法載入 <code>data/stocks.json</code>（${escapeHtml(err.message)}）。請確認已執行抓取腳本或透過網頁伺服器開啟。
        </td></tr>
      `;
    }
  }

  init();
})();
