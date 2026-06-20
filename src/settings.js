// Paramètres runtime — modifiables depuis l'interface web, persistés sur disque.
const { loadAll } = require('./persist');
const saved = loadAll().settings || {};

module.exports = {
  powered: saved.powered ?? true,
  bgColor: { r: 0, g: 180, b: 180, w: 0, ...(saved.bgColor || {}) }, // cyan par défaut
};
