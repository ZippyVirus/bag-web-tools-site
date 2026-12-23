/* New CE web tooling: connects the generated Lettering Studio page to the BUST2.BIN builder without editing its
   generated code. Uses the page's own export, window.BAG2Studio. Needs build-queue.js. The Move Studio's command
   edits are sent by assets/move-studio.js (the Commands tab of the Moves workbench). */
(function () {
  'use strict';
  const Q = window.BuildQueue;
  if (!Q) return;
  function note(afterEl) {
    const s = document.createElement('span');
    s.className = 'send-note'; s.setAttribute('role', 'status');
    afterEl.insertAdjacentElement('afterend', s);
    return (msg, err) => { s.textContent = msg; s.dataset.kind = err ? 'error' : 'ok'; };
  }

  /* Lettering Studio: the game texture (TIM) and its settings. The builder finds the archive textures with
     the same video-memory position and size, so a label lands in the slot it was made for. */
  if (window.BAG2Studio && document.getElementById('tim')) {
    Q.banner('This tool makes lettering textures for the game. Send a texture to the BUST2.BIN builder, which puts it in the matching texture slot and combines it with the other tools\' changes into one BUST2.BIN.');
    const timBtn = document.getElementById('tim');
    let say;
    const b = Q.button(timBtn, 'Send to the BUST2.BIN builder', () => {
      const S = window.BAG2Studio, tim = S.encodeTim(), meta = S.metadata();
      const words = String(meta.text || meta.words || '').replace(/\s+/g, ' ').trim();
      return { tool: 'Lettering Studio', kind: 'texture', label: `Lettering: "${words || 'texture'}"${meta.preset ? ' (' + meta.preset + ')' : ''}`,
        bytes: new Uint8Array(tim instanceof ArrayBuffer ? tim : tim.buffer ? tim : new Uint8Array(tim)), data: { settings: meta } };
    }, (m, e) => say(m, e));
    say = note(b);
  }
})();
