// THE MENU'S ENTER KEY (docs/claude/trainer.md, "The page: a rail and a
// stage"). Enter is the menu's Play key wherever focus sits: app.js's keydown
// cancels the key's own press, so no control takes it, and plays the
// scenario chosen. A row is chosen by its click, so a row reached with Tab was
// focused and never chosen, and Enter played the scenario chosen before it,
// under the focus ring of another. This names the row to choose first: the
// row the key's target sits in, when it is not the chosen one. Every other
// control is null, and so is a row already chosen, which every row a mouse
// clicked is (that click chose it), so Enter stays the Play key everywhere
// else. Pure, it imports nothing (test:trainerphysics imports it in Node).

/** The `.tr-item` row the key's target sits in, when it is not the chosen one; otherwise null. */
export function rowToChoose(target) {
  const row = target && typeof target.closest === 'function' ? target.closest('.tr-item') : null;
  return row && row.getAttribute('aria-current') !== 'true' ? row : null;
}
