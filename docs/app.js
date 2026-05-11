/* eslint-disable no-undef */
/*
 * app.js — Claude Code 팀 사용량 대시보드
 *
 * 데이터 흐름:
 *   1. /data/index.json fetch  → 사용 가능한 날짜 목록
 *   2. 선택된 날짜의 /data/{date}.json fetch  → 상세 집계
 *   3. 추이 차트용으로 최근 N개 날짜 데이터를 병렬 fetch
 *
 * 모든 차트는 Chart.js (UMD 빌드, CDN)로 렌더링.
 */

(function () {
  "use strict";

  const DATA_BASE = "./data"; // docs/data/ — GitHub Pages가 docs/를 루트로 서빙하므로 이 경로가 실제 URL이 됨
  const PALETTE = [
    "#38bdf8",
    "#a78bfa",
    "#f472b6",
    "#34d399",
    "#fbbf24",
    "#fb7185",
    "#60a5fa",
    "#facc15",
    "#4ade80",
    "#c084fc",
    "#f87171",
    "#22d3ee",
    "#e879f9",
    "#fda4af",
    "#86efac",
  ];

  const state = {
    index: null, // { dates: [...], last_updated }
    currentDate: null,
    currentDataset: null, // { date, fetched_at, data: [...] }
    trendDays: 30,
    trendCache: new Map(), // date → dataset
    sortKey: "cost",
    sortDir: "desc",
    search: "",
    charts: {},
  };

  // ------------- 유틸 -------------

  function $(sel) {
    return document.querySelector(sel);
  }

  function fmtInt(n) {
    if (n === null || n === undefined || Number.isNaN(n)) return "—";
    return Number(n).toLocaleString("ko-KR");
  }

  function fmtUSD(cents) {
    // estimated_cost.amount는 USD cents 단위로 알려져 있음. 안전하게 0.01 곱.
    if (cents === null || cents === undefined || Number.isNaN(cents)) return "—";
    const dollars = Number(cents) / 100;
    return "$" + dollars.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  function fmtUSDCompact(cents) {
    if (cents === null || cents === undefined || Number.isNaN(cents)) return "—";
    const dollars = Number(cents) / 100;
    if (dollars >= 1000) {
      return "$" + (dollars / 1000).toFixed(1) + "k";
    }
    return "$" + dollars.toFixed(2);
  }

  function showStatus(msg, isError) {
    const bar = $("#statusBar");
    bar.textContent = msg;
    bar.hidden = !msg;
    bar.classList.toggle("error", !!isError);
  }

  function setText(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  }

  async function fetchJson(url) {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) {
      throw new Error(`fetch ${url} → ${res.status}`);
    }
    return await res.json();
  }

  // ------------- 데이터 집계 -------------

  function aggregateItem(item) {
    const email =
      (item.actor && (item.actor.email_address || item.actor.email)) || "(unknown)";
    const core = item.core_metrics || {};
    const sessions = Number(core.num_sessions || 0);
    const loc = core.lines_of_code || {};
    const added = Number(loc.added || 0);
    const removed = Number(loc.removed || 0);

    const models = Array.isArray(item.model_breakdown) ? item.model_breakdown : [];
    let inputTok = 0;
    let outputTok = 0;
    let cacheReadTok = 0;
    let cacheCreateTok = 0;
    let costCents = 0;
    const byModel = {}; // model → { cost, input, output, cache_read }

    for (const m of models) {
      const t = m.tokens || {};
      const c = m.estimated_cost || {};
      const inp = Number(t.input || 0);
      const out = Number(t.output || 0);
      const cr = Number(t.cache_read || 0);
      const cc = Number(t.cache_creation || 0);
      const amt = Number(c.amount || 0);
      inputTok += inp;
      outputTok += out;
      cacheReadTok += cr;
      cacheCreateTok += cc;
      costCents += amt;
      const modelName = m.model || "(unknown)";
      if (!byModel[modelName]) {
        byModel[modelName] = { cost: 0, input: 0, output: 0, cache_read: 0 };
      }
      byModel[modelName].cost += amt;
      byModel[modelName].input += inp;
      byModel[modelName].output += out;
      byModel[modelName].cache_read += cr;
    }

    // 주요 모델 = 비용 최대
    let topModel = null;
    let topModelCost = -1;
    for (const k of Object.keys(byModel)) {
      if (byModel[k].cost > topModelCost) {
        topModelCost = byModel[k].cost;
        topModel = k;
      }
    }

    return {
      email,
      sessions,
      added,
      removed,
      inputTok,
      outputTok,
      cacheReadTok,
      cacheCreateTok,
      costCents,
      byModel,
      topModel,
    };
  }

  function aggregateDataset(dataset) {
    const items = Array.isArray(dataset?.data) ? dataset.data : [];
    const perMember = items.map(aggregateItem);
    const totals = {
      users: perMember.length,
      sessions: 0,
      added: 0,
      removed: 0,
      inputTok: 0,
      outputTok: 0,
      cacheReadTok: 0,
      cacheCreateTok: 0,
      costCents: 0,
      byModel: {},
    };
    for (const m of perMember) {
      totals.sessions += m.sessions;
      totals.added += m.added;
      totals.removed += m.removed;
      totals.inputTok += m.inputTok;
      totals.outputTok += m.outputTok;
      totals.cacheReadTok += m.cacheReadTok;
      totals.cacheCreateTok += m.cacheCreateTok;
      totals.costCents += m.costCents;
      for (const k of Object.keys(m.byModel)) {
        if (!totals.byModel[k]) {
          totals.byModel[k] = { cost: 0, input: 0, output: 0, cache_read: 0 };
        }
        totals.byModel[k].cost += m.byModel[k].cost;
        totals.byModel[k].input += m.byModel[k].input;
        totals.byModel[k].output += m.byModel[k].output;
        totals.byModel[k].cache_read += m.byModel[k].cache_read;
      }
    }
    return { perMember, totals };
  }

  function shortenModel(m) {
    if (!m) return "—";
    return m.replace(/^claude-/, "").replace(/-2024.*$/, "").replace(/-2025.*$/, "");
  }

  // ------------- 렌더 -------------

  function renderKPIs(agg, dateLabel) {
    const t = agg.totals;
    setText("kpiUsers", fmtInt(t.users));
    setText("kpiUsersSub", dateLabel);
    setText("kpiSessions", fmtInt(t.sessions));
    setText(
      "kpiSessionsSub",
      `코드 +${fmtInt(t.added)} / -${fmtInt(t.removed)}`,
    );
    setText("kpiCost", fmtUSD(t.costCents));
    setText("kpiCostSub", dateLabel);
    const tokenStr = `${fmtInt(t.inputTok)} / ${fmtInt(t.outputTok)}`;
    setText("kpiTokens", tokenStr);
    const cacheRatio =
      t.inputTok > 0 ? ((t.cacheReadTok / t.inputTok) * 100).toFixed(1) + "%" : "—";
    setText("kpiTokensSub", `캐시 효율: ${cacheRatio}`);
  }

  function destroyChart(key) {
    if (state.charts[key]) {
      try {
        state.charts[key].destroy();
      } catch (_) {
        /* noop */
      }
      delete state.charts[key];
    }
  }

  const baseLineOpts = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: "#0f172a",
        borderColor: "#334155",
        borderWidth: 1,
        titleColor: "#e2e8f0",
        bodyColor: "#cbd5e1",
      },
    },
    scales: {
      x: {
        grid: { color: "rgba(148,163,184,0.08)" },
        ticks: { color: "#94a3b8" },
      },
      y: {
        grid: { color: "rgba(148,163,184,0.08)" },
        ticks: { color: "#94a3b8" },
        beginAtZero: true,
      },
    },
  };

  function renderTrendCharts(trendRows) {
    // trendRows: [{ date, totals }, ...] ordered ascending by date
    const labels = trendRows.map((r) => r.date.slice(5)); // MM-DD
    const costs = trendRows.map((r) => r.totals.costCents / 100);
    const sessions = trendRows.map((r) => r.totals.sessions);

    destroyChart("trendCost");
    destroyChart("trendSessions");

    const ctx1 = document.getElementById("trendCostChart");
    state.charts.trendCost = new Chart(ctx1, {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label: "비용 (USD)",
            data: costs,
            borderColor: "#38bdf8",
            backgroundColor: "rgba(56,189,248,0.15)",
            fill: true,
            tension: 0.25,
            pointRadius: 3,
            pointBackgroundColor: "#38bdf8",
          },
        ],
      },
      options: {
        ...baseLineOpts,
        scales: {
          ...baseLineOpts.scales,
          y: {
            ...baseLineOpts.scales.y,
            ticks: {
              color: "#94a3b8",
              callback: (v) => "$" + Number(v).toLocaleString("en-US"),
            },
          },
        },
        plugins: {
          ...baseLineOpts.plugins,
          tooltip: {
            ...baseLineOpts.plugins.tooltip,
            callbacks: {
              label: (ctx) =>
                " 비용: $" +
                ctx.parsed.y.toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                }),
            },
          },
        },
      },
    });

    const ctx2 = document.getElementById("trendSessionsChart");
    state.charts.trendSessions = new Chart(ctx2, {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label: "세션",
            data: sessions,
            borderColor: "#a78bfa",
            backgroundColor: "rgba(167,139,250,0.15)",
            fill: true,
            tension: 0.25,
            pointRadius: 3,
            pointBackgroundColor: "#a78bfa",
          },
        ],
      },
      options: baseLineOpts,
    });

    setText(
      "trendSub",
      trendRows.length > 0
        ? `${trendRows[0].date} ~ ${trendRows[trendRows.length - 1].date} (${trendRows.length}일)`
        : "표시할 데이터가 없습니다.",
    );
  }

  function renderTopCostChart(perMember) {
    const sorted = [...perMember].sort((a, b) => b.costCents - a.costCents).slice(0, 10);
    const labels = sorted.map((m) => m.email);
    const data = sorted.map((m) => m.costCents / 100);
    destroyChart("topCost");
    const ctx = document.getElementById("topCostChart");
    state.charts.topCost = new Chart(ctx, {
      type: "bar",
      data: {
        labels,
        datasets: [
          {
            label: "비용 (USD)",
            data,
            backgroundColor: labels.map((_, i) => PALETTE[i % PALETTE.length]),
            borderRadius: 6,
          },
        ],
      },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: "#0f172a",
            borderColor: "#334155",
            borderWidth: 1,
            titleColor: "#e2e8f0",
            bodyColor: "#cbd5e1",
            callbacks: {
              label: (ctx) =>
                " $" +
                ctx.parsed.x.toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                }),
            },
          },
        },
        scales: {
          x: {
            grid: { color: "rgba(148,163,184,0.08)" },
            ticks: {
              color: "#94a3b8",
              callback: (v) => "$" + Number(v).toLocaleString("en-US"),
            },
            beginAtZero: true,
          },
          y: { grid: { display: false }, ticks: { color: "#cbd5e1" } },
        },
      },
    });
  }

  function renderMemberModelChart(perMember) {
    // Top 10 멤버 × 모델별 비용 stacked bar
    const top = [...perMember].sort((a, b) => b.costCents - a.costCents).slice(0, 10);
    const allModels = new Set();
    top.forEach((m) => Object.keys(m.byModel).forEach((k) => allModels.add(k)));
    const models = Array.from(allModels);
    const labels = top.map((m) => m.email);

    const datasets = models.map((mdl, idx) => ({
      label: shortenModel(mdl),
      data: top.map((m) => (m.byModel[mdl]?.cost || 0) / 100),
      backgroundColor: PALETTE[idx % PALETTE.length],
      borderWidth: 0,
    }));

    destroyChart("memberModel");
    const ctx = document.getElementById("memberModelChart");
    state.charts.memberModel = new Chart(ctx, {
      type: "bar",
      data: { labels, datasets },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: "#cbd5e1", boxWidth: 12 } },
          tooltip: {
            backgroundColor: "#0f172a",
            borderColor: "#334155",
            borderWidth: 1,
            titleColor: "#e2e8f0",
            bodyColor: "#cbd5e1",
            callbacks: {
              label: (ctx) =>
                ` ${ctx.dataset.label}: $${ctx.parsed.x.toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}`,
            },
          },
        },
        scales: {
          x: {
            stacked: true,
            grid: { color: "rgba(148,163,184,0.08)" },
            ticks: {
              color: "#94a3b8",
              callback: (v) => "$" + Number(v).toLocaleString("en-US"),
            },
            beginAtZero: true,
          },
          y: {
            stacked: true,
            grid: { display: false },
            ticks: { color: "#cbd5e1" },
          },
        },
      },
    });
  }

  function renderModelCostChart(totalsByModel) {
    const entries = Object.entries(totalsByModel).sort((a, b) => b[1].cost - a[1].cost);
    const labels = entries.map(([k]) => shortenModel(k));
    const data = entries.map(([, v]) => v.cost / 100);
    destroyChart("modelCost");
    const ctx = document.getElementById("modelCostChart");
    state.charts.modelCost = new Chart(ctx, {
      type: "doughnut",
      data: {
        labels,
        datasets: [
          {
            data,
            backgroundColor: labels.map((_, i) => PALETTE[i % PALETTE.length]),
            borderWidth: 2,
            borderColor: "#1e293b",
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "60%",
        plugins: {
          legend: { position: "right", labels: { color: "#cbd5e1", boxWidth: 12 } },
          tooltip: {
            backgroundColor: "#0f172a",
            borderColor: "#334155",
            borderWidth: 1,
            titleColor: "#e2e8f0",
            bodyColor: "#cbd5e1",
            callbacks: {
              label: (ctx) =>
                ` ${ctx.label}: $${ctx.parsed.toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}`,
            },
          },
        },
      },
    });
  }

  function renderCacheRatioChart(totalsByModel) {
    const entries = Object.entries(totalsByModel).sort((a, b) => b[1].input - a[1].input);
    const labels = entries.map(([k]) => shortenModel(k));
    const ratios = entries.map(([, v]) =>
      v.input > 0 ? (v.cache_read / v.input) * 100 : 0,
    );
    destroyChart("cacheRatio");
    const ctx = document.getElementById("cacheRatioChart");
    state.charts.cacheRatio = new Chart(ctx, {
      type: "bar",
      data: {
        labels,
        datasets: [
          {
            label: "캐시 효율 (%)",
            data: ratios,
            backgroundColor: labels.map((_, i) => PALETTE[i % PALETTE.length]),
            borderRadius: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: "#0f172a",
            borderColor: "#334155",
            borderWidth: 1,
            titleColor: "#e2e8f0",
            bodyColor: "#cbd5e1",
            callbacks: {
              label: (ctx) => " " + ctx.parsed.y.toFixed(1) + "%",
            },
          },
        },
        scales: {
          x: { grid: { display: false }, ticks: { color: "#cbd5e1" } },
          y: {
            beginAtZero: true,
            suggestedMax: 100,
            grid: { color: "rgba(148,163,184,0.08)" },
            ticks: {
              color: "#94a3b8",
              callback: (v) => v + "%",
            },
          },
        },
      },
    });
  }

  // ------------- 테이블 -------------

  function renderTable(perMember) {
    const tbody = document.querySelector("#memberTable tbody");
    const term = state.search.trim().toLowerCase();
    let rows = perMember.filter((m) => !term || m.email.toLowerCase().includes(term));

    const dir = state.sortDir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      let av, bv;
      switch (state.sortKey) {
        case "email":
          av = a.email;
          bv = b.email;
          break;
        case "sessions":
          av = a.sessions;
          bv = b.sessions;
          break;
        case "added":
          av = a.added;
          bv = b.added;
          break;
        case "removed":
          av = a.removed;
          bv = b.removed;
          break;
        case "model":
          av = a.topModel || "";
          bv = b.topModel || "";
          break;
        case "cost":
        default:
          av = a.costCents;
          bv = b.costCents;
      }
      if (typeof av === "string") return av.localeCompare(bv) * dir;
      return (av - bv) * dir;
    });

    tbody.innerHTML = rows
      .map(
        (m) => `
        <tr>
          <td>${escapeHtml(m.email)}</td>
          <td class="num">${fmtInt(m.sessions)}</td>
          <td class="num">${fmtInt(m.added)}</td>
          <td class="num">${fmtInt(m.removed)}</td>
          <td class="num">${fmtUSD(m.costCents)}</td>
          <td><span class="model-pill">${escapeHtml(shortenModel(m.topModel))}</span></td>
        </tr>`,
      )
      .join("");

    document.getElementById("tableEmpty").hidden = rows.length > 0;

    // arrow indicators
    document.querySelectorAll("#memberTable thead th").forEach((th) => {
      const key = th.dataset.sort;
      const arrow = th.querySelector(".arrow");
      if (!arrow) return;
      arrow.textContent = key === state.sortKey ? (state.sortDir === "asc" ? "▲" : "▼") : "";
    });
  }

  function escapeHtml(s) {
    if (s === null || s === undefined) return "";
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // ------------- 로딩 흐름 -------------

  async function loadIndex() {
    try {
      const idx = await fetchJson(`${DATA_BASE}/index.json`);
      state.index = idx;
      return idx;
    } catch (e) {
      state.index = { dates: [], last_updated: null };
      return state.index;
    }
  }

  function populateDateSelect() {
    const sel = document.getElementById("dateSelect");
    const dates = (state.index?.dates || []).slice().sort();
    if (dates.length === 0) {
      sel.innerHTML = `<option value="">(데이터 없음)</option>`;
      return;
    }
    sel.innerHTML = dates
      .slice()
      .reverse()
      .map((d) => `<option value="${d}">${d}</option>`)
      .join("");
    if (!state.currentDate || !dates.includes(state.currentDate)) {
      state.currentDate = dates[dates.length - 1];
    }
    sel.value = state.currentDate;
  }

  async function loadDate(date) {
    if (state.trendCache.has(date)) return state.trendCache.get(date);
    const ds = await fetchJson(`${DATA_BASE}/${date}.json`);
    state.trendCache.set(date, ds);
    return ds;
  }

  async function loadTrendData() {
    const allDates = (state.index?.dates || []).slice().sort();
    let pickDates = allDates;
    if (state.trendDays !== "all") {
      const n = Number(state.trendDays);
      pickDates = allDates.slice(-n);
    }
    const results = await Promise.allSettled(pickDates.map((d) => loadDate(d)));
    const trendRows = [];
    results.forEach((r, i) => {
      if (r.status === "fulfilled") {
        const agg = aggregateDataset(r.value);
        trendRows.push({ date: pickDates[i], totals: agg.totals });
      }
    });
    return trendRows;
  }

  async function refreshAll() {
    showStatus("데이터 불러오는 중…", false);
    try {
      await loadIndex();
      populateDateSelect();
      if (!state.currentDate) {
        showStatus(
          "아직 수집된 데이터가 없습니다. GitHub Actions의 Daily Collect 워크플로우를 실행하거나, 매일 자동 수집을 기다려주세요.",
          true,
        );
        return;
      }

      const ds = await loadDate(state.currentDate);
      state.currentDataset = ds;
      const agg = aggregateDataset(ds);

      renderKPIs(agg, state.currentDate);
      renderTopCostChart(agg.perMember);
      renderMemberModelChart(agg.perMember);
      renderModelCostChart(agg.totals.byModel);
      renderCacheRatioChart(agg.totals.byModel);
      renderTable(agg.perMember);

      setText(
        "memberSub",
        `${state.currentDate} · 활성 사용자 ${agg.totals.users}명`,
      );
      setText(
        "modelSub",
        `${state.currentDate} · ${Object.keys(agg.totals.byModel).length}개 모델`,
      );

      const trendRows = await loadTrendData();
      renderTrendCharts(trendRows);

      const lastUpdated = state.index?.last_updated;
      setText(
        "lastUpdated",
        lastUpdated ? `마지막 갱신: ${new Date(lastUpdated).toLocaleString("ko-KR")}` : "",
      );
      showStatus("", false);
    } catch (e) {
      console.error(e);
      showStatus(`데이터 로딩 실패: ${e.message}`, true);
    }
  }

  // ------------- 이벤트 -------------

  function bindEvents() {
    document.getElementById("dateSelect").addEventListener("change", (e) => {
      state.currentDate = e.target.value;
      refreshAll();
    });

    document.getElementById("rangeSelect").addEventListener("change", async (e) => {
      state.trendDays = e.target.value;
      try {
        const trendRows = await loadTrendData();
        renderTrendCharts(trendRows);
      } catch (err) {
        console.error(err);
      }
    });

    document.getElementById("refreshBtn").addEventListener("click", () => {
      state.trendCache.clear();
      refreshAll();
    });

    document.getElementById("tableSearch").addEventListener("input", (e) => {
      state.search = e.target.value;
      if (state.currentDataset) {
        const agg = aggregateDataset(state.currentDataset);
        renderTable(agg.perMember);
      }
    });

    document.querySelectorAll("#memberTable thead th").forEach((th) => {
      th.addEventListener("click", () => {
        const key = th.dataset.sort;
        if (!key) return;
        if (state.sortKey === key) {
          state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
        } else {
          state.sortKey = key;
          state.sortDir = key === "email" || key === "model" ? "asc" : "desc";
        }
        if (state.currentDataset) {
          const agg = aggregateDataset(state.currentDataset);
          renderTable(agg.perMember);
        }
      });
    });
  }

  // ------------- 부트스트랩 -------------

  document.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    refreshAll();
  });
})();
