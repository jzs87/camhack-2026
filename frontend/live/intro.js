/* A 10-second intro for judges, shown when the page opens (add ?intro=0 to skip it), and again
   from the "About" button in the top bar. Every number on it has a source. */
(() => {
  const el = document.createElement('div');
  el.className = 'intro';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-labelledby', 'introTitle');
  el.innerHTML = `
    <div class="intro-card">
      <button type="button" class="intro-x" aria-label="Close">×</button>
      <p class="intro-kicker">Out of Sync: Prices vs Ships</p>
      <h2 id="introTitle">Gas prices move in days. Tankers take weeks to follow.</h2>
      <ol class="intro-steps">
        <li><b>The stakes.</b> The US is the world's biggest exporter of liquefied natural gas (LNG): <b>26% of all LNG shipped worldwide in 2025</b>, about 15 billion cubic feet a day.<a class="src" href="https://www.eia.gov/todayinenergy/detail.php?id=67864" target="_blank" rel="noopener">EIA</a></li>
        <li><b>The problem.</b> Each cargo should go wherever pays most. Many don't: they're sold months ahead, or the ship's charterer sends them home. Prices and ships fall out of sync.</li>
        <li><b>What we built.</b> We track real LNG tankers live, price every route for each one (gas, shipping, canals, war-risk insurance), and show which ships are heading the wrong way and what it costs.</li>
        <li><b>Why it matters.</b> In the 2022 energy crisis Europe paid far more, yet about a quarter of US cargoes still went elsewhere. Our estimate: <b class="std-only">$9.3bn of profit missed</b><b class="adv-only">about $8.4bn of profit missed</b><span class="adv-only">, using only the futures prices traders could see when each cargo loaded</span>.</li>
      </ol>
      <div class="intro-go">
        <button type="button" class="intro-btn" data-go="live">See the live ships</button>
        <button type="button" class="intro-btn alt" data-go="2022">2022: Russo-Ukraine War</button>
        <button type="button" class="intro-btn alt" data-go="2026">See 2026: Iran War</button>
      </div>
      <details class="intro-how">
        <summary>How it works, and its limits</summary>
        <div class="intro-cols">
          <div>
            <h3>How it works</h3>
            <ul>
              <li><b>Ships:</b> live positions from the free AIS feed (aisstream.io) around the US Gulf, the canals and ocean gateways. Out of range, we move a ship along its route at its last speed and mark it as estimated.</li>
              <li><b>Prices:</b> Henry Hub (US gas) and TTF (Europe) delayed futures, JKM (Asia) futures, refreshed every few minutes.</li>
              <li><b>The model:</b> for each ship, profit at each destination = sale price − US gas cost − shipping (charter, fuel, gas boiling off, canal fees and waits, war-risk insurance, interest), at the best speed and route.</li>
              <li><b>History:</b> monthly prices and US government exports by destination, 2021 to 2026, to test the model.<a class="src" href="https://www.eia.gov/todayinenergy/detail.php?id=55920" target="_blank" rel="noopener">EIA</a></li>
            </ul>
          </div>
          <div>
            <h3>Limits</h3>
            <ul>
              <li>Cargo size is estimated from each ship's length and width.</li>
              <li>Contract terms are private. We name a charterer only where a public article does.</li>
              <li>Only Europe (TTF) and Asia (JKM) have public prices. Cargoes to other places are shown but not counted.</li>
              <li class="std-only">The 2022 replay uses each month's actual average prices, which no trader knew in advance.</li>
              <li class="adv-only">The replays use the futures prices known when each cargo loaded, so no hindsight, but monthly averages, not each cargo's real price.</li>
              <li>Every money figure is an estimate.</li>
            </ul>
          </div>
        </div>
      </details>
    </div>`;
  document.body.appendChild(el);

  const open = () => { el.hidden = false; el.querySelector('.intro-btn').focus(); };
  const close = () => { el.hidden = true; };
  el.querySelector('.intro-x').addEventListener('click', close);
  el.addEventListener('click', e => { if (e.target === el) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !el.hidden) close(); });
  el.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => {
    close();
    document.querySelector(`.modetoggle button[data-mode="${b.dataset.go}"]`).click();
  }));

  // "About" button in the top bar
  const about = document.createElement('button');
  about.type = 'button';
  about.className = 'aboutbtn';
  about.textContent = 'About';
  about.addEventListener('click', open);
  const toggle = document.querySelector('.modetoggle');
  toggle.parentNode.insertBefore(about, toggle);

  if (new URLSearchParams(location.search).get('intro') === '0') close(); else open();
})();
