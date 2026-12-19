// 抓台股收盤價（證交所、櫃買）與幣價（幣安），輸出 prices.json
const fs = require('fs');
const OUT = 'prices.json';
let old = {};
try { old = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch (e) {}

async function getJSON(url, tries = 3) {
  let err;
  for (let i = 0; i < tries; i++) {
    try {
      const c = new AbortController();
      const t = setTimeout(() => c.abort(), 20000);
      const r = await fetch(url, { signal: c.signal, headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } });
      clearTimeout(t);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) { err = e; await new Promise(r => setTimeout(r, 2000 * (i + 1))); }
  }
  throw err;
}
const OKCODE = c => /^(\d{4}|00\d{3,4}[A-Z]?)$/.test(c); // 一般股票與 ETF，排除權證
const num = x => { const n = parseFloat(String(x).replace(/,/g, '')); return n > 0 ? n : null; };

// CoinGecko id -> 幣安代號
const COINS = {
  bitcoin: 'BTC', ethereum: 'ETH', binancecoin: 'BNB', solana: 'SOL', ripple: 'XRP', dogecoin: 'DOGE',
  cardano: 'ADA', tron: 'TRX', litecoin: 'LTC', polkadot: 'DOT', 'avalanche-2': 'AVAX', chainlink: 'LINK',
  'shiba-inu': 'SHIB', toncoin: 'TON', 'bitcoin-cash': 'BCH', stellar: 'XLM', near: 'NEAR', sui: 'SUI',
  aptos: 'APT', uniswap: 'UNI', pepe: 'PEPE', arbitrum: 'ARB', optimism: 'OP', cosmos: 'ATOM', filecoin: 'FIL'
};

async function main() {
  const out = { updated: new Date().toISOString(), stocks: {}, crypto: {}, errors: [] };
  let ok = 0;

  // 台股上市：證交所
  try {
    const j = await getJSON('https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_AVG_ALL');
    let n = 0;
    for (const r of j) { const p = num(r.ClosingPrice); if (p && OKCODE(r.Code)) { out.stocks[r.Code] = { price: p, src: '證交所' }; n++; } }
    console.log('證交所', n, '檔'); if (n) ok++;
  } catch (e) { out.errors.push('證交所：' + e.message); console.log('證交所失敗', e.message); }

  // 台股上櫃：櫃買中心
  try {
    const j = await getJSON('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes');
    let n = 0;
    for (const r of j) { const p = num(r.Close); if (p && OKCODE(r.SecuritiesCompanyCode) && !out.stocks[r.SecuritiesCompanyCode]) { out.stocks[r.SecuritiesCompanyCode] = { price: p, src: '櫃買中心' }; n++; } }
    console.log('櫃買', n, '檔');
  } catch (e) { out.errors.push('櫃買：' + e.message); console.log('櫃買失敗', e.message); }

  // 台灣銀行牌告匯率：即期買入與即期賣出的中間價
  try {
    const c = new AbortController(); const t = setTimeout(() => c.abort(), 20000);
    const r = await fetch('https://rate.bot.com.tw/xrt/flcsv/0/day', { signal: c.signal, headers: { 'User-Agent': 'Mozilla/5.0' } });
    clearTimeout(t);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const raw = await r.text();
    console.log('台銀回應', r.status, r.headers.get('content-type'), raw.length, JSON.stringify(raw.slice(0, 400)));
    const lines = raw.split(/\r?\n/).filter(Boolean);
    const fx = {};
    for (const ln of lines.slice(1)) {
      const f = ln.split(',').map(x => x.trim().replace(/^"|"$/g, ''));
      const cur = f[0]; if (!['USD', 'JPY'].includes(cur)) continue;
      const buy = num(f[3]), sell = num(f[13]);
      if (buy && sell && sell >= buy) fx[cur] = +((buy + sell) / 2).toFixed(4);
    }
    if (!fx.USD) throw new Error('解析不到美金匯率：' + (lines[1] || '').slice(0, 80));
    out.fx = { ...fx, src: '台灣銀行牌告（即期中間價）' };
    console.log('台銀匯率', out.fx); ok++;
  } catch (e) { out.errors.push('台銀匯率：' + e.message); console.log('台銀匯率失敗', e.message); }

  // 幣安：幣價（USDT）與 USDT/TWD
  for (const host of ['https://data-api.binance.vision', 'https://api.binance.com', 'https://api.binance.us']) {
    try {
      const all = await getJSON(host + '/api/v3/ticker/price');
      const m = {}; for (const t of all) m[t.symbol] = num(t.price);
      let usdtTwd = (out.fx && out.fx.USD) || null, twdSrc = '台灣銀行 USD';
      if (!usdtTwd) { usdtTwd = m.USDTTWD || null; twdSrc = '幣安 USDT/TWD'; }
      if (!usdtTwd) {
        try { const fx = await getJSON('https://open.er-api.com/v6/latest/USD'); usdtTwd = fx.rates.TWD; twdSrc = '匯率 open.er-api'; }
        catch (e) { out.errors.push('匯率：' + e.message); }
      }
      if (!usdtTwd) throw new Error('沒有 USDT/TWD 匯率');
      out.usdtTwd = usdtTwd; out.usdtTwdSrc = twdSrc;
      for (const [id, sym] of Object.entries(COINS)) {
        const usdt = m[sym + 'USDT'];
        if (usdt) out.crypto[id] = { usdt, twd: usdt * usdtTwd, src: '幣安' };
      }
      out.crypto.tether = { usdt: 1, twd: usdtTwd, src: '幣安' };
      console.log('幣安', host, Object.keys(out.crypto).length, '種，USDT/TWD', usdtTwd, twdSrc);
      ok++; break;
    } catch (e) { out.errors.push('幣安 ' + host + '：' + e.message); console.log('幣安失敗', host, e.message); }
  }

  // 某一類失敗時保留舊資料，避免蓋掉
  if (!Object.keys(out.stocks).length && old.stocks) { out.stocks = old.stocks; out.stocksStale = old.updated; }
  if (!Object.keys(out.crypto).length && old.crypto) { out.crypto = old.crypto; out.cryptoStale = old.updated; out.usdtTwd = old.usdtTwd; }
  if (!out.fx && old.fx) { out.fx = old.fx; out.fxStale = old.updated; }
  fs.writeFileSync(OUT, JSON.stringify(out));
  if (!ok) { console.error('全部來源都失敗'); process.exit(1); }
  if (out.errors.length) console.log('部分失敗：', out.errors);
}
main();
