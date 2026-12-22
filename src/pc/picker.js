// Системный диалог выбора: открывает только main и только в обычном режиме, путь из renderer не принимается (ADR 0004, раздел 11).
'use strict';
const no = (code, message) => ({ ok: false, code, message });

// deps: dialog, getWindow, beforeDialog, isBigPicture. -> pick(options) -> { path } | { error }
function createPicker({ dialog, getWindow, beforeDialog, isBigPicture }) {
  let open = false;
  return async function pick(options) {
    if (isBigPicture()) return { error: no('BIG_PICTURE', 'Выйдите из Big Picture: для выбора нужна мышь.') };
    const canceled = { error: no('CANCELED', '') };
    if (open) return canceled;
    open = true;
    try {
      beforeDialog();
      const r = await dialog.showOpenDialog(getWindow(), options);
      return r.canceled || !r.filePaths || !r.filePaths[0] ? canceled : { path: r.filePaths[0] };
    } finally { open = false; }
  };
}

module.exports = { createPicker, no };
