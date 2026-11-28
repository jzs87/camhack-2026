/* "Beat the market": six real months from 2021-22. The player sends a US cargo to Europe or Asia,
   then sees what paid more after shipping (the model, using that month's actual average prices),
   and where real US cargoes went (US government data). Uses the same 2022 event data as the
   history view. Remove this file's <script> tag in index.html to take the feature out. */
(() => {
  const CARGO_MMBTU = 3.6e6;   // a standard ~174,000 m3 cargo, as elsewhere on the page
  const ROUNDS = [
    { month: '2021-09', news: 'Gas prices are climbing worldwide ahead of winter.' },
    { month: '2021-12', news: "Russian troops mass on Ukraine's border. European gas hits record highs." },
    { month: '2022-03', news: 'Russia has invaded Ukraine.' },
    { month: '2022-06', news: 'A fire shuts Freeport LNG in Texas (8 June).' },
    { month: '2022-08', news: 'Europe races to fill its gas storage before winter.' },
    { month: '2022-11', news: "Europe's gas storage is nearly full." },
  ];
  const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const label = m => `${MON[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
  const pct = v => `${Math.round(v * 100)}%`;
  const money = v => v >= 1e6 ? `$${(v / 1e6).toFixed(0)}m` : `$${Math.round(v / 1e3)}k`;

  const el = document.createElement('div');
  el.className = 'intro game';
  el.hidden = true;
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'Beat the market');
  el.innerHTML = '<div class="intro-card game-card"><button type="button" class="intro-x" aria-label="Close">×</button><div class="g-body"></div></div>';
  document.body.appendChild(el);
  const body = el.querySelector('.g-body');

  let months = null, i = 0, picks = [];

  async function open() {
    el.hidden = false;
    if (!months) {
      body.innerHTML = '<p class="g-load">Loading 2021-22…</p>';
      try {
        const e = await API.event('2022');
        months = Object.fromEntries(e.months.map(m => [m.month, m]));
      } catch (err) { body.innerHTML = `<p class="g-load">Couldn't load the history (${err.message}).</p>`; return; }
    }
    i = 0; picks = [];
    start();
  }
  const close = () => { el.hidden = true; };

  function start() {
    body.innerHTML = `
      <p class="intro-kicker">Game</p>
      <h2>Beat the market</h2>
      <p class="g-lead">You run a US LNG export desk in 2021-22. For six real months, choose where to send a cargo: <b class="eu">Europe</b> or <b class="as">Asia</b>.
        Then see which paid more after shipping, and where real US cargoes went.</p>
      <div class="intro-go"><button type="button" class="intro-btn" data-act="next">Start</button></div>`;
  }

  function round() {
    const r = ROUNDS[i], m = months[r.month];
    body.innerHTML = `
      <p class="intro-kicker">Round ${i + 1} of ${ROUNDS.length} · ${label(r.month)}</p>
      <h2>${r.news}</h2>
      <div class="g-prices">
        <div><span>Europe (TTF)</span><b class="eu">$${m.ttf.toFixed(2)}</b></div>
        <div><span>Asia (JKM)</span><b class="as">$${m.jkm.toFixed(2)}</b></div>
      </div>
      <p class="g-hint">Monthly average gas prices, $/MMBtu. Asia is further away, so shipping there costs more.</p>
      <div class="intro-go">
        <button type="button" class="intro-btn g-eu" data-pick="Europe">Send to Europe</button>
        <button type="button" class="intro-btn g-as" data-pick="Asia">Send to Asia</button>
      </div>`;
  }

  function reveal(pick) {
    const r = ROUNDS[i], m = months[r.month];
    const best = m.gap_eu_asia >= 0 ? 'Europe' : 'Asia';
    const right = pick === best;
    const decided = (m.flows.Europe || 0) + (m.flows.Asia || 0);
    const realBest = decided ? (m.flows[best] || 0) / decided : null;
    picks.push({ right, realBest, value: Math.abs(m.gap_eu_asia) * CARGO_MMBTU });
    body.innerHTML = `
      <p class="intro-kicker">Round ${i + 1} of ${ROUNDS.length} · ${label(r.month)}</p>
      <h2 class="${right ? 'g-right' : 'g-wrong'}">${right ? 'Right call.' : 'Wrong way.'}</h2>
      <p class="g-res">After shipping, <b class="${best === 'Europe' ? 'eu' : 'as'}">${best}</b> paid <b>$${Math.abs(m.gap_eu_asia).toFixed(2)}/MMBtu</b> more:
        about <b>${money(Math.abs(m.gap_eu_asia) * CARGO_MMBTU)}</b> on one cargo. ${right ? 'You got it.' : `Sending it to ${pick} gave that up.`}</p>
      <div class="g-real">
        <span>Where real US cargoes went that month</span>
        <div class="g-bar"><i class="eu" style="width:${pct(m.flows.Europe || 0)}"></i><i class="as" style="width:${pct(m.flows.Asia || 0)}"></i><i class="ot" style="width:${pct(1 - (m.flows.Europe || 0) - (m.flows.Asia || 0))}"></i></div>
        <small><b class="eu">${pct(m.flows.Europe || 0)} Europe</b> · <b class="as">${pct(m.flows.Asia || 0)} Asia</b> · ${pct(1 - (m.flows.Europe || 0) - (m.flows.Asia || 0))} elsewhere</small>
      </div>
      ${realBest != null && realBest < 0.6 ? `<p class="g-note">Most real cargoes went the other way: contracts signed months earlier, and decisions made on last month's prices.</p>` : ''}
      <div class="intro-go"><button type="button" class="intro-btn" data-act="next">${i + 1 < ROUNDS.length ? 'Next month' : 'See your score'}</button></div>`;
  }

  function score() {
    const n = picks.length, mine = picks.filter(p => p.right).length;
    const real = picks.filter(p => p.realBest != null);
    const realAvg = real.reduce((a, p) => a + p.realBest, 0) / (real.length || 1);
    const missed = picks.filter(p => !p.right).reduce((a, p) => a + p.value, 0);
    body.innerHTML = `
      <p class="intro-kicker">Your score</p>
      <h2>You picked the better market ${mine} out of ${n} times.</h2>
      <div class="g-score">
        <div><b>${mine}/${n}</b><span>You</span></div>
        <div><b>${n}/${n}</b><span>Our model (with hindsight prices)</span></div>
        <div><b class="bad">${pct(realAvg)}</b><span>of real US cargoes went to the better market</span></div>
      </div>
      <p class="g-res">${mine === n ? 'Perfect: you beat the real market.' : `Your wrong calls gave up about <b>${money(missed)}</b> across ${n - mine} ${n - mine === 1 ? 'cargo' : 'cargoes'}.`}
        Even when the gap was huge, real cargoes kept going the less profitable way. <b>That's prices and ships out of sync</b>, and it's what our live map shows as it happens.</p>
      <p class="g-hint">Fair warning: you and the model both saw each month's average prices, which nobody knew in advance. Cargo size assumed 3.6 million MMBtu. Estimates.</p>
      <div class="intro-go">
        <button type="button" class="intro-btn" data-act="live">See today's ships</button>
        <button type="button" class="intro-btn alt" data-act="again">Play again</button>
      </div>`;
  }

  body.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.pick) return reveal(b.dataset.pick);
    const act = b.dataset.act;
    if (act === 'next') { if (picks.length > i) i++; return i < ROUNDS.length && picks.length === i ? round() : score(); }
    if (act === 'again') { i = 0; picks = []; return round(); }
    if (act === 'live') { close(); document.querySelector('.modetoggle button[data-mode="live"]').click(); }
  });
  el.querySelector('.intro-x').addEventListener('click', close);
  el.addEventListener('click', e => { if (e.target === el) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !el.hidden) close(); });

  // "Play" in the top bar, and on the intro card
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'aboutbtn playbtn';
  btn.textContent = 'Play';
  btn.title = 'Beat the market: a 1-minute game on real 2021-22 months';
  btn.addEventListener('click', open);
  const toggle = document.querySelector('.modetoggle');
  toggle.parentNode.insertBefore(btn, toggle);
  const go = document.querySelector('.intro .intro-go');
  if (go) {
    const b2 = document.createElement('button');
    b2.type = 'button'; b2.className = 'intro-btn alt'; b2.textContent = 'Beat the market (game)';
    b2.addEventListener('click', () => { document.querySelector('.intro').hidden = true; open(); });
    go.appendChild(b2);
  }
  window.Game = { open };
})();
