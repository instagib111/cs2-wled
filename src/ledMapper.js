const { LED_COUNT, SEGMENTS: S } = require('../config');
const { sendLeds } = require('./wled');
const settings     = require('./settings');
const animSettings = require('./animSettings');

// --- Couleurs ---
const BLACK = { r: 0, g: 0, b: 0, w: 0 };
const WHITE = { r: 0, g: 0, b: 0, w: 255 };
function rgb(r, g, b)     { return { r, g, b, w: 0 }; }

// Atténue une couleur d'un facteur f (0→1).
function scale(c, f) {
  return { r: Math.round(c.r * f), g: Math.round(c.g * f), b: Math.round(c.b * f), w: Math.round((c.w || 0) * f) };
}

// Couleur d'équipe — sert de fond de cadre dans la vue live.
function teamColor(team) {
  return team === 'CT' ? rgb(0, 60, 200)
       : team === 'T'  ? rgb(200, 70, 0)
       : rgb(60, 60, 60);
}

// Largeur (en LEDs) de la zone centrale du bas réservée au minuteur de bombe.
const BOMB_ZONE_WIDTH = 14;

function lerp(a, b, t) {
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
    w: Math.round((a.w || 0) + ((b.w || 0) - (a.w || 0)) * t),
  };
}

function fill(leds, start, end, color) {
  for (let i = start; i <= end; i++) leds[i] = { ...color };
}

// reverse=true → la barre se remplit depuis `end` vers `start` (pour une colonne dont
// l'index croît du haut vers le bas mais qu'on veut remplir du bas vers le haut).
function bar(leds, start, end, ratio, colorOn, colorOff = BLACK, reverse = false) {
  const total = end - start + 1;
  const lit   = Math.round(Math.max(0, Math.min(1, ratio)) * total);
  for (let i = 0; i < total; i++) {
    const idx = reverse ? end - i : start + i;
    leds[idx] = i < lit ? { ...colorOn } : { ...colorOff };
  }
}

// --- Système d'overlay (événements ponctuels) ---
let overlay = null;

// Priorité des animations : un overlay en cours n'est jamais interrompu par un
// événement de priorité STRICTEMENT inférieure. Le résultat de round (5) coupe tout
// le reste du jeu ; le retour menu (quitter la partie) coupe absolument tout — géré
// directement dans render(). Clé absente → 0 (la plus faible).
const PRIORITY = {
  // 1 — mineur / ambiant
  LOW_AMMO: 1, EMPTY_AMMO: 1, ENEMY_DIED: 1, TEAMMATE_DIED: 1, OTHER_DIED: 1,
  // 2 — mes kills
  PLAYER_KILL_CT: 2, PLAYER_KILL_T: 2,
  // 3 — bombe : pose + alertes de compte à rebours
  BOMB_PLANTED: 3,
  BOMB_COUNTDOWN_20: 3, BOMB_COUNTDOWN_15: 3, BOMB_COUNTDOWN_10: 3, BOMB_COUNTDOWN_5: 3,
  // 4 — événements majeurs
  PLAYER_DIED: 4, BOMB_EXPLODED: 4, BOMB_DEFUSED: 4, ALL_ENEMIES_DEAD: 4,
  // 5 — résultat du round : coupe tout le jeu
  ROUND_WIN: 5, ROUND_LOSE: 5,
  // 6 — fin de partie : priorité maximale parmi les événements
  MATCH_WON: 6, MATCH_LOST: 6,
};

function setOverlay(color, durationMs, type = 'flash', segStart = 0, segEnd = LED_COUNT - 1, speed = 1, loops = 1, priority = 0) {
  overlay = { color, until: Date.now() + durationMs, startedAt: Date.now(), totalDuration: durationMs, type, segStart, segEnd, speed, loops, priority };
}

// Un overlay plus important est-il encore en cours ? (sert à ne pas l'interrompre)
function overlayBlocks(priority) {
  return overlay && Date.now() < overlay.until && (overlay.priority ?? 0) > priority;
}

function overlayCycleDur(ov) {
  const s = ov.speed || 1;
  const l = ov.loops ?? 1;
  if (l > 0) return ov.totalDuration / l / s;
  // loops=0 → infinite : période naturelle du type
  const base = ov.type === 'strobe' ? 100 : 600;
  return base / s;
}

// --- Animation "tous les ennemis morts" ---
let allEnemiesDeadAt = null;

// Suivi du retour au menu : quitter la partie doit tout couper (overlay + anims spéciales).
let wasInMenu = false;

// --- Cache LEDs + envoi fire-and-forget (ne bloque jamais la boucle de rendu) ---
const MIN_INTERVAL = 67; // max ~15fps vers WLED

let lastLedJson = '';
let wledSending = false;
let lastSentAt  = 0;
let lastLeds    = [];
let pendingLeds = null;   // dernière frame en attente (coalescée)
let flushTimer  = null;

let sendingSince = 0;

// Envoie la dernière frame en attente vers WLED en respectant MIN_INTERVAL.
// Garantit que la frame la plus récente finit toujours par partir (jamais perdue).
function flushWled() {
  // Garde-fou : si un envoi reste "en cours" anormalement longtemps (>1,5 s, alors qu'un
  // envoi UDP rend la main quasi instantanément), on considère le verrou bloqué et on le
  // libère pour ne pas figer le pipeline d'envoi à jamais.
  if (wledSending && Date.now() - sendingSince > 1500) wledSending = false;
  if (wledSending || !pendingLeds) return;

  const wait = MIN_INTERVAL - (Date.now() - lastSentAt);
  if (wait > 0) {
    if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; flushWled(); }, wait);
    return;
  }

  const leds  = pendingLeds;
  pendingLeds = null;
  wledSending = true;
  sendingSince = Date.now();
  lastSentAt  = Date.now();
  sendLeds(leds)
    .catch(() => {})
    .finally(() => { wledSending = false; flushWled(); }); // renvoie ce qui est arrivé pendant l'envoi
}

// État du pipeline d'envoi (diagnostic).
function getPipelineState() {
  return { wledSending, hasPending: pendingLeds !== null, msSinceLastSent: Date.now() - lastSentAt };
}

// Re-pousse la dernière trame vers WLED au moins 1×/s même si rien ne change.
// L'envoi WLED est du fire-and-forget sans accusé : si la trame FINALE d'une animation
// se perd (WiFi/timeout), le ruban resterait figé dessus (ex. explosion qui finit plein
// rouge) car plus rien ne « change » ensuite. Ce heartbeat rattrape la perte en <1 s.
const RESYNC_MS = 1000;

function sendIfChanged(leds) {
  const json    = JSON.stringify(leds);
  const changed = json !== lastLedJson;
  if (changed) {
    lastLedJson = json;
    lastLeds    = leds.map(l => ({ ...l }));
  }
  if ((changed || Date.now() - lastSentAt > RESYNC_MS) && lastLeds.length) {
    pendingLeds = lastLeds;
    flushWled();
  }
}

function getLastLeds() { return lastLeds; }

// --- Rendu principal ---
async function render(state) {
  const now  = Date.now();
  const leds = Array(LED_COUNT).fill(null).map(() => ({ ...BLACK }));

  // === LEDs éteintes ===
  if (!settings.powered) {
    sendIfChanged(leds);
    return;
  }

  // === Quitter la partie (retour menu) — priorité maximale : coupe TOUT ===
  // Déclenché sur la frame de transition jeu → menu, pour que rien ne survive (overlay
  // d'événement, explosion verte…). On ne re-coupe pas ensuite, ce qui laisse les
  // prévisualisations s'afficher normalement quand le jeu n'est pas lancé.
  if (state.inMenu && !wasInMenu) {
    overlay          = null;
    allEnemiesDeadAt = null;
  }
  wasInMenu = state.inMenu;

  // === Overlay actif — priorité absolue (preview, événements) ===
  if (overlay && now < overlay.until) {
    const { color, type, segStart: s0, segEnd: s1, loops } = overlay;
    const elapsed    = now - overlay.startedAt;
    const cycleDur   = overlayCycleDur(overlay);
    const cyclesDone = Math.floor(elapsed / cycleDur);

    if (loops > 0 && cyclesDone >= loops) {
      overlay = null; // tous les cycles terminés → on passe au rendu normal
    } else {
      const cp = (elapsed % cycleDur) / cycleDur; // progression 0→1 dans le cycle courant

      if (type === 'pulse') {
        const i = Math.sin(cp * Math.PI);
        fill(leds, s0, s1, { r: Math.round(color.r*i), g: Math.round(color.g*i), b: Math.round(color.b*i), w: Math.round((color.w||0)*i) });
      } else if (type === 'sweep') {
        const lit = Math.round(cp * (s1 - s0 + 1));
        for (let i = s0; i <= s1; i++) leds[i] = (i-s0) < lit ? {...color} : {...BLACK};
      } else if (type === 'explosion') {
        const center = Math.round((s0+s1)/2);
        const radius = Math.round(cp * ((s1-s0)/2) + 0.5);
        for (let i = s0; i <= s1; i++) {
          const d = Math.abs(i-center);
          if (d <= radius) {
            const b = 1 - (d/(radius+1))*0.35;
            leds[i] = { r:Math.round(color.r*b), g:Math.round(color.g*b), b:Math.round(color.b*b), w:Math.round((color.w||0)*b) };
          }
        }
      } else if (type === 'strobe') {
        fill(leds, s0, s1, cp < 0.5 ? color : BLACK);
      } else { // flash
        fill(leds, s0, s1, loops > 1 ? (cp < 0.5 ? color : BLACK) : color);
      }
      sendIfChanged(leds);
      return;
    }
  }
  if (overlay && now >= overlay.until) overlay = null;

  // === Menu CS2 — couleur de fond statique ===
  if (state.inMenu) {
    const { r, g, b } = settings.bgColor;
    fill(leds, 0, LED_COUNT - 1, { r, g, b, w: settings.bgColor.w ?? 0 });
    sendIfChanged(leds);
    return;
  }

  // === Animation tous ennemis morts ===
  if (allEnemiesDeadAt) {
    const elapsed = (now - allEnemiesDeadAt) / 1000;
    if (elapsed < 1.8) {
      const center = Math.floor(LED_COUNT / 2);

      if (elapsed < 0.5) {
        // Phase 1 : explosion verte depuis le centre
        const spread = Math.round((elapsed / 0.5) * (LED_COUNT / 2 + 1));
        for (let i = 0; i < LED_COUNT; i++) {
          const dist = Math.abs(i - center);
          if (dist <= spread) {
            const brightness = 1 - (dist / (spread + 1)) * 0.2;
            leds[i] = dist === spread
              ? { r: 200, g: 255, b: 200, w: 0 }               // front blanc-vert
              : rgb(0, Math.round(230 * brightness), 0);
          }
        }
      } else {
        // Phase 2 : tout vert, pulse doux puis extinction
        const fadeRatio = Math.max(0, 1 - (elapsed - 0.5) / 1.3);
        const sinVal    = 0.6 + 0.4 * Math.sin((elapsed - 0.5) * Math.PI * 3);
        const intensity = Math.round(220 * fadeRatio * sinVal);
        fill(leds, 0, LED_COUNT - 1, rgb(0, intensity, 0));
      }

      sendIfChanged(leds);
      return;
    }
    allEnemiesDeadAt = null;
  }

  // === Mode bombe plantée — affichage non-invasif ===
  // On garde toute la vue normale (vie/armure/munitions) et on superpose le minuteur de
  // bombe sur une zone centrale du bas : le reste des informations reste lisible.
  if (state.bombState === 'planted') {
    renderLive(leds, state);
    renderBombTimer(leds, state, now);
    sendIfChanged(leds);
    return;
  }

  // === Vue normale (cadre symétrique) ===
  renderLive(leds, state);

  sendIfChanged(leds);
}

// Vue live "cadre symétrique" : bas=vie, gauche=armure, droite=munitions.
// Le fond du cadre prend la couleur d'équipe ; son intensité encode la phase de round
// (freezetime = respiration calme ; live = discret ; over = gris).
function renderLive(leds, state) {
  let bg;
  if (state.roundPhase === 'freezetime') {
    const pulse = 0.2 + 0.4 * (0.5 + 0.5 * Math.sin(Date.now() / 500));
    bg = scale(teamColor(state.playerTeam), pulse);
  } else if (state.roundPhase === 'over') {
    bg = scale(rgb(60, 60, 60), 0.5);
  } else {
    bg = scale(teamColor(state.playerTeam), 0.15);
  }

  renderHealth(leds, state, bg);
  renderArmor(leds, state, bg);
  renderAmmo(leds, state, bg);
}

function renderHealth(leds, state, bg = BLACK) {
  const ratio = state.health / 100;
  const color = ratio > 0.5
    ? lerp(rgb(255, 140, 0), rgb(0, 220, 0),  (ratio - 0.5) * 2)
    : lerp(rgb(180, 0,   0), rgb(255, 140, 0), ratio * 2);
  bar(leds, S.HEALTH.start, S.HEALTH.end, ratio, color, bg);
}

function renderArmor(leds, state, bg = BLACK) {
  // Colonne gauche : l'index croît du haut vers le bas → reverse pour remplir bas→haut.
  bar(leds, S.ARMOR.start, S.ARMOR.end, state.armor / 100, rgb(0, 80, 220), bg, true);
}

function renderAmmo(leds, state, bg = BLACK) {
  if (!state.ammo) {
    fill(leds, S.AMMO.start, S.AMMO.end, bg);
    return;
  }
  // Colonne droite : l'index croît du bas vers le haut → remplissage direct bas→haut.
  const ratio = state.ammo.clipMax > 0 ? state.ammo.clip / state.ammo.clipMax : 0;
  const color = ratio <= 0    ? rgb(100, 0, 0)
              : ratio <= 0.2  ? rgb(220, 30, 0)
              : rgb(180, 90, 0);
  bar(leds, S.AMMO.start, S.AMMO.end, ratio, color, bg);
}

// Minuteur de bombe superposé au CENTRE du bas, sans masquer le reste des infos.
// Une barre rouge se vide symétriquement vers le centre (le temps qui file) ; le
// clignotement accélère et la couleur vire au blanc dans les 5 dernières secondes.
function renderBombTimer(leds, state, now) {
  const total  = S.HEALTH.end - S.HEALTH.start + 1;
  const width  = Math.min(BOMB_ZONE_WIDTH, total);
  const zStart = S.HEALTH.start + Math.floor((total - width) / 2);

  const cd     = state.bombCountdown;                 // 40 → 0
  const ratio  = Math.max(0, Math.min(1, cd / 40));   // 1 → 0
  const period = cd <= 5 ? 120 : cd <= 10 ? 220 : cd <= 20 ? 380 : 600;
  const isOn   = (now % period) < (period / 2);
  // Rouge en début de décompte, vire au blanc dans les 5 dernières secondes.
  const color  = cd <= 5 ? lerp(rgb(255, 0, 0), WHITE, 1 - cd / 5) : rgb(255, 30, 0);
  const idle   = scale(rgb(255, 0, 0), 0.10);         // fond discret de la zone bombe

  // Barre centrée qui rétrécit vers le centre quand le décompte avance.
  const lit = Math.round(ratio * width);
  const lo  = Math.floor((width - lit) / 2);
  const hi  = lo + lit - 1;
  for (let i = 0; i < width; i++) {
    const inBar = i >= lo && i <= hi;
    leds[zStart + i] = inBar ? (isOn ? { ...color } : scale(color, 0.2)) : { ...idle };
  }
}

// --- Événements ---
// force=true → ignore les priorités (utilisé en prévisualisation : on veut toujours
// voir l'animation qu'on vient de cliquer, même si une autre joue).
function ao(key, force = false) {
  const s = animSettings[key];
  if (!s || s.enabled === false) return false;
  const priority = PRIORITY[key] ?? 0;
  if (!force && overlayBlocks(priority)) return false; // animation plus importante en cours → on ne coupe pas
  setOverlay({ ...s.color, w: 0 }, s.duration, s.type ?? 'flash', s.segStart ?? 0, s.segEnd ?? LED_COUNT - 1, s.speed ?? 1, s.loops ?? 1, priority);
  return true;
}

async function onEvent(event, state) {
  const team = state?.playerTeam;

  switch (event.type) {
    case 'BOMB_PLANTED':      ao('BOMB_PLANTED'); break;
    case 'BOMB_EXPLODED':     ao('BOMB_EXPLODED'); break;
    case 'BOMB_DEFUSED':      ao('BOMB_DEFUSED'); break;
    case 'PLAYER_DIED':       ao('PLAYER_DIED'); break;
    case 'ROUND_WIN':         allEnemiesDeadAt = null; ao('ROUND_WIN'); break;
    case 'ROUND_LOSE':        allEnemiesDeadAt = null; ao('ROUND_LOSE'); break;
    case 'MATCH_WON':         allEnemiesDeadAt = null; ao('MATCH_WON'); break;
    case 'MATCH_LOST':        allEnemiesDeadAt = null; ao('MATCH_LOST'); break;
    case 'TEAMMATE_DIED':     ao('TEAMMATE_DIED'); break;
    case 'ENEMY_DIED':        ao('ENEMY_DIED'); break;
    case 'LOW_AMMO':          ao('LOW_AMMO'); break;
    case 'EMPTY_AMMO':        ao('EMPTY_AMMO'); break;
    case 'PLAYER_KILL': {
      const key = team === 'T' ? 'PLAYER_KILL_T' : 'PLAYER_KILL_CT';
      ao(key);
      break;
    }
    case 'BOMB_COUNTDOWN': {
      const key = `BOMB_COUNTDOWN_${event.seconds}`;
      ao(key);
      break;
    }
    case 'ALL_ENEMIES_DEAD':
      allEnemiesDeadAt = Date.now();
      overlay = null;
      break;
    case 'OTHER_DIED':
      setOverlay(rgb(160, 60, 0), 120);
      break;
    default:
      break;
  }

  console.log('[EVENT]', event.type);
}

// Déclenche une animation par nom (pour la prévisualisation)
function triggerPreview(name, team = 'CT') {
  if (name === 'ALL_ENEMIES_DEAD') {
    allEnemiesDeadAt = Date.now();
    overlay = null;
    return;
  }
  if (animSettings[name]) { ao(name, true); return; } // preview : force, ignore les priorités
  const seconds = name.endsWith('_5') ? 5 : name.endsWith('_10') ? 10 : name.endsWith('_15') ? 15 : 20;
  onEvent({ type: name, seconds }, { playerTeam: team });
}

module.exports = { render, onEvent, getLastLeds, triggerPreview, getPipelineState };
