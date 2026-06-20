const express = require('express');
const path     = require('path');
const fs       = require('fs');
const { PORT } = require('../config');
const gameState = require('./gameState');
const { render, onEvent, getLastLeds, triggerPreview, getPipelineState } = require('./ledMapper');
const { clearLeds, initWled, getWledStats } = require('./wled');
const settings     = require('./settings');
const animSettings = require('./animSettings');
const persist      = require('./persist');

// --- Log de diagnostic (gel du ruban) ---
const LOG_FILE = path.join(__dirname, '..', 'data', 'wled-debug.log');
function logLine(msg) {
  const line = `${new Date().toISOString()} ${msg}\n`;
  try { fs.appendFileSync(LOG_FILE, line); } catch {}
}

// Sauvegarde (debouncée) de tous les réglages persistés sur disque.
function persistSettings() {
  persist.save({ settings, animations: animSettings });
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

// SSE
const sseClients   = new Set();
const recentEvents = [];
let lastBroadcast  = { state: null, events: [], settings };

// Dernier payload reçu — partagé avec la boucle de rendu
let lastPayload = null;
let rendering   = false;

// État simulé (mode test) — quand défini, il remplace l'état réel du jeu
let simState         = null;
let simBombPlantedAt = null;   // timestamp de la pose simulée (décompte vivant)
let simBombTimers    = [];

let renderStartedAt = 0;     // pour le watchdog
let renderTicks     = 0;

// Boucle de rendu continue à 25fps — indépendante des payloads CS2
setInterval(async () => {
  // Watchdog : si une itération est "en cours" depuis trop longtemps (render bloqué),
  // on libère le verrou pour que la boucle reparte au lieu de figer le ruban à jamais.
  if (rendering && Date.now() - renderStartedAt > 2000) {
    logLine('[WATCHDOG] render bloqué >2s → reset du verrou');
    rendering = false;
  }
  if (rendering) return;
  rendering = true;
  renderStartedAt = Date.now();
  renderTicks++;
  try {
    let state = simState ?? gameState.getState(lastPayload ?? {});
    if (simState && simBombPlantedAt !== null) {
      const elapsed = (Date.now() - simBombPlantedAt) / 1000;
      // On libère la bombe simulée si le décompte est terminé (filet de sécurité) OU si
      // le round n'est plus 'live' (phase passée sur Fin/Freeze) — comme en vraie partie,
      // un round terminé libère la bombe, sinon le ruban resterait bloqué en rouge.
      if (elapsed >= 40 || state.roundPhase !== 'live') {
        clearSimBomb();
      } else {
        state = { ...state, bombState: 'planted', bombCountdown: 40 - elapsed };
      }
    }
    await render(state);
  } catch {}
  rendering = false;
}, 40);

// Heartbeat de diagnostic (toutes les 2 s) : journalise l'état du pipeline et signale
// un gel probable (le serveur tourne mais plus aucun envoi WLED ne réussit).
let prevTicks = 0;
let frozenLogged = false;
setInterval(() => {
  const w  = getWledStats();
  const ps = getPipelineState();
  const sinceOk = w.lastOkAt ? Date.now() - w.lastOkAt : -1;
  const loopAlive = renderTicks - prevTicks;
  prevTicks = renderTicks;

  // Gel suspecté : la boucle de rendu tourne (loopAlive>0) mais aucun envoi WLED réussi
  // depuis >3 s alors qu'on est allumé → on le consigne une seule fois (jusqu'au retour).
  const suspectFrozen = settings.powered && loopAlive > 0 && sinceOk > 3000;
  if (suspectFrozen && !frozenLogged) {
    frozenLogged = true;
    logLine(`[GEL?] loopAlive=${loopAlive} sinceOk=${sinceOk}ms ok=${w.ok} fail=${w.fail} inFlight=${w.inFlight} wledSending=${ps.wledSending} pending=${ps.hasPending} lastErr=${w.lastError}`);
  }
  if (!suspectFrozen && frozenLogged) {
    frozenLogged = false;
    logLine(`[OK] WLED répond de nouveau (ok=${w.ok} fail=${w.fail})`);
  }
}, 2000);

// Broadcast des LEDs à 10fps pour la visualisation web
let lastLedBroadcastJson = '';
setInterval(() => {
  if (sseClients.size === 0) return;
  const leds = getLastLeds();
  if (!leds.length) return;
  const json = JSON.stringify(leds);
  if (json === lastLedBroadcastJson) return;
  lastLedBroadcastJson = json;
  const data = `data: ${JSON.stringify({ leds })}\n\n`;
  for (const client of sseClients) client.write(data);
}, 100);

app.get('/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  res.write(`data: ${JSON.stringify(lastBroadcast)}\n\n`);
  sseClients.add(res);
  req.on('close', () => sseClients.delete(res));
});

function broadcast(state, newEvents) {
  for (const ev of newEvents) recentEvents.unshift({ ...ev, time: Date.now() });
  if (recentEvents.length > 40) recentEvents.length = 40;
  lastBroadcast = { state, events: recentEvents, settings: { ...settings } };
  const data = `data: ${JSON.stringify(lastBroadcast)}\n\n`;
  for (const client of sseClients) client.write(data);
}

// API config
app.get('/api/config', (req, res) => res.json(settings));

app.post('/api/config', (req, res) => {
  if (typeof req.body.powered === 'boolean') settings.powered = req.body.powered;
  if (req.body.bgColor) Object.assign(settings.bgColor, req.body.bgColor);
  persistSettings();
  res.json(settings);
  // Propager aux clients SSE
  const data = `data: ${JSON.stringify({ ...lastBroadcast, settings: { ...settings } })}\n\n`;
  for (const client of sseClients) client.write(data);
});

app.post('/cs2', async (req, res) => {
  res.sendStatus(200);
  const payload = req.body;
  lastPayload   = payload;

  console.log(`[CS2] phase: ${payload.round?.phase ?? '?'} | HP: ${payload.player?.state?.health ?? '?'} | c4: ${Object.values(payload.player?.weapons ?? {}).some(w => w.name === 'weapon_c4') ? 'oui' : 'non'}`);

  const events = gameState.update(payload);
  const state  = gameState.getState(payload);

  for (const event of events) {
    console.log('[EVENT]', event);
    await onEvent(event, state);
  }

  broadcast(state, events);
});

// --- Animations API ---
app.get('/api/animations', (req, res) => res.json(animSettings));

app.patch('/api/animations/:name', (req, res) => {
  const key = req.params.name;
  if (!animSettings[key]) return res.status(404).json({ error: 'Unknown animation' });
  const { color, duration, type, segStart, segEnd, enabled, speed, loops } = req.body;
  if (color)                          Object.assign(animSettings[key].color, color);
  if (typeof duration === 'number')   animSettings[key].duration = duration;
  if (typeof type === 'string')       animSettings[key].type     = type;
  if (typeof segStart === 'number')   animSettings[key].segStart = segStart;
  if (typeof segEnd === 'number')     animSettings[key].segEnd   = segEnd;
  if (typeof enabled === 'boolean')   animSettings[key].enabled  = enabled;
  if (typeof speed === 'number')      animSettings[key].speed    = speed;
  if (typeof loops === 'number')      animSettings[key].loops    = loops;
  persistSettings();
  res.json(animSettings[key]);
});

// Événements terminaux : ils marquent la fin du round/de la bombe. Comme dans une vraie
// partie (la phase 'over' libère la bombe), ils coupent le décompte simulé en cours —
// sinon le compte à rebours reprend sous l'animation une fois l'overlay terminé.
const TERMINAL_EVENTS = ['ROUND_WIN', 'ROUND_LOSE', 'BOMB_EXPLODED', 'BOMB_DEFUSED'];

app.post('/api/preview/:name', (req, res) => {
  const key = req.params.name;
  if (!animSettings[key] && key !== 'ALL_ENEMIES_DEAD')
    return res.status(404).json({ error: 'Unknown animation' });
  if (TERMINAL_EVENTS.includes(key)) clearSimBomb();
  triggerPreview(key);
  res.json({ ok: true });
});

// --- Simulation (mode test : injecte un faux état de jeu) ---
function clamp(v, lo, hi, def) {
  v = Number(v);
  if (!Number.isFinite(v)) return def;
  return Math.max(lo, Math.min(hi, v));
}

function buildSimState(p) {
  const ammoMax = clamp(p.ammoMax, 0, 200, 0);
  const ammo = ammoMax > 0
    ? { clip: clamp(p.ammoClip, 0, ammoMax, 0), clipMax: ammoMax, reserve: 90 }
    : null;
  return {
    health:        clamp(p.health, 0, 100, 100),
    armor:         clamp(p.armor, 0, 100, 0),
    roundKills:    clamp(p.kills, 0, 99, 0),
    ammo,
    bombState:     p.bomb === 'planted' ? 'planted' : null,
    bombCountdown: p.bomb === 'planted' ? clamp(p.bombCountdown, 0, 40, 30) : 0,
    roundPhase:    ['live', 'freezetime', 'over'].includes(p.phase) ? p.phase : 'live',
    playerTeam:    p.team === 'T' ? 'T' : 'CT',
    inMenu:        false,
  };
}

app.post('/api/simulate', (req, res) => {
  if (req.body.enabled === false) {
    simState = null;
    clearSimBomb();
    broadcast(gameState.getState(lastPayload ?? {}), []);
    return res.json({ enabled: false });
  }
  simState = buildSimState(req.body);
  broadcast(simState, []); // synchronise aussi les stats du dashboard
  res.json({ enabled: true, state: simState });
});

function clearSimBomb() {
  simBombTimers.forEach(clearTimeout);
  simBombTimers    = [];
  simBombPlantedAt = null;
}

// Lance un décompte de bombe simulé : pose → alertes 20/15/10/5s → explosion (40s).
function startSimBomb() {
  clearSimBomb();
  simBombPlantedAt = Date.now();
  triggerPreview('BOMB_PLANTED');
  broadcast({ ...simState, bombState: 'planted', bombCountdown: 40 }, [{ type: 'BOMB_PLANTED' }]);

  for (const t of [20, 15, 10, 5]) {
    simBombTimers.push(setTimeout(() => {
      if (simBombPlantedAt === null) return;
      triggerPreview(`BOMB_COUNTDOWN_${t}`);
    }, (40 - t) * 1000));
  }

  simBombTimers.push(setTimeout(() => {
    if (simBombPlantedAt === null) return;
    triggerPreview('BOMB_EXPLODED');
    clearSimBomb();
    broadcast({ ...simState, bombState: null, bombCountdown: 0 }, [{ type: 'BOMB_EXPLODED' }]);
  }, 40000));
}

app.post('/api/simulate/bomb', (req, res) => {
  if (!simState) simState = buildSimState(req.body || {});
  startSimBomb();
  res.json({ ok: true });
});

app.get('/cs2', (_, res) => res.sendStatus(200));

app.listen(PORT, () => {
  console.log(`CS2-WLED écoute sur http://127.0.0.1:${PORT}/cs2`);
  console.log(`Dashboard      → http://127.0.0.1:${PORT}/`);
  console.log('En attente du jeu...');
  // Force on:true + luminosité sur le device (le flux UDP ne la transporte pas).
  initWled().then((ok) => console.log(ok ? '[WLED] init OK (on + luminosité)' : '[WLED] init HTTP échouée (luminosité device conservée)'));
});

process.on('SIGINT', async () => {
  await clearLeds();
  process.exit(0);
});
