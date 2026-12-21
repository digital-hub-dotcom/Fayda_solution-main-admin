Fayda Customer & Admin Portals — GitHub Pages Deploy Bundle (v385)
==================================================================

This bundle is 100% static/client-side for GitHub Pages (no local server needed).
All PDF extraction, canvas rendering, portrait framing, and the v370/v369 fixes
run directly in the browser.

1. Customer Portal Repo (e.g. Fayda_solution-main):
   Upload every file inside customer-repo/ to the repository root.

2. Admin Portal Repo (e.g. Fayda_solution-main-admin):
   Upload every file inside admin-repo/ to the repository root.

3. After GitHub Pages deploys:
   Unregister any old Service Worker in DevTools (Application -> Service Workers
   -> Unregister) or press Ctrl+Shift+R to force a fresh reload.
