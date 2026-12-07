// MarginLens 核心财务计算引擎（纯本地运行，零后端依赖）
(function (global) {
  "use strict";

  // 基准汇率：1 USD 对应各币种（用户可在界面实时手动微调）
  const DEFAULT_FX_RATES = {
    USD: 1.0,
    EUR: 0.92,
    GBP: 0.79,
    CAD: 1.38,
    AUD: 1.53,
    CNY: 7.24,
  };

  const CURRENCY_SYMBOLS = {
    USD: "$",
    EUR: "€",
    GBP: "£",
    CAD: "CA$",
    AUD: "A$",
    CNY: "¥",
  };

  // 主流海外跨境平台 2026 标准费率预设
  const PLATFORM_PRESETS = {
    shopify: {
      id: "shopify",
      name: "Shopify (Basic / Payments)",
      platformFeePct: 2.9,
      fixedFeeUsd: 0.3,
      fxSpreadPct: 1.5,
      listingFeeUsd: 0.0,
      note: "2.9% + $0.30 payment fee, ~1.5% international FX spread",
    },
    etsy: {
      id: "etsy",
      name: "Etsy Standard",
      platformFeePct: 9.5, // 6.5% transaction + 3% payment
      fixedFeeUsd: 0.45, // $0.25 payment + $0.20 listing
      fxSpreadPct: 2.5,
      listingFeeUsd: 0.2,
      note: "6.5% transaction + 3%+$0.25 payment + $0.20 listing, 2.5% FX fee",
    },
    etsy_offsite: {
      id: "etsy_offsite",
      name: "Etsy + Offsite Ads (15%)",
      platformFeePct: 24.5, // 9.5% + 15% offsite ads
      fixedFeeUsd: 0.45,
      fxSpreadPct: 2.5,
      listingFeeUsd: 0.2,
      note: "Includes mandatory 15% Etsy Offsite Ads fee",
    },
    amazon: {
      id: "amazon",
      name: "Amazon FBA (Standard 15%)",
      platformFeePct: 15.0,
      fixedFeeUsd: 3.4, // typical small-standard FBA fulfillment fee
      fxSpreadPct: 1.0,
      listingFeeUsd: 0.0,
      note: "15% referral fee + ~$3.40 typical FBA fulfillment fee",
    },
    custom: {
      id: "custom",
      name: "Custom Marketplace",
      platformFeePct: 5.0,
      fixedFeeUsd: 0.3,
      fxSpreadPct: 1.5,
      listingFeeUsd: 0.0,
      note: "Set your own marketplace & gateway fee percentages",
    },
  };

  function convertCurrency(amount, fromCur, toCur, rates) {
    const r = rates || DEFAULT_FX_RATES;
    const fromRate = Number(r[fromCur]) || 1;
    const toRate = Number(r[toCur]) || 1;
    if (fromCur === toCur) return Number(amount) || 0;
    const inUsd = (Number(amount) || 0) / fromRate;
    return inUsd * toRate;
  }

  /**
   * 计算单件商品在结算币种下的完整利润拆解
   */
  function calculateUnitProfit(input, rates) {
    const r = rates || DEFAULT_FX_RATES;
    const sellCur = input.sellCurrency || "USD";
    const costCur = input.costCurrency || "CNY";
    const reportCur = input.reportCurrency || "USD";

    const sellPrice = Math.max(0, Number(input.sellPrice) || 0);
    const shippingCharged = Math.max(0, Number(input.shippingCharged) || 0);
    const grossRevenueSell = sellPrice + shippingCharged;

    // 换算到结算展示币种（默认 USD）
    const grossRevenue = convertCurrency(grossRevenueSell, sellCur, reportCur, r);
    const cogs = convertCurrency(Math.max(0, Number(input.unitCost) || 0), costCur, reportCur, r);
    const shippingCost = convertCurrency(Math.max(0, Number(input.shippingCost) || 0), costCur, reportCur, r);
    const adCost = convertCurrency(Math.max(0, Number(input.adCost) || 0), sellCur, reportCur, r);

    const platformFeePct = Math.max(0, Number(input.platformFeePct) || 0);
    const fixedFeeUsd = Math.max(0, Number(input.fixedFeeUsd) || 0);
    const fxSpreadPct = Math.max(0, Number(input.fxSpreadPct) || 0);
    const refundRatePct = Math.max(0, Math.min(99, Number(input.refundRatePct) || 0));

    const fixedFee = convertCurrency(fixedFeeUsd, "USD", reportCur, r);
    const platformFee = grossRevenue * (platformFeePct / 100) + fixedFee;
    const fxFee = sellCur !== reportCur || fxSpreadPct > 0 ? grossRevenue * (fxSpreadPct / 100) : 0;
    const refundReserve = grossRevenue * (refundRatePct / 100);

    const totalCost = cogs + shippingCost + platformFee + fxFee + adCost + refundReserve;
    const netProfit = grossRevenue - totalCost;
    const netMarginPct = grossRevenue > 0 ? (netProfit / grossRevenue) * 100 : 0;
    const costBase = cogs + shippingCost + adCost;
    const roiPct = costBase > 0 ? (netProfit / costBase) * 100 : 0;

    // 扣除除广告以外的全部成本后，每单剩余毛利 -> 保本 ROAS = 客单营收 / 广告前毛利
    const profitBeforeAds = grossRevenue - (cogs + shippingCost + platformFee + fxFee + refundReserve);
    const breakEvenRoas = profitBeforeAds > 0 ? grossRevenue / profitBeforeAds : null;

    return {
      reportCurrency: reportCur,
      grossRevenue,
      cogs,
      shippingCost,
      platformFee,
      fxFee,
      adCost,
      refundReserve,
      totalCost,
      netProfit,
      netMarginPct,
      roiPct,
      profitBeforeAds,
      breakEvenRoas,
      isProfitable: netProfit > 0,
    };
  }

  /**
   * 轻量 RFC4180 CSV 解析器（支持引号、逗号转义）
   */
  function parseCSV(text) {
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;
    const s = String(text || "").replace(/^\uFEFF/, "");

    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      const next = s[i + 1];
      if (inQuotes) {
        if (ch === '"' && next === '"') {
          field += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          field += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === ",") {
          row.push(field.trim());
          field = "";
        } else if (ch === "\r" && next === "\n") {
          row.push(field.trim());
          if (row.some((c) => c !== "")) rows.push(row);
          row = [];
          field = "";
          i++;
        } else if (ch === "\n" || ch === "\r") {
          row.push(field.trim());
          if (row.some((c) => c !== "")) rows.push(row);
          row = [];
          field = "";
        } else {
          field += ch;
        }
      }
    }
    if (field !== "" || row.length > 0) {
      row.push(field.trim());
      if (row.some((c) => c !== "")) rows.push(row);
    }
    if (rows.length < 2) return [];
    const headers = rows[0].map((h) => h.toLowerCase().trim());
    return rows.slice(1).map((cols) => {
      const obj = {};
      headers.forEach((h, idx) => {
        obj[h] = cols[idx] !== undefined ? cols[idx] : "";
      });
      return obj;
    });
  }

  /**
   * 批量分析 SKU CSV 数据
   */
  function analyzeBatchRows(rawRows, defaults, rates) {
    const items = [];
    let totalRevenue = 0;
    let totalNetProfit = 0;
    let totalUnits = 0;
    let losingCount = 0;

    rawRows.forEach((r, idx) => {
      const sku = r.sku || r["product_sku"] || `SKU-${idx + 1}`;
      const name = r.product || r.name || r.title || sku;
      const units = Math.max(1, parseInt(r.units || r.qty || r.quantity || "1", 10) || 1);
      const sellCurrency = (r.sell_currency || r.currency || defaults.sellCurrency || "USD").toUpperCase();
      const costCurrency = (r.cost_currency || defaults.costCurrency || "CNY").toUpperCase();
      const presetKey = (r.platform || defaults.platform || "shopify").toLowerCase();
      const preset = PLATFORM_PRESETS[presetKey] || PLATFORM_PRESETS.shopify;

      const calc = calculateUnitProfit(
        {
          sellCurrency,
          costCurrency,
          reportCurrency: defaults.reportCurrency || "USD",
          sellPrice: parseFloat(r.sell_price || r.price || "0") || 0,
          shippingCharged: parseFloat(r.shipping_charged || "0") || 0,
          unitCost: parseFloat(r.unit_cost || r.cogs || "0") || 0,
          shippingCost: parseFloat(r.shipping_cost || "0") || 0,
          adCost: parseFloat(r.ad_cost || r.cpa || "0") || 0,
          platformFeePct:
            r.platform_fee_pct !== undefined && r.platform_fee_pct !== ""
              ? parseFloat(r.platform_fee_pct)
              : preset.platformFeePct,
          fixedFeeUsd:
            r.fixed_fee_usd !== undefined && r.fixed_fee_usd !== ""
              ? parseFloat(r.fixed_fee_usd)
              : preset.fixedFeeUsd,
          fxSpreadPct:
            r.fx_spread_pct !== undefined && r.fx_spread_pct !== ""
              ? parseFloat(r.fx_spread_pct)
              : preset.fxSpreadPct,
          refundRatePct:
            r.refund_rate_pct !== undefined && r.refund_rate_pct !== ""
              ? parseFloat(r.refund_rate_pct)
              : defaults.refundRatePct || 3,
        },
        rates
      );

      const lineRevenue = calc.grossRevenue * units;
      const lineProfit = calc.netProfit * units;
      totalRevenue += lineRevenue;
      totalNetProfit += lineProfit;
      totalUnits += units;
      if (lineProfit < 0) losingCount++;

      items.push({
        sku,
        name,
        platform: preset.id,
        sellCurrency,
        units,
        unitRevenue: calc.grossRevenue,
        unitProfit: calc.netProfit,
        lineRevenue,
        lineProfit,
        netMarginPct: calc.netMarginPct,
        breakEvenRoas: calc.breakEvenRoas,
        isProfitable: lineProfit >= 0,
      });
    });

    items.sort((a, b) => a.netMarginPct - b.netMarginPct);
    const overallMarginPct = totalRevenue > 0 ? (totalNetProfit / totalRevenue) * 100 : 0;

    return {
      items,
      summary: {
        skuCount: items.length,
        totalUnits,
        totalRevenue,
        totalNetProfit,
        overallMarginPct,
        losingCount,
        reportCurrency: defaults.reportCurrency || "USD",
      },
    };
  }

  global.MarginEngine = {
    DEFAULT_FX_RATES,
    CURRENCY_SYMBOLS,
    PLATFORM_PRESETS,
    convertCurrency,
    calculateUnitProfit,
    parseCSV,
    analyzeBatchRows,
  };
})(typeof window !== "undefined" ? window : globalThis);
