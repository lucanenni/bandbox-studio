// Irreversible preset operations -- see bandbox-ble.js's class comment.
// Each button asks window.confirm() for this exact preset before ever
// passing confirmDestructive: true; that gate must never be bypassed.
class BBDestructive extends HTMLElement {
  connectedCallback() {
    this.innerHTML = `
      <div class="card">
        <h2>${t("destructive.heading")}</h2>
        <p class="hint" style="color:var(--danger)">${t("destructive.hint")}</p>
        <div class="row">
          <button id="discardEditsBtn" class="danger">${t("destructive.discard")}</button>
          <button id="factoryResetBtn" class="danger">${t("destructive.factoryReset")}</button>
          <button id="deletePresetBtn" class="danger">${t("destructive.delete")}</button>
        </div>
        <p class="status-text" id="destructiveStatus"></p>
      </div>
    `;
    gateControls(this, store.connected);
    store.addEventListener("bb:connected", (e) => gateControls(this, e.detail));

    const s = this.querySelector("#destructiveStatus");
    const requirePreset = () => { if (!store.currentPresetId) throw new Error(t("destructive.selectFirst")); };

    this.querySelector("#discardEditsBtn").addEventListener("click", async () => {
      try {
        requirePreset();
        if (!window.confirm(t("destructive.confirmDiscard", { id: store.currentPresetId }))) return;
        await store.amp.discardEdits(store.channel(), store.currentPresetId, true);
        s.textContent = t("destructive.discarded", { id: store.currentPresetId });
      } catch (e) { s.textContent = t("destructive.discardFailed", { err: e.message || e }); }
    });

    this.querySelector("#factoryResetBtn").addEventListener("click", async () => {
      try {
        requirePreset();
        if (!window.confirm(t("destructive.confirmFactoryReset", { id: store.currentPresetId }))) return;
        await store.amp.factoryResetPreset(store.channel(), store.currentPresetId, true);
        s.textContent = t("destructive.factoryResetDone", { id: store.currentPresetId });
      } catch (e) { s.textContent = t("destructive.factoryResetFailed", { err: e.message || e }); }
    });

    this.querySelector("#deletePresetBtn").addEventListener("click", async () => {
      try {
        requirePreset();
        if (!window.confirm(t("destructive.confirmDelete", { id: store.currentPresetId }))) return;
        await store.amp.deletePreset(store.channel(), store.currentPresetId, true);
        s.textContent = t("destructive.deleted", { id: store.currentPresetId });
        store.setPreset(null);
        document.querySelector("bb-presets")?.refresh();
      } catch (e) { s.textContent = t("destructive.deleteFailed", { err: e.message || e }); }
    });
  }
}
customElements.define("bb-destructive", BBDestructive);
