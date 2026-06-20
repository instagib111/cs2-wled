const dgram = require('dgram');
const { WLED_IP, WLED_UDP_PORT, WLED_BRIGHTNESS, LED_COUNT, REVERSE } = require('../config');

const WLED_URL = `http://${WLED_IP}/json/state`;

// --- Transport : protocole realtime UDP DRGBW de WLED ---
// On a quitté HTTP : à 15 img/s le serveur HTTP de l'ESP s'épuisait (sockets saturées →
// ruban figé) et le WiFi ajoutait de la latence à chaque connexion TCP. Le realtime UDP
// envoie chaque trame en un seul datagramme « fire-and-forget » : pas de handshake, pas de
// socket à fermer, latence minimale. Format DRGBW (en-tête 2 octets + R,G,B,W par LED) :
//   octet 0 : 3  → protocole DRGBW
//   octet 1 : N  → secondes d'attente après le dernier paquet avant retour au mode normal
//   octets 2.. : r,g,b,w pour chaque LED, à partir de la LED 0
// 67 LEDs → 2 + 67*4 = 270 octets, largement sous la limite d'un datagramme (367 LEDs).
const DRGBW          = 3;
// 2 s : le heartbeat (RESYNC_MS=1000 dans ledMapper) renvoie une trame au moins 1×/s, donc
// on reste toujours en realtime pendant le fonctionnement. Si le programme s'arrête/plante,
// WLED revient à son mode normal après 2 s au lieu de rester figé.
const REALTIME_TIMEOUT = 2;

const sock = dgram.createSocket('udp4');
sock.on('error', (err) => { stats.lastError = err.message; });

// Stats d'envoi (diagnostic des gels) : on suit succès/échecs et la date du dernier succès.
const stats = { ok: 0, fail: 0, lastOkAt: 0, lastFailAt: 0, lastError: null, inFlight: 0 };
function getWledStats() { return stats; }

// Envoie un tableau de 67 couleurs {r,g,b,w} à WLED via UDP DRGBW.
// REVERSE inverse l'ordre des pixels pour coller au câblage physique.
function sendLeds(leds) {
  const ordered = REVERSE ? leds.slice().reverse() : leds;

  const buf = Buffer.allocUnsafe(2 + ordered.length * 4);
  buf[0] = DRGBW;
  buf[1] = REALTIME_TIMEOUT;
  for (let i = 0; i < ordered.length; i++) {
    const { r = 0, g = 0, b = 0, w = 0 } = ordered[i];
    const o = 2 + i * 4;
    buf[o]     = r & 0xff;
    buf[o + 1] = g & 0xff;
    buf[o + 2] = b & 0xff;
    buf[o + 3] = w & 0xff;
  }

  stats.inFlight++;
  // L'envoi UDP rend la main quasi instantanément (l'OS prend le datagramme en charge) :
  // pas de round-trip réseau, donc pas de timeout à gérer comme en HTTP.
  return new Promise((resolve) => {
    sock.send(buf, WLED_UDP_PORT, WLED_IP, (err) => {
      stats.inFlight--;
      if (err) {
        stats.fail++; stats.lastFailAt = Date.now(); stats.lastError = err.message;
        resolve(false);
      } else {
        stats.ok++; stats.lastOkAt = Date.now();
        resolve(true);
      }
    });
  });
}

// Force l'allumage + la luminosité une seule fois au démarrage. Le flux realtime UDP ne
// transporte pas la luminosité : WLED applique celle stockée sur le device, donc on la
// règle ici via une requête HTTP ponctuelle (sans impact sur la latence du flux temps réel).
async function initWled() {
  try {
    await fetch(WLED_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Connection': 'close' },
      body: JSON.stringify({ on: true, bri: WLED_BRIGHTNESS }),
      signal: AbortSignal.timeout(1000),
    });
    return true;
  } catch {
    return false;
  }
}

// Éteint tout le ruban
async function clearLeds() {
  const off = Array(LED_COUNT).fill({ r: 0, g: 0, b: 0, w: 0 });
  await sendLeds(off);
}

module.exports = { sendLeds, clearLeds, initWled, getWledStats };
