/* "Price a contract" panel section: what is the right to send a cargo to the other market worth?
   Reads /api/contract (engine/contract.py: the same netback model, 2021 on, deciding only on the
   prices known at loading, scored on what cargoes really earned). Closed by default.
   Remove this file's <script> tag in index.html to take the feature out. */
(() => {
  const after = document.querySelector('details.howprice');
  if (!after) return;
  const sec = document.createElement('details');
  sec.className = 'sec moresec contractsec';
  sec.innerHTML = '<summary>Price a contract: what is flexibility worth?</summary><div class="ct-body"><p class="muted">Loading…</p></div>';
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

  function render() {
    const c = data[side];
    const name = side === 'fixed_asia' ? 'Asia' : 'Europe';
    const other = c.divert_to;
    const today = data.today ? data.today[side + '_usd'] : null;
    const years = Object.entries(c.by_year_usd);
    const top = Math.max(...years.map(([, v]) => Math.abs(v)), 1);
    const span = `${data.from.slice(0, 4)}–${data.to.slice(0, 4)}`;
    body.innerHTML = `
      <p class="ct-intro">A cargo on a delivered (DES) contract must go to one named market. What is the right to send it to the other market instead worth, per ${(data.cargo_mmbtu / 1e6).toFixed(1)}m MMBtu cargo?</p>
      <div class="ct-tabs">${['fixed_asia', 'fixed_europe'].map(k =>
        `<button type="button" data-k="${k}" class="${k === side ? 'on' : ''}">Contract to ${k === 'fixed_asia' ? 'Asia' : 'Europe'}</button>`).join('')}</div>
      <dl class="ct-rows">
        ${today == null ? '' : `<dt>Right now</dt><dd><b>${m(today)}</b> ${today > 0 ? `if a cargo loaded today: ${other} pays more on the live prices` : `today: ${name} already pays more, so the right isn't used`}</dd>`}
        <dt>Fair price of the right</dt><dd><b>${m(c.fair_premium_usd)}</b> per cargo (${per(c.fair_premium_mmbtu)}), average ${span}, deciding only on prices known at loading</dd>
        <dt>With perfect hindsight</dt><dd>${m(c.hindsight_usd)}, the most it could have been worth</dd>
        <dt>How often it's used</dt><dd>${c.months_used} of ${c.months} months, wrong in ${c.months_used_wrong}. Best month ${m(c.best_month_usd)}, worst ${m(c.worst_month_usd)}</dd>
        <dt>Fair fee to give it up</dt><dd><b>${m(c.break_fee_usd)}</b> (${per(c.break_fee_mmbtu)}), the average gain when it is used. Real US contracts charge a $2.25–$3.00/MMBtu fixed fee, paid even when a buyer cancels a cargo</dd>
        <dt>Share the gain 50/50</dt><dd>Each side expects ${m(c.profit_share_50_usd)} per cargo. Allowed only in DES deals: regulators in Japan and the EU treat profit-sharing in FOB deals as anticompetitive</dd>
      </dl>
      <p class="ct-cap">Fair price of the right per cargo, by year</p><div class="ct-years">${years.map(([y, v]) =>
        `<div class="ct-y"><span>${y}</span><i class="${v < 0 ? 'neg' : ''}" style="width:${Math.max(2, Math.abs(v) / top * 100)}%"></i><b>${m(v)}</b></div>`).join('')}</div>
      <p class="muted">The value swings with how far prices and ships are out of sync: large in 2022, near zero in calm years, negative when the signal reverses late. Standard US FOB cargoes are already free to go anywhere; this prices the flexibility DES buyers and sellers trade.</p>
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
