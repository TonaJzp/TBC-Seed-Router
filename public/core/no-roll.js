// Why a cat never comes out of a capsule, in the same words wherever the app
// says it: the picker's greyed row and the explanation of the results.

const BY_RARITY = {
  normal: 'Los gatos Normales no salen en las cápsulas raras: se desbloquean avanzando en el juego.',
  special: 'Los gatos Especiales no salen en las cápsulas raras: se consiguen de otras formas, por ejemplo en la tienda, en niveles o en eventos.',
};
// Always true for a gacha-rarity cat the build found in no English gacha.
const NO_BANNER = 'No sale en ningún banner de la versión inglesa del juego.';

/** How the cat is obtained instead (`how` from the data, else what its rarity says). */
function noRollDetail({ rarity, how = null }) {
  return how || BY_RARITY[rarity] || NO_BANNER;
}

/** The whole reason, as the picker shows it under the name. */
function noRollReason(cat) {
  return `No sale en las tiradas. ${noRollDetail(cat)}`;
}

export { noRollDetail, noRollReason };
