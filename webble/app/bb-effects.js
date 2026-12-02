// Per-slot effect model/bypass/parameter editing for the currently selected
// preset. Reads are on-demand (no polling) since getPresetDetail() only
// ever serves the SAVED preset, never live/preview state.
class BBEffects extends HTMLElement {
  connectedCallback() {
    this.innerHTML = `
      <div class="card">
        <h2>${t("effects.heading")} <span class="hint">${t("effects.unverified")}</span></h2>
        <div class="row">
          <button id="readPresetBtn">${t("effects.readBtn")}</button>
          <span class="status-text" id="presetReadStatus"></span>
        </div>
        <div id="slots"></div>
      </div>
    `;
    gateControls(this, store.connected);
    store.addEventListener("bb:connected", (e) => { gateControls(this, e.detail); if (!e.detail) this.querySelector("#slots").innerHTML = ""; });

    // Whichever preset becomes active -- a grid click, the connect-time
    // sync in store.js, a destructive op -- shows its effect chain here
    // without a manual "Leggi effetti" click, same read this button does.
    store.addEventListener("bb:preset", (e) => { if (e.detail != null) this.loadPreset(e.detail); });

    this.querySelector("#readPresetBtn").addEventListener("click", async () => {
      try {
        const selection = await store.amp.getSelection(store.channel());
        store.setPreset(selection.presetId);
        await this.loadPreset(selection.presetId);
      } catch (e) { this.querySelector("#presetReadStatus").textContent = t("effects.readFailed", { err: e.message || e }); }
    });
  }

  async loadPreset(presetId) {
    const statusEl = this.querySelector("#presetReadStatus");
    try {
      store.currentDetail = await store.amp.getPresetDetail(presetId);
      statusEl.textContent = t("effects.readOk", { id: presetId, name: store.currentDetail.name });
      this.renderSlots(store.currentDetail);
    } catch (e) { statusEl.textContent = t("effects.readFailed", { err: e.message || e }); }
  }

  renderSlots(detail) {
    const container = this.querySelector("#slots");
    container.innerHTML = "";
    for (const slot of detail.slots) {
      const model = store.catalog ? store.catalog.findModel(slot.algorithmId, slot.configId) : null;
      const div = document.createElement("div");
      div.className = "slot";
      const header = document.createElement("div");
      header.className = "slot-header";
      const title = document.createElement("h3");
      title.textContent = `Slot ${slot.slotId}${model ? " — " + model.name : ""}`;
      header.appendChild(title);

      const bypassLabel = document.createElement("label");
      bypassLabel.className = "toggle-switch";
      bypassLabel.title = t("effects.bypass");
      const bypassInput = document.createElement("input");
      bypassInput.type = "checkbox";
      bypassInput.checked = slot.bypassRaw !== 1;
      bypassInput.addEventListener("change", async () => {
        const active = bypassInput.checked;
        bypassInput.disabled = true;
        try {
          await store.amp.setEffectBypass(store.channel(), store.currentPresetId, slot, active);
          slot.bypassRaw = active ? 0 : 1;
          store.log(t("effects.bypassToggled", { slot: slot.slotId }));
        } catch (e) {
          bypassInput.checked = !active;
          store.log(t("effects.bypassFailed", { err: e.message || e }));
        } finally { bypassInput.disabled = false; }
      });
      bypassLabel.appendChild(bypassInput);
      bypassLabel.appendChild(document.createElement("span"));
      header.appendChild(bypassLabel);
      div.appendChild(header);

      const row = document.createElement("div");
      row.className = "row";

      if (model && store.catalog) {
        const select = document.createElement("select");
        for (const alt of store.catalog.modelsForSlot(slot.slotId)) {
          const opt = document.createElement("option");
          opt.value = alt.model_id;
          opt.textContent = alt.name;
          if (alt.model_id === model.model_id) opt.selected = true;
          select.appendChild(opt);
        }
        select.addEventListener("change", async () => {
          const chosen = select.value;
          select.disabled = true;
          try {
            await store.amp.setEffectModel(store.catalog, store.channel(), store.currentPresetId, slot.slotId, model.model_id, chosen);
            store.log(t("effects.modelSent"));
          } catch (e) {
            store.log(t("effects.modelFailed", { err: e.message || e }));
            select.value = model.model_id;
          } finally { select.disabled = false; }
        });
        row.appendChild(select);
      }
      div.appendChild(row);

      if (model) {
        const byId = new Map(model.parameters.map(p => [p.parameter_id, p]));
        const list = document.createElement("div");
        list.className = "param-list";
        for (const param of slot.parameters) {
          const def = byId.get(param.parameterId);
          if (!def) continue;
          const uiValue = def.wire_multiplier ? param.value / def.wire_multiplier : param.value;
          const pr = document.createElement("div");
          pr.className = "param-row";
          const label = document.createElement("label");
          label.textContent = def.name || t("effects.paramFallback", { id: param.parameterId });
          label.title = label.textContent;
          const valueRow = document.createElement("div");
          valueRow.className = "param-value-row";
          const input = document.createElement("input");
          input.type = "range";
          input.min = def.ui_min; input.max = def.ui_max; input.step = def.ui_step || 1;
          input.value = uiValue;
          const out = document.createElement("output");
          out.textContent = uiValue;
          input.addEventListener("input", () => { out.textContent = input.value; });
          input.addEventListener("change", async () => {
            try {
              await store.amp.setEffectParameter(store.channel(), store.currentPresetId, slot, param.parameterId,
                                                  Number(input.value), def.wire_multiplier || 1.0);
            } catch (e) { store.log(t("effects.paramSetFailed", { err: e.message || e })); }
          });
          valueRow.appendChild(input); valueRow.appendChild(out);
          pr.appendChild(label); pr.appendChild(valueRow);
          list.appendChild(pr);
        }
        div.appendChild(list);
      }
      container.appendChild(div);
    }
  }
}
customElements.define("bb-effects", BBEffects);
