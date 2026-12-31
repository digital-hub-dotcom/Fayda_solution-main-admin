/*!
 * FaydaPass Admin Console v522 Upgrade Module
 */
(function () {
  "use strict";
  if (window.__FAYDA_ADMIN_V522__) return;
  window.__FAYDA_ADMIN_V522__ = true;

  const DEFAULT_RENDER_URL = "https://fayda-render-api.onrender.com";
  window.DEFAULT_CARD_RENDER_API_URL = DEFAULT_RENDER_URL;
  window.FAYDA_V522_TEMPLATE2 = {
    id: 2,
    name: "Cool Mint Clean (Template #2)",
    labels: "#8E9F6E",
    wordmark: "#8A8649",
    nationalId: "#0F5F6B",
    starVisible: true,
    cleanCutout: true,
    backAddressFontSize: 27.5
  };

  function applyAdminPatch() {
    const inp = document.getElementById("v516-render-api");
    if (inp) {
      inp.placeholder = DEFAULT_RENDER_URL;
      if (!inp.value.trim()) inp.value = DEFAULT_RENDER_URL;
      if (!inp.dataset.v522Hint) {
        inp.dataset.v522Hint = "1";
        const note = document.createElement("small");
        note.style.cssText = "display:block;margin-top:4px;color:#0f766e;font-weight:600";
        note.textContent = "v522 default wired: " + DEFAULT_RENDER_URL + " (u2netp, 4 MB PNG per ID)";
        inp.parentNode.appendChild(note);
      }
    }
  }

  function boot() {
    applyAdminPatch();
    const obs = new MutationObserver(() => requestAnimationFrame(applyAdminPatch));
    obs.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
