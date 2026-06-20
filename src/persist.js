// Persistance des réglages sur disque (data/settings.json).
// Chargé une fois au démarrage, écrit de façon "debouncée" à chaque modif.
const fs   = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const FILE     = path.join(DATA_DIR, 'settings.json');

let cache = undefined;

// Lit le fichier une seule fois (puis met en cache). {} si absent ou illisible.
function loadAll() {
  if (cache !== undefined) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    cache = {};
  }
  return cache;
}

let pending = null;
let timer   = null;

// Programme une écriture (regroupe les modifs rapprochées : drag de sliders, etc.)
function save(data) {
  pending = data;
  cache   = data; // garde le cache cohérent
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    const snapshot = pending;
    pending = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(FILE, JSON.stringify(snapshot, null, 2));
    } catch (e) {
      console.error('[PERSIST] Erreur écriture:', e.message);
    }
  }, 400);
}

module.exports = { loadAll, save };
