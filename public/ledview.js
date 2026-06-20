// Visualisation partagée du ruban LED (dashboard + settings).
// Câblage physique : gauche 0→12 (haut→bas), bas 13→54 (gauche→droite),
// droite 55→66 (bas→haut). La colonne droite est en column-reverse côté CSS.
const LED_COUNT = 67;
const LED_LAYOUT = [
  { sel: '.led-left',   from: 0,  to: 12 },
  { sel: '.led-bottom', from: 13, to: 54 },
  { sel: '.led-right',  from: 55, to: 66 },
];

// Construit la disposition en U dans `container` et renvoie un tableau
// d'éléments indexé par numéro de LED (0..66).
function buildLedMonitor(container) {
  container.classList.add('led-monitor');
  container.innerHTML = `
    <div class="led-col led-left"></div>
    <div class="led-screen">ÉCRAN</div>
    <div class="led-col led-right"></div>
    <div class="led-bottom"></div>`;

  const ledEls = new Array(LED_COUNT);
  for (const seg of LED_LAYOUT) {
    const col = container.querySelector(seg.sel);
    for (let i = seg.from; i <= seg.to; i++) {
      const d = document.createElement('div');
      d.className = 'led';
      col.appendChild(d);
      ledEls[i] = d;
    }
  }
  return ledEls;
}

// Applique les couleurs {r,g,b,w} reçues du serveur aux points du U.
function applyLeds(ledEls, leds) {
  leds.forEach(({ r = 0, g = 0, b = 0, w = 0 }, i) => {
    const el = ledEls[i];
    if (!el) return;
    const cr = Math.min(255, r + w), cg = Math.min(255, g + w), cb = Math.min(255, b + w);
    const bright = (cr + cg + cb) / 3;
    if (bright < 4) {
      el.style.background = '#111';
      el.style.boxShadow  = 'none';
    } else {
      const col = `rgb(${cr},${cg},${cb})`;
      el.style.background = col;
      el.style.boxShadow  = bright > 80 ? `0 0 5px ${col}` : 'none';
    }
  });
}
