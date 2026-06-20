let prev = {};
let bombPlantedAt = null;
let firedThresholds = new Set();
let myTeam = null;            // équipe du joueur local, mémorisée (survit à la mort/spectate)

function update(payload) {
  const events = detect(payload, prev);
  prev = payload;
  return events;
}

// Le payload concerne-t-il le joueur LOCAL ? Une fois mort, CS2 place dans `player`
// le joueur observé (spectate) : son steamid diffère alors de provider.steamid.
// Sans steamid fourni, on suppose que c'est bien moi (compatibilité configs minimales).
function isLocalPlayer(p) {
  const me = p.provider?.steamid;
  return !me || p.player?.steamid === me;
}

function getWeaponNames(payload) {
  return Object.values(payload.player?.weapons ?? {}).map(w => w.name);
}

// Le C4 est-il porté par quelqu'un (moi ou un autre joueur visible) ?
// Sert à distinguer une vraie pose (plus personne ne le porte) d'un simple
// lâcher / passe à un coéquipier (quelqu'un d'autre le porte).
function anyoneHasC4(payload) {
  if (getWeaponNames(payload).includes('weapon_c4')) return true;
  for (const p of Object.values(payload.allplayers ?? {})) {
    if (Object.values(p.weapons ?? {}).some(w => w.name === 'weapon_c4')) return true;
  }
  return false;
}

function detect(curr, prev) {
  const events = [];
  const phase     = curr.round?.phase;
  const prevPhase = prev.round?.phase;

  // Les données me concernent-elles ? (sinon = je suis mort et j'observe un autre joueur)
  const meNow  = isLocalPlayer(curr);
  const mePrev = isLocalPlayer(prev);
  if (meNow && curr.player?.team) myTeam = curr.player.team;

  // Vie locale : 0 dès que j'observe (le HP affiché serait celui du joueur spectaté).
  const hp     = meNow  ? (curr.player?.state?.health ?? 100) : 0;
  const prevHp = mePrev ? (prev.player?.state?.health ?? 100) : 0;

  // --- Détection de la pose de bombe ---
  // Source fiable : l'état officiel `round.bomb` envoyé par CS2 ('planted'/'defused'/'exploded').
  // S'il est absent (selon la config GSI), on retombe sur une heuristique : le C4 a disparu de
  // MON inventaire ET plus personne ne le porte. La condition « personne » évite la fausse pose
  // quand je lâche le C4 ou le passe à un coéquipier (cas fréquent en début de round T).
  const officialBomb    = curr.round?.bomb;
  const hasOfficialBomb = officialBomb !== undefined;

  const hasC4          = meNow  && getWeaponNames(curr).includes('weapon_c4');
  const hadC4          = mePrev && getWeaponNames(prev).includes('weapon_c4');
  const alreadyPlanted = bombPlantedAt !== null;

  const plantedNow = hasOfficialBomb
    ? (officialBomb === 'planted' && prev.round?.bomb !== 'planted' && !alreadyPlanted)
    : (hadC4 && !hasC4 && phase === 'live' && hp > 0 && !alreadyPlanted && !anyoneHasC4(curr));

  if (plantedNow) {
    bombPlantedAt = Date.now();
    events.push({ type: 'BOMB_PLANTED' });
  }

  // Alertes countdown (20s, 15s, 10s, 5s restantes)
  if (bombPlantedAt) {
    const countdown = Math.max(0, 40 - (Date.now() - bombPlantedAt) / 1000);
    for (const threshold of [20, 15, 10, 5]) {
      if (countdown <= threshold && !firedThresholds.has(threshold)) {
        firedThresholds.add(threshold);
        events.push({ type: 'BOMB_COUNTDOWN', seconds: threshold });
      }
    }
  }

  // Fin de bombe — on libère bombPlantedAt dès qu'un de ces signaux arrive, sinon
  // l'animation de compte à rebours reste bloquée sur le round suivant :
  //   • état officiel 'defused' / 'exploded' ;
  //   • le round passe en 'over' (peu importe la phase précédente) → on déduit du temps ;
  //   • filet de sécurité : 41 s écoulées sans aucun signal de fin (le C4 a forcément sauté).
  if (bombPlantedAt) {
    const elapsed = (Date.now() - bombPlantedAt) / 1000;
    let ended = null; // 'BOMB_DEFUSED' | 'BOMB_EXPLODED'
    if (hasOfficialBomb && officialBomb === 'defused')  ended = 'BOMB_DEFUSED';
    else if (hasOfficialBomb && officialBomb === 'exploded') ended = 'BOMB_EXPLODED';
    else if (phase === 'over') ended = elapsed >= 35 ? 'BOMB_EXPLODED' : 'BOMB_DEFUSED';
    else if (elapsed >= 41)    ended = 'BOMB_EXPLODED';

    if (ended) {
      events.push({ type: ended });
      bombPlantedAt = null;
      firedThresholds.clear();
    }
  }

  // Reset bombe si round repart
  if (phase === 'freezetime' && bombPlantedAt) {
    bombPlantedAt = null;
    firedThresholds.clear();
  }

  // Mort du joueur local (hp/prevHp déjà gardés par isLocalPlayer plus haut)
  if (hp === 0 && prevHp > 0) events.push({ type: 'PLAYER_DIED' });

  // Kills du joueur local — ignorés quand j'observe (sinon les kills du spectaté comptent)
  const kills     = meNow  ? (curr.player?.state?.round_kills ?? 0) : 0;
  const prevKills = mePrev ? (prev.player?.state?.round_kills ?? 0) : 0;
  if (kills > prevKills) events.push({ type: 'PLAYER_KILL', count: kills - prevKills });

  // Morts des autres joueurs
  const allPlayers     = curr.allplayers ?? {};
  const prevAllPlayers = prev.allplayers ?? {};
  const playerTeam     = myTeam;
  let enemyDiedThisFrame = false;
  for (const [id, player] of Object.entries(allPlayers)) {
    const nowHp  = player.state?.health ?? 100;
    const wasHp  = prevAllPlayers[id]?.state?.health ?? 100;
    if (nowHp === 0 && wasHp > 0) {
      if (playerTeam && player.team) {
        const type = player.team === playerTeam ? 'TEAMMATE_DIED' : 'ENEMY_DIED';
        events.push({ type, steamid: id, name: player.name });
        if (type === 'ENEMY_DIED') enemyDiedThisFrame = true;
      } else {
        events.push({ type: 'OTHER_DIED', steamid: id, name: player.name });
      }
    }
  }

  // Tous les ennemis morts
  if (enemyDiedThisFrame && playerTeam) {
    const allEnemiesDead = Object.values(allPlayers)
      .filter(p => p.team && p.team !== playerTeam)
      .every(p => (p.state?.health ?? 0) === 0);
    if (allEnemiesDead) events.push({ type: 'ALL_ENEMIES_DEAD' });
  }

  // Résultat du round (victoire / défaite) — comparé à MON équipe mémorisée
  const winTeam     = curr.round?.win_team;
  const prevWinTeam = prev.round?.win_team;
  if (winTeam && winTeam !== prevWinTeam) {
    events.push({ type: winTeam === myTeam ? 'ROUND_WIN' : 'ROUND_LOSE' });
  }

  // Fin de partie (map.phase passe à 'gameover') — comparaison des scores finaux
  const mapPhase = curr.map?.phase;
  if (mapPhase === 'gameover' && prev.map?.phase !== 'gameover' && myTeam) {
    const ctScore = curr.map?.team_ct?.score ?? 0;
    const tScore  = curr.map?.team_t?.score  ?? 0;
    const myScore  = myTeam === 'CT' ? ctScore : tScore;
    const oppScore = myTeam === 'CT' ? tScore  : ctScore;
    events.push({ type: myScore >= oppScore ? 'MATCH_WON' : 'MATCH_LOST' });
  }

  // Munitions basses — ignorées quand j'observe (l'arme affichée n'est pas la mienne)
  const ammo     = meNow  ? getAmmo(curr) : null;
  const prevAmmo = mePrev ? getAmmo(prev) : null;
  if (ammo && ammo.clipMax > 0) {
    const ratio     = ammo.clip / ammo.clipMax;
    const prevRatio = prevAmmo ? (prevAmmo.clip / (prevAmmo.clipMax || 1)) : 1;
    if (ratio <= 0.2 && prevRatio > 0.2) events.push({ type: 'LOW_AMMO' });
    if (ammo.clip === 0 && prevAmmo?.clip > 0) events.push({ type: 'EMPTY_AMMO' });
  }

  // Changement de phase
  if (phase && phase !== prevPhase) events.push({ type: 'PHASE_CHANGE', phase });

  return events;
}

function getState(payload) {
  const bombCountdown = bombPlantedAt
    ? Math.max(0, 40 - (Date.now() - bombPlantedAt) / 1000)
    : 0;

  // Si les données concernent un joueur observé (je suis mort), j'affiche un état "mort"
  // au lieu de la vie/armure/munitions du spectaté — sinon la barre saute n'importe comment.
  const me = isLocalPlayer(payload);
  if (me && payload.player?.team) myTeam = payload.player.team;

  const activity = payload.player?.activity;
  return {
    health:        me ? (payload.player?.state?.health ?? 100) : 0,
    armor:         me ? (payload.player?.state?.armor  ?? 0) : 0,
    roundKills:    me ? (payload.player?.state?.round_kills ?? 0) : 0,
    ammo:          me ? getAmmo(payload) : null,
    bombState:     bombPlantedAt ? 'planted' : null,
    bombCountdown,
    roundPhase:    payload.round?.phase   ?? null,
    playerTeam:    myTeam ?? payload.player?.team ?? null,
    inMenu:        activity === 'menu' || (!payload.round && activity !== 'playing' && activity !== 'textinput'),
  };
}

function getAmmo(payload) {
  const weapons = payload.player?.weapons ?? {};
  for (const w of Object.values(weapons)) {
    if (w.state === 'active' && w.ammo_clip !== undefined) {
      return {
        clip:    w.ammo_clip,
        clipMax: w.ammo_clip_max ?? w.ammo_clip,
        reserve: w.ammo_reserve ?? 0,
      };
    }
  }
  return null;
}

module.exports = { update, getState };
