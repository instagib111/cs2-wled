// color:{r,g,b}  duration:ms  type:flash|pulse|sweep|explosion|strobe
// segStart/segEnd:0-66  speed:×  loops:0=∞  enabled:bool
const { loadAll } = require('./persist');

const defaults = {
  PLAYER_KILL_CT:    { label: 'Kill (CT)',           color: { r: 0,   g: 100, b: 255 }, duration: 280,  type: 'flash',     segStart: 0, segEnd: 66, enabled: true, speed: 1, loops: 1 },
  PLAYER_KILL_T:     { label: 'Kill (T)',            color: { r: 255, g: 100, b: 0   }, duration: 280,  type: 'flash',     segStart: 0, segEnd: 66, enabled: true, speed: 1, loops: 1 },
  PLAYER_DIED:       { label: 'Mort joueur',         color: { r: 180, g: 0,   b: 0   }, duration: 1200, type: 'flash',     segStart: 0, segEnd: 66, enabled: true, speed: 1, loops: 1 },
  ROUND_WIN:         { label: 'Round gagné',         color: { r: 0,   g: 200, b: 50  }, duration: 2500, type: 'pulse',     segStart: 0, segEnd: 66, enabled: true, speed: 1, loops: 0 },
  ROUND_LOSE:        { label: 'Round perdu',         color: { r: 200, g: 0,   b: 0   }, duration: 2500, type: 'pulse',     segStart: 0, segEnd: 66, enabled: true, speed: 1, loops: 0 },
  MATCH_WON:         { label: 'Partie gagnée',       color: { r: 0,   g: 220, b: 60  }, duration: 6000, type: 'sweep',     segStart: 0, segEnd: 66, enabled: true, speed: 2, loops: 6 },
  MATCH_LOST:        { label: 'Partie perdue',       color: { r: 200, g: 0,   b: 0   }, duration: 6000, type: 'pulse',     segStart: 0, segEnd: 66, enabled: true, speed: 1, loops: 4 },
  TEAMMATE_DIED:     { label: 'Coéquipier mort',     color: { r: 220, g: 180, b: 0   }, duration: 700,  type: 'pulse',     segStart: 0, segEnd: 66, enabled: true, speed: 1, loops: 2 },
  ENEMY_DIED:        { label: 'Ennemi éliminé',      color: { r: 0,   g: 180, b: 0   }, duration: 300,  type: 'flash',     segStart: 0, segEnd: 66, enabled: true, speed: 1, loops: 1 },
  ALL_ENEMIES_DEAD:  { label: 'Tous ennemis morts',  color: { r: 0,   g: 230, b: 0   }, duration: 1800, type: 'explosion', segStart: 0, segEnd: 66, enabled: true, speed: 1, loops: 1 },
  BOMB_PLANTED:      { label: 'Flash pose bombe',    color: { r: 255, g: 50,  b: 0   }, duration: 400,  type: 'flash',     segStart: 0, segEnd: 66, enabled: true, speed: 1, loops: 1 },
  BOMB_EXPLODED:     { label: 'Bombe explosée',      color: { r: 255, g: 60,  b: 0   }, duration: 1500, type: 'explosion', segStart: 0, segEnd: 66, enabled: true, speed: 1, loops: 1 },
  BOMB_DEFUSED:      { label: 'Bombe désamorcée',    color: { r: 0,   g: 220, b: 80  }, duration: 1500, type: 'pulse',     segStart: 0, segEnd: 66, enabled: true, speed: 1, loops: 3 },
  LOW_AMMO:          { label: 'Munitions basses',    color: { r: 220, g: 40,  b: 0   }, duration: 350,  type: 'flash',     segStart: 0, segEnd: 66, enabled: true, speed: 1, loops: 1 },
  EMPTY_AMMO:        { label: 'Plus de munitions',   color: { r: 180, g: 0,   b: 0   }, duration: 600,  type: 'strobe',    segStart: 0, segEnd: 66, enabled: true, speed: 1, loops: 0 },
  BOMB_COUNTDOWN_20: { label: 'Countdown bombe 20s', color: { r: 255, g: 140, b: 0   }, duration: 400,  type: 'flash',     segStart: 0, segEnd: 66, enabled: true, speed: 1, loops: 1 },
  BOMB_COUNTDOWN_15: { label: 'Countdown bombe 15s', color: { r: 255, g: 80,  b: 0   }, duration: 450,  type: 'sweep',     segStart: 0, segEnd: 66, enabled: true, speed: 1, loops: 1 },
  BOMB_COUNTDOWN_10: { label: 'Countdown bombe 10s', color: { r: 255, g: 0,   b: 0   }, duration: 500,  type: 'pulse',     segStart: 0, segEnd: 66, enabled: true, speed: 2, loops: 2 },
  BOMB_COUNTDOWN_5:  { label: 'Countdown bombe 5s',  color: { r: 255, g: 255, b: 255 }, duration: 500,  type: 'strobe',    segStart: 0, segEnd: 66, enabled: true, speed: 3, loops: 0 },
};

// Fusionne les réglages sauvegardés par-dessus les défauts.
// On ne garde que les clés connues (les animations supprimées du code sont ignorées,
// les nouvelles animations apparaissent avec leurs valeurs par défaut).
const saved = loadAll().animations || {};
for (const key of Object.keys(defaults)) {
  if (saved[key]) Object.assign(defaults[key], saved[key]);
}

module.exports = defaults;
