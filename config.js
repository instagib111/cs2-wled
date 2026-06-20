module.exports = {
  PORT: 3000,

  WLED_IP: '192.168.1.200',
  LED_COUNT: 67,

  // Port du protocole realtime UDP de WLED (par défaut 21324).
  WLED_UDP_PORT: 21324,
  // Luminosité forcée une fois au démarrage (le flux UDP ne transporte pas la luminosité).
  WLED_BRIGHTNESS: 200,

  // Le ruban physique est câblé dans le sens inverse de l'ordre logique.
  // true → on inverse l'ordre des pixels juste avant l'envoi à WLED,
  // pour que le ruban corresponde à la visualisation en U à l'écran.
  REVERSE: true,

  // Segments du ruban, alignés sur la géométrie physique en U (cf. public/ledview.js) :
  //   gauche 0-12 (haut→bas), bas 13-54 (gauche→droite), droite 55-66 (bas→haut).
  // Disposition "cadre symétrique" : un rôle par bord, événements/round en overlay plein-U.
  SEGMENTS: {
    ARMOR:  { start: 0,  end: 12 }, // colonne GAUCHE (13 LEDs) — armure,    remplissage bas→haut
    HEALTH: { start: 13, end: 54 }, // BAS          (42 LEDs) — vie,       remplissage gauche→droite
    AMMO:   { start: 55, end: 66 }, // colonne DROITE (12 LEDs) — munitions, remplissage bas→haut
  },
};
