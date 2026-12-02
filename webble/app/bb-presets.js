// Preset browsing + duplicate/save/rename. The grid is rendered from the
// device's own inventory (feature 0x3440), not a hardcoded range -- the 27
// factory presets are fixed, but user presets (ID 51+) only exist once
// created, so a fixed loop would never show them.
class BBPresets extends HTMLElement {
  connectedCallback() {
    this.innerHTML = `
      <div class="card">
        <h2>${t("presets.heading")}</h2>
        <div class="row">
          <button id="refreshPresetsBtn">${t("presets.refresh")}</button>
          <span class="status-text" id="presetListStatus"></span>
        </div>
        <div class="preset-grid" id="presetGrid"></div>
      </div>
      <div class="card">
        <h3>${t("presets.opsHeading")}</h3>
        <p class="hint">${t("presets.opsHint")}</p>
        <div class="row">
          <input id="opName" type="text" placeholder="${t("presets.namePlaceholder")}" style="flex:1">
          <input id="opGenre" type="number" min="0" max="7" value="0" style="width:70px" title="${t("presets.genreTitle")}">
        </div>
        <div class="row">
          <button id="duplicateBtn">${t("presets.duplicate")}</button>
          <button id="saveAsBtn">${t("presets.saveAs")}</button>
          <button id="saveUserBtn">${t("presets.saveUser")}</button>
          <button id="renameBtn">${t("presets.rename")}</button>
        </div>
        <p class="status-text" id="opStatus"></p>
      </div>
    `;

    gateControls(this, store.connected);
    this.grid = this.querySelector("#presetGrid");
    this.listStatus = this.querySelector("#presetListStatus");
    this.querySelector("#refreshPresetsBtn").addEventListener("click", () => this.refresh());

    store.addEventListener("bb:connected", (e) => {
      gateControls(this, e.detail);
      if (e.detail) this.refresh(); else { this.grid.innerHTML = ""; this.listStatus.textContent = ""; }
    });

    // Reflects the active preset however it became active: a click in this
    // grid, the connect-time sync in store.js, or a destructive op clearing
    // it. Keeps the highlight correct even if a refresh() rendered before
    // that sync resolved.
    store.addEventListener("bb:preset", (e) => {
      this.grid.querySelectorAll("button").forEach(b => b.classList.toggle("selected", Number(b.dataset.presetId) === e.detail));
    });

    this.wireOps();
  }

  renderGrid(records) {
    this.grid.innerHTML = "";
    for (const r of records) {
      const b = document.createElement("button");
      b.textContent = r.presetId >= 51 ? `${r.presetId}: ${r.name}` : String(r.presetId);
      b.title = r.name;
      b.dataset.presetId = r.presetId;
      if (r.presetId >= 51) b.classList.add("user-preset");
      if (r.presetId === store.currentPresetId) b.classList.add("selected");
      b.addEventListener("click", () => {
        store.setPreset(r.presetId);
        store.amp.selectPreset(store.channel(), r.presetId).catch(e => store.log(t("presets.selectFailed", { err: e.message || e })));
      });
      this.grid.appendChild(b);
    }
  }

  async refresh() {
    try {
      const records = await store.amp.getInventory();
      this.renderGrid(records);
      this.listStatus.textContent = t("presets.count", { n: records.length });
    } catch (e) {
      this.listStatus.textContent = t("presets.readFailed", { err: e.message || e });
    }
  }

  wireOps() {
    const opStatus = this.querySelector("#opStatus");
    const name = () => this.querySelector("#opName").value;
    const genre = () => Number(this.querySelector("#opGenre").value);
    const requirePreset = () => { if (!store.currentPresetId) throw new Error(t("presets.selectFirst")); };

    this.querySelector("#duplicateBtn").addEventListener("click", async () => {
      try {
        requirePreset();
        const result = await store.amp.duplicatePreset(store.channel(), store.currentPresetId, name(), genre());
        opStatus.textContent = t("presets.duplicated", { id: result.newPresetId, name: result.name });
        this.refresh();
      } catch (e) { opStatus.textContent = t("presets.duplicateFailed", { err: e.message || e }); }
    });

    this.querySelector("#saveAsBtn").addEventListener("click", async () => {
      try {
        requirePreset();
        const result = await store.amp.saveAsPreset(store.channel(), store.currentPresetId, name(), genre());
        opStatus.textContent = t("presets.savedAs", { id: result.newPresetId, name: result.name });
        this.refresh();
      } catch (e) { opStatus.textContent = t("presets.saveAsFailed", { err: e.message || e }); }
    });

    this.querySelector("#saveUserBtn").addEventListener("click", async () => {
      try {
        requirePreset();
        const result = await store.amp.saveUserPreset(store.channel(), store.currentPresetId);
        opStatus.textContent = t("presets.saved", { id: result.sourceId ?? store.currentPresetId });
      } catch (e) { opStatus.textContent = t("presets.saveFailed", { err: e.message || e }); }
    });

    this.querySelector("#renameBtn").addEventListener("click", async () => {
      try {
        requirePreset();
        const result = await store.amp.renamePreset(store.channel(), store.currentPresetId, name());
        opStatus.textContent = t("presets.renamed", { id: result.sourceId ?? store.currentPresetId, name: result.name });
        this.refresh();
      } catch (e) { opStatus.textContent = t("presets.renameFailed", { err: e.message || e }); }
    });
  }
}
customElements.define("bb-presets", BBPresets);
