(function () {
  const recordsBody = document.getElementById("recordsBody");
  const wordRightPx = document.getElementById("wordRightPx");
  const starRightPx = document.getElementById("starRightPx");
  const addressGapPx = document.getElementById("addressGapPx");
  const addressPaddingBottomPx = document.getElementById("addressPaddingBottomPx");
  const defaultBgThreshold = document.getElementById("defaultBgThreshold");
  const logoUpload = document.getElementById("logoUpload");
  const tplSavedMsg = document.getElementById("tplSavedMsg");

  const cfg = FaydaStore.getTemplateConfig();
  wordRightPx.value = cfg.wordRightPx;
  starRightPx.value = cfg.starRightPx;
  addressGapPx.value = cfg.addressGapPx;
  addressPaddingBottomPx.value = cfg.addressPaddingBottomPx;
  defaultBgThreshold.value = cfg.bgThreshold;
  FaydaStore.applyTemplateStyles(cfg);

  let pendingLogoDataUrl = cfg.logoDataUrl || "";

  logoUpload.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      pendingLogoDataUrl = reader.result;
      document.getElementById("nidLogoImg").src = pendingLogoDataUrl;
    };
    reader.readAsDataURL(file);
  });

  document.getElementById("saveTplBtn").addEventListener("click", () => {
    const nextCfg = {
      wordRightPx: parseInt(wordRightPx.value, 10) || 16,
      starRightPx: parseInt(starRightPx.value, 10) || 16,
      addressGapPx: parseInt(addressGapPx.value, 10) || 10,
      addressPaddingBottomPx: parseInt(addressPaddingBottomPx.value, 10) || 6,
      bgThreshold: parseInt(defaultBgThreshold.value, 10) || 215,
      logoDataUrl: pendingLogoDataUrl
    };
    FaydaStore.saveTemplateConfig(nextCfg);
    FaydaStore.applyTemplateStyles(nextCfg);
    tplSavedMsg.textContent = "Saved!";
    setTimeout(() => (tplSavedMsg.textContent = ""), 2500);
  });

  function loadRecordIntoPreview(rec) {
    document.getElementById("aNameAm").textContent = rec.nameAm || "";
    document.getElementById("aNameEn").textContent = rec.nameEn || "";
    document.getElementById("aDob").textContent = rec.dob || "";
    document.getElementById("aSex").textContent = rec.sex || "";
    document.getElementById("aExpiry").textContent = rec.expiry || "";
    document.getElementById("aPhone").textContent = rec.phone || "";
    document.getElementById("aFan").textContent = rec.fan || "";
    document.getElementById("aFin").textContent = `FIN ${rec.fin || ""}`;
    document.getElementById("aSn").textContent = rec.sn || "";
    document.getElementById("aRegionAm").textContent = rec.regionAm || "";
    document.getElementById("aRegionEn").textContent = rec.regionEn || "";
    document.getElementById("aZoneAm").textContent = rec.zoneAm || "";
    document.getElementById("aZoneEn").textContent = rec.zoneEn || "";
    document.getElementById("aWoredaAm").textContent = rec.woredaAm || "";
    document.getElementById("aWoredaEn").textContent = rec.woredaEn || "";

    const qrBox = document.getElementById("aQrBox");
    qrBox.innerHTML = rec.qrDataUrl ? `<img src="${rec.qrDataUrl}" alt="QR Code" />` : "QR Code";

    if (rec.photoDataUrl) {
      const img = new Image();
      img.onload = () => {
        const thr = FaydaStore.getTemplateConfig().bgThreshold || 215;
        FaydaStore.removeBackgroundFromPortrait(img, document.getElementById("portraitCanvas"), thr);
        FaydaStore.removeBackgroundFromPortrait(img, document.getElementById("miniPortraitCanvas"), thr);
      };
      img.src = rec.photoDataUrl;
    }
  }

  function renderTable() {
    const records = FaydaStore.getRecords();
    if (!records.length) {
      recordsBody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#64748b;">No submissions yet.</td></tr>`;
      return;
    }
    recordsBody.innerHTML = records
      .map(
        (rec, idx) => `
        <tr>
          <td><code>${rec.id}</code></td>
          <td><strong>${rec.nameEn}</strong><br/><small>${rec.nameAm}</small></td>
          <td>${rec.fan}<br/><small>FIN ${rec.fin}</small></td>
          <td><span class="status-pill status-${rec.status}">${rec.status.toUpperCase()}</span></td>
          <td>
            <div class="btn-row" style="margin-top:0;">
              <button class="btn btn-outline" data-action="view" data-idx="${idx}" type="button">Preview</button>
              <button class="btn btn-teal" data-action="approve" data-idx="${idx}" type="button">Approve</button>
              <button class="btn btn-danger" data-action="delete" data-idx="${idx}" type="button">Delete</button>
            </div>
          </td>
        </tr>`
      )
      .join("");
  }

  recordsBody.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const action = btn.dataset.action;
    const idx = parseInt(btn.dataset.idx, 10);
    const records = FaydaStore.getRecords();
    if (!records[idx]) return;

    if (action === "view") {
      loadRecordIntoPreview(records[idx]);
    } else if (action === "approve") {
      records[idx].status = "approved";
      FaydaStore.saveRecords(records);
      renderTable();
    } else if (action === "delete") {
      records.splice(idx, 1);
      FaydaStore.saveRecords(records);
      renderTable();
    }
  });

  document.getElementById("clearAllBtn").addEventListener("click", () => {
    FaydaStore.saveRecords([]);
    renderTable();
  });

  document.getElementById("adminPrintBtn").addEventListener("click", () => {
    window.print();
  });

  renderTable();
})();
