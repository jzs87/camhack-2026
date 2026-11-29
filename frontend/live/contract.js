/* "Price a contract" panel section: what is the right to send a cargo to the other market worth?
   Reads /api/contract (engine/contract.py: the same netback model, 2021 on, deciding only on the
   prices known at loading, scored on what cargoes really earned). Closed by default.
   Remove this file's <script> tag in index.html to take the feature out. */
(() => {
  const after = document.querySelector('details.howprice');
  if (!after) return;
  const sec = document.createElement('details');
  sec.className = 'sec moresec contractsec';
  sec.innerHTML = '<summary>Price a contract: what is the freedom to switch markets worth?</summary><div class="ct-body"><p class="muted">Loading…</p></div>';
  after.after(sec);
  const body = sec.querySelector('.ct-body');

  const SOURCES = [
    ['US contract price: 115% of Henry Hub plus a $2.25 to $3.00 fixed fee, 20 years (Cheniere, Market Realist)', 'https://marketrealist.com/2014/10/overview-chenieres-sale-purchase-contracts'],
    ['Up to 80 US cargoes cancelled for June and July 2020; buyers still owed about $750m in fixed fees (Energy Intelligence, 15 Jun 2020)', 'https://www.kslaw.com/attachments/000/008/005/original/6-15-20_Energy_Intelligence.pdf'],
    ["Japan's competition regulator, 28 Jun 2017: destination and profit-share clauses “highly likely” illegal in FOB contracts, acceptable in DES (Jones Day)", 'https://www.jonesday.com/en/insights/2017/08/japanese-report-lng-sale-and-purchase-agreement-destination-restrictions-likely-anticompetitive'],
    ["EU opens a case on Qatar's bans on diverting cargoes, 21 Jun 2018; Qatar ~40% of EU LNG imports (IP/18/4239)", 'https://ec.europa.eu/commission/presscorner/api/files/document/print/en/ip_18_4239/IP_18_4239_EN.pdf'],
  ];

  const m = v => {
    const a = Math.abs(v) / 1e6, s = v < 0 ? '−' : '';
    return `${s}$${a >= 100 ? a.toFixed(0) : a.toFixed(1)}m`;
  };
  const per = v => `$${v.toFixed(2)}/MMBtu`;
  let data = null, side = 'fixed_asia', loaded = false;

  function fwdRow() {
    const f = data.forward;
    if (!f || !f.calm) return '';
    const k = side + '_usd';
    const rows = f.horizons.map((h, i) =>
      `<tr><td class="nw">${h} month${h > 1 ? 's' : ''}</td><td class="r">${m(f.calm[k][i])}</td><td class="r">${m(f.with_crises[k][i])}</td></tr>`).join('');
    return `<dt class="wide">What the clause is worth today, for a cargo loading in&hellip;</dt><dd class="wide">
      <table class="ct-fwd"><thead><tr><th></th><th class="r">calm (like the last ${Math.round(f.recent_months / 12)} years)</th><th class="r">if a 2022-style shock returns</th></tr></thead><tbody>${rows}</tbody></table>
      <span class="muted">Forward-looking: for each loading month, our full model prices the cargo to Europe and to Asia on today's futures for that month, with today's routes and chokepoints. It then replays every real move the price gap made over that many months, keeping both sudden shocks and the gap's habit of closing again.</span></dd>`;
  }

  function render() {
    const c = data[side];
    const name = side === 'fixed_asia' ? 'Asia' : 'Europe';
    const other = c.divert_to;
    const today = data.today ? data.today[side + '_usd'] : null;
    const years = Object.entries(c.by_year_usd);
    const top = Math.max(...years.map(([, v]) => Math.abs(v)), 1);
    const span = `${data.from.slice(0, 4)}–${data.to.slice(0, 4)}`;
    const [lo, hi] = c.range_90_usd || [null, null];
    const bestYear = years.reduce((a, b) => (b[1] > a[1] ? b : a));
    const steady = lo != null && lo > 0;
    const verdict = steady
      ? `Worth money in most periods, not just in a crisis: the 90% range stays above zero.`
      : `Most of the value came in ${bestYear[0]}. In calm years it is worth little, so price it as insurance against the next shock.`;
    body.innerHTML = `
      <p class="ct-intro"><b>The idea.</b> Many LNG cargoes are sold on contracts that fix where they go. When prices fall out of sync, a cargo can be stuck going to the market that pays less. A clause that lets the seller switch the cargo to the better-paying market is worth money. This is what our model says it is worth.</p>
      <div class="ct-tabs">${['fixed_asia', 'fixed_europe'].map(k =>
        `<button type="button" data-k="${k}" class="${k === side ? 'on' : ''}">Contract to ${k === 'fixed_asia' ? 'Asia' : 'Europe'}</button>`).join('')}</div>
      <p class="ct-eg"><b>Example.</b> A US cargo is contracted to ${name}. In ${bestYear[0]}, a switch clause would have let it go to ${other} instead and earn about <b>${m(bestYear[1])}</b> more per cargo on average.</p>
      <dl class="ct-rows ct-fwdrows">${fwdRow()}</dl>
      <p class="ct-cap">History check: what the clause actually earned</p>
      <div class="ct-head">
        <div class="ct-big">${m(c.fair_premium_usd)}<small> per cargo</small></div>
        <div class="ct-sub">fair price of the switch clause (${per(c.fair_premium_mmbtu)}), average ${span}${lo != null ? `<br>90% range ${m(lo)} to ${m(hi)}` : ''}${c.ex_2022_usd != null ? ` · without 2022: ${m(c.ex_2022_usd)}` : ''}</div>
      </div>
      <p class="ct-verdict">${verdict}</p>
      <dl class="ct-rows">
        ${today == null ? '' : `<dt>Right now</dt><dd><b>${m(today)}</b> ${today > 0 ? `extra if a cargo loading today switched to ${other}, on live prices` : `today: ${name} already pays more, so there is nothing to switch`}</dd>`}
        <dt class="wide">Three ways to write it into a deal</dt><dd class="wide">
          <b>Pay for it:</b> whoever gets the right to switch pays the other side about ${m(c.fair_premium_usd)} per cargo.<br>
          <b>Cancel it:</b> about ${m(c.break_fee_usd)} (${per(c.break_fee_mmbtu)}) to take the right away, the average gain when it is used. US contracts already charge a similar $2.25–$3.00/MMBtu fee when a buyer cancels a cargo.<br>
          <b>Share it:</b> split each switch's gain 50/50, about ${m(c.profit_share_50_usd)} each per cargo. Allowed only for delivered (DES) contracts.</dd>
        <dt>Track record</dt><dd>Switched in ${c.months_used} of ${c.months} months, wrong in ${c.months_used_wrong}. Best month ${m(c.best_month_usd)}, worst ${m(c.worst_month_usd)}. With perfect hindsight it would be worth ${m(c.hindsight_usd)}.</dd>
      </dl>
      <p class="ct-cap">Value of the switch clause per cargo, by year</p>
      <div class="ct-years">${years.map(([y, v]) =>
        `<div class="ct-y"><span>${y}</span><i class="${v < 0 ? 'neg' : ''}" style="width:${Math.max(2, Math.abs(v) / top * 100)}%"></i><b>${m(v)}</b></div>`).join('')}</div>
      <p class="muted">This is the out-of-sync gap turned into a price: the further prices and ships drift apart, the more the freedom to switch is worth. We switch only when the prices known at loading (futures) favour the other market, and score each switch on what the cargo really earned, so wrong calls count as losses. The range comes from resampling 6-month runs of history. Standard US cargoes (FOB) can already go anywhere; this prices the clause for delivered (DES) contracts.</p>
      <details class="ct-src"><summary>Real-world context and sources</summary><ul>${SOURCES.map(([t, u]) =>
        `<li><a href="${u}" target="_blank" rel="noopener">${t}</a></li>`).join('')}</ul>
        <p class="muted">${data.method} Estimates.</p></details>`;
    body.querySelectorAll('.ct-tabs button').forEach(b => b.onclick = () => { side = b.dataset.k; render(); });
  }

  sec.addEventListener('toggle', async () => {
    if (!sec.open || loaded) return;
    try {
      data = API.contract ? await API.contract()           // falls back if the browser kept an old api.js
        : await (await fetch(`${API.base}/api/contract`)).json();
      loaded = true;
      render();
    } catch (e) {
      body.innerHTML = '<p class="muted">Contract pricing needs the monthly price history (data/prices_monthly.csv).</p>';
    }
  });
})();
