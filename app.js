// MarginLens 前端交互逻辑（纯原生 ES6，零依赖，100% 本地计算）
(function () {
  "use strict";

  const CFG = window.MARGINLENS_CONFIG || {
    priceUsd: 19,
    checkoutUrl: "https://www.creem.io/",
    demoLicensePrefix: "ML-PRO-",
    freeCsvPreviewLimit: 5,
  };
  const E = window.MarginEngine;

  const STORAGE_KEY_PRO = "marginlens_pro_license_v1";
  let currentPlatform = "shopify";
  let fxRates = Object.assign({}, E.DEFAULT_FX_RATES);
  let lastBatchResult = null;
  let lastRawRows = [];

  const SAMPLE_CSV = [
    "sku,product,platform,sell_currency,sell_price,shipping_charged,cost_currency,unit_cost,shipping_cost,ad_cost,units,refund_rate_pct",
    "SHP-001,Ergonomic Laptop Stand,shopify,USD,49.90,4.90,CNY,68,42,11.50,84,3",
    "SHP-002,Magnetic Phone Tripod,shopify,EUR,29.90,0,CNY,52,38,14.80,112,5",
    "ETS-003,Handmade Ceramic Mug,etsy,GBP,24.00,4.50,CNY,32,46,2.50,65,4",
    "ETS-004,Linen Table Runner (Offsite Ads),etsy_offsite,USD,34.00,0,CNY,65,36,4.00,48,3",
    "AMZ-005,Silicone Baking Mat 2-Pack,amazon,USD,18.99,0,CNY,22,18,5.20,210,4",
    "SHP-006,Minimalist Desk Mat,shopify,CAD,45.00,5.00,CNY,38,34,6.80,95,2",
    "SHP-007,LED Monitor Light Bar,shopify,AUD,69.00,0,CNY,88,52,12.00,53,3",
    "ETS-008,Custom Pet Portrait Print,etsy,USD,39.00,5.00,CNY,28,25,3.20,76,2",
    "AMZ-009,USB-C GaN 65W Charger,amazon,GBP,26.99,0,CNY,74,26,9.50,130,6",
    "SHP-010,Portable Espresso Maker,shopify,EUR,59.00,0,CNY,115,58,13.50,42,3",
  ].join("\n");

  function $(id) {
    return document.getElementById(id);
  }

  function isProUnlocked() {
    const saved = localStorage.getItem(STORAGE_KEY_PRO) || "";
    return saved.startsWith(CFG.demoLicensePrefix) && saved.length >= 12;
  }

  function fmtMoney(val, cur) {
    const sym = E.CURRENCY_SYMBOLS[cur] || "$";
    const num = Number(val) || 0;
    const sign = num < 0 ? "-" : "";
    return `${sign}${sym}${Math.abs(num).toFixed(2)}`;
  }

  function fmtPct(val) {
    return `${(Number(val) || 0).toFixed(1)}%`;
  }

  function updateProBadge() {
    const pro = isProUnlocked();
    const badge = $("proStatusBadge");
    if (badge) {
      badge.textContent = pro ? "PRO UNLOCKED" : "FREE PLAN";
      badge.style.background = pro ? "#ecfdf5" : "#eff6ff";
      badge.style.color = pro ? "#059669" : "#1d4ed8";
      badge.style.borderColor = pro ? "#a7f3d0" : "#bfdbfe";
    }
    const checkoutBtn = $("buyProBtn");
    if (checkoutBtn) {
      checkoutBtn.href = CFG.checkoutUrl;
    }
  }

  // ---- Tabs ----
  function switchTab(tabId) {
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabId);
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `tab-${tabId}`);
    });
  }

  // ---- Single SKU Calculator ----
  function applyPreset(presetKey) {
    const p = E.PLATFORM_PRESETS[presetKey] || E.PLATFORM_PRESETS.shopify;
    currentPlatform = p.id;
    document.querySelectorAll(".pill[data-preset]").forEach((el) => {
      el.classList.toggle("active", el.dataset.preset === p.id);
    });
    $("inPlatformFee").value = p.platformFeePct;
    $("inFixedFee").value = p.fixedFeeUsd;
    $("inFxSpread").value = p.fxSpreadPct;
    $("presetNote").textContent = p.note;
    recalcSingle();
  }

  function readSingleInput() {
    return {
      sellCurrency: $("inSellCurrency").value,
      costCurrency: $("inCostCurrency").value,
      reportCurrency: $("inReportCurrency").value,
      sellPrice: parseFloat($("inSellPrice").value) || 0,
      shippingCharged: parseFloat($("inShipCharged").value) || 0,
      unitCost: parseFloat($("inUnitCost").value) || 0,
      shippingCost: parseFloat($("inShipCost").value) || 0,
      adCost: parseFloat($("inAdCost").value) || 0,
      platformFeePct: parseFloat($("inPlatformFee").value) || 0,
      fixedFeeUsd: parseFloat($("inFixedFee").value) || 0,
      fxSpreadPct: parseFloat($("inFxSpread").value) || 0,
      refundRatePct: parseFloat($("inRefundRate").value) || 0,
    };
  }

  function recalcSingle() {
    const input = readSingleInput();
    const res = E.calculateUnitProfit(input, fxRates);
    const cur = res.reportCurrency;

    // KPI Cards
    const profitCard = $("kpiProfitCard");
    profitCard.classList.toggle("profit", res.isProfitable);
    profitCard.classList.toggle("loss", !res.isProfitable);
    $("outNetProfit").textContent = fmtMoney(res.netProfit, cur);
    $("outProfitHint").textContent = res.isProfitable
      ? "Profitable after all hidden fees"
      : "Warning: losing money per unit";

    $("outNetMargin").textContent = fmtPct(res.netMarginPct);
    $("outMarginHint").textContent =
      res.netMarginPct >= 25
        ? "Healthy e-commerce margin (25%+)"
        : res.netMarginPct >= 10
        ? "Moderate margin — watch ad CPA"
        : "Thin/negative margin — adjust price or cost";

    $("outBreakEvenRoas").textContent = res.breakEvenRoas ? `${res.breakEvenRoas.toFixed(2)}x` : "N/A";
    $("outRoi").textContent = fmtPct(res.roiPct);

    // Breakdown list
    const rev = res.grossRevenue || 1;
    $("bdRevenue").textContent = fmtMoney(res.grossRevenue, cur);
    $("bdCogs").textContent = `-${fmtMoney(res.cogs, cur)} (${fmtPct((res.cogs / rev) * 100)})`;
    $("bdShip").textContent = `-${fmtMoney(res.shippingCost, cur)} (${fmtPct((res.shippingCost / rev) * 100)})`;
    $("bdFees").textContent = `-${fmtMoney(res.platformFee + res.fxFee, cur)} (${fmtPct(((res.platformFee + res.fxFee) / rev) * 100)})`;
    $("bdAds").textContent = `-${fmtMoney(res.adCost, cur)} (${fmtPct((res.adCost / rev) * 100)})`;
    $("bdRefund").textContent = `-${fmtMoney(res.refundReserve, cur)} (${fmtPct((res.refundReserve / rev) * 100)})`;
    $("bdNet").textContent = fmtMoney(res.netProfit, cur);
    $("bdNet").className = res.isProfitable ? "text-green" : "text-red";

    // Stacked bar widths
    const pct = (v) => Math.max(0, Math.min(100, (v / rev) * 100));
    $("segCogs").style.width = `${pct(res.cogs)}%`;
    $("segShip").style.width = `${pct(res.shippingCost)}%`;
    $("segFees").style.width = `${pct(res.platformFee + res.fxFee)}%`;
    $("segAds").style.width = `${pct(res.adCost)}%`;
    $("segRefund").style.width = `${pct(res.refundReserve)}%`;
    $("segProfit").style.width = `${pct(Math.max(0, res.netProfit))}%`;

    // Stress tests
    const s1 = E.calculateUnitProfit(Object.assign({}, input, { sellPrice: input.sellPrice * 0.9 }), fxRates);
    const s2 = E.calculateUnitProfit(Object.assign({}, input, { adCost: input.adCost * 1.25 }), fxRates);
    const s3 = E.calculateUnitProfit(Object.assign({}, input, { refundRatePct: 8 }), fxRates);

    renderStress("stressPrice", s1, cur);
    renderStress("stressAds", s2, cur);
    renderStress("stressRefund", s3, cur);
  }

  function renderStress(id, r, cur) {
    const el = $(id);
    el.textContent = `${fmtMoney(r.netProfit, cur)} (${fmtPct(r.netMarginPct)})`;
    el.className = `s-val ${r.isProfitable ? "text-green" : "text-red"}`;
  }

  // ---- Batch CSV Analyzer ----
  function runBatchAnalysis(csvText) {
    const rows = E.parseCSV(csvText);
    if (!rows.length) {
      alert("No valid rows found in CSV. Please use the template or load sample data.");
      return;
    }
    lastRawRows = rows;
    const defaults = {
      sellCurrency: $("inSellCurrency").value,
      costCurrency: $("inCostCurrency").value,
      reportCurrency: $("inReportCurrency").value,
      platform: currentPlatform,
      refundRatePct: parseFloat($("inRefundRate").value) || 3,
    };
    lastBatchResult = E.analyzeBatchRows(rows, defaults, fxRates);
    renderBatchResult();
  }

  function renderBatchResult() {
    if (!lastBatchResult) return;
    const { items, summary } = lastBatchResult;
    const cur = summary.reportCurrency;
    const pro = isProUnlocked();

    $("batchResultsWrap").style.display = "block";
    $("bTotalRev").textContent = fmtMoney(summary.totalRevenue, cur);
    $("bTotalProfit").textContent = fmtMoney(summary.totalNetProfit, cur);
    $("bTotalProfit").className = `kpi-val ${summary.totalNetProfit >= 0 ? "text-green" : "text-red"}`;
    $("bOverallMargin").textContent = fmtPct(summary.overallMarginPct);
    $("bLosingCount").textContent = `${summary.losingCount} / ${summary.skuCount}`;
    $("bLosingCount").className = `kpi-val ${summary.losingCount > 0 ? "text-red" : "text-green"}`;

    const visibleItems = pro ? items : items.slice(0, CFG.freeCsvPreviewLimit);
    const tbody = $("batchTableBody");
    tbody.innerHTML = "";
    visibleItems.forEach((it) => {
      const tr = document.createElement("tr");
      if (!it.isProfitable) tr.className = "row-loss";
      tr.innerHTML = `
        <td><strong>${escapeHtml(it.sku)}</strong></td>
        <td>${escapeHtml(it.name)}</td>
        <td>${escapeHtml(it.platform.toUpperCase())}</td>
        <td>${escapeHtml(it.sellCurrency)}</td>
        <td>${it.units}</td>
        <td>${fmtMoney(it.lineRevenue, cur)}</td>
        <td class="${it.isProfitable ? "text-green" : "text-red"}"><strong>${fmtMoney(it.lineProfit, cur)}</strong></td>
        <td class="${it.isProfitable ? "text-green" : "text-red"}">${fmtPct(it.netMarginPct)}</td>
        <td>${it.breakEvenRoas ? it.breakEvenRoas.toFixed(2) + "x" : "N/A"}</td>
        <td><span class="status-tag ${it.isProfitable ? "tag-ok" : "tag-loss"}">${it.isProfitable ? "Profitable" : "Losing"}</span></td>
      `;
      tbody.appendChild(tr);
    });

    const hiddenCount = items.length - visibleItems.length;
    const paywall = $("csvPaywallBanner");
    if (!pro && hiddenCount > 0) {
      paywall.style.display = "flex";
      $("hiddenRowsMsg").textContent = `Showing ${visibleItems.length} of ${items.length} SKUs (sorted worst margin first). Unlock Lifetime Pro ($${CFG.priceUsd}) to inspect all ${items.length} SKUs & export full CSV/PDF reports.`;
    } else {
      paywall.style.display = "none";
    }
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function downloadTextFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime || "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function exportAuditCSV() {
    if (!lastBatchResult) return;
    if (!isProUnlocked()) {
      switchTab("pricing");
      return;
    }
    const header = "sku,product,platform,sell_currency,units,revenue,net_profit,net_margin_pct,break_even_roas,status";
    const lines = lastBatchResult.items.map((it) =>
      [
        `"${it.sku}"`,
        `"${it.name.replace(/"/g, '""')}"`,
        it.platform,
        it.sellCurrency,
        it.units,
        it.lineRevenue.toFixed(2),
        it.lineProfit.toFixed(2),
        it.netMarginPct.toFixed(2),
        it.breakEvenRoas ? it.breakEvenRoas.toFixed(2) : "",
        it.isProfitable ? "Profitable" : "Losing",
      ].join(",")
    );
    downloadTextFile("marginlens-profit-audit.csv", [header].concat(lines).join("\n"));
  }

  // ---- Init ----
  function init() {
    updateProBadge();

    // Tabs
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });
    document.querySelectorAll("[data-goto-tab]").forEach((el) => {
      el.addEventListener("click", (ev) => {
        ev.preventDefault();
        switchTab(el.dataset.gotoTab);
      });
    });

    // Presets
    document.querySelectorAll(".pill[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => applyPreset(btn.dataset.preset));
    });

    // Single inputs
    document.querySelectorAll("#tab-single input, #tab-single select").forEach((el) => {
      el.addEventListener("input", () => {
        if (el.dataset.fx) {
          fxRates[el.dataset.fx] = parseFloat(el.value) || E.DEFAULT_FX_RATES[el.dataset.fx];
        }
        recalcSingle();
        if (lastRawRows.length) {
          runBatchAnalysis(
            [Object.keys(lastRawRows[0]).join(",")]
              .concat(lastRawRows.map((r) => Object.values(r).map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")))
              .join("\n")
          );
        }
      });
    });

    $("resetFxBtn").addEventListener("click", () => {
      fxRates = Object.assign({}, E.DEFAULT_FX_RATES);
      document.querySelectorAll("[data-fx]").forEach((el) => {
        el.value = fxRates[el.dataset.fx];
      });
      recalcSingle();
    });

    // CSV actions
    $("loadSampleCsvBtn").addEventListener("click", () => runBatchAnalysis(SAMPLE_CSV));
    $("downloadTplBtn").addEventListener("click", () => downloadTextFile("marginlens-sku-template.csv", SAMPLE_CSV));
    $("exportCsvBtn").addEventListener("click", exportAuditCSV);
    $("printReportBtn").addEventListener("click", () => {
      if (!isProUnlocked()) {
        switchTab("pricing");
        return;
      }
      window.print();
    });

    const fileInput = $("csvFileInput");
    $("pickCsvBtn").addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => runBatchAnalysis(reader.result);
      reader.readAsText(file);
    });

    const dz = $("csvDropzone");
    dz.addEventListener("dragover", (e) => {
      e.preventDefault();
      dz.classList.add("dragover");
    });
    dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
    dz.addEventListener("drop", (e) => {
      e.preventDefault();
      dz.classList.remove("dragover");
      const file = e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => runBatchAnalysis(reader.result);
      reader.readAsText(file);
    });

    // License activation
    $("activateLicenseBtn").addEventListener("click", () => {
      const key = ($("licenseInput").value || "").trim().toUpperCase();
      if (key.startsWith(CFG.demoLicensePrefix) && key.length >= 12) {
        localStorage.setItem(STORAGE_KEY_PRO, key);
        updateProBadge();
        $("licenseMsg").textContent = "Pro license activated! All batch SKU analysis and export features are now unlocked.";
        $("licenseMsg").className = "text-green";
        if (lastBatchResult) renderBatchResult();
      } else {
        $("licenseMsg").textContent = `Invalid license key format. Keys begin with ${CFG.demoLicensePrefix} (e.g. ML-PRO-2026DEMO).`;
        $("licenseMsg").className = "text-red";
      }
    });

    applyPreset("shopify");
  }

  document.addEventListener("DOMContentLoaded", init);
})();
