const MIXER_CHANNELS = [1, 2, 3, 4];

class BBMixer extends HTMLElement {
  connectedCallback() {
    this.innerHTML = `
      <div class="card">
        <h2>${t("mixer.heading")} <span class="hint">${t("mixer.unverified")}</span></h2>
        <div class="row">
          <button id="readMasterBtn">${t("mixer.readMaster")}</button>
          <input id="masterSlider" type="range" min="0" max="32" value="16" style="width:180px">
          <output id="masterOut">16</output>
          <button id="setMasterBtn">${t("mixer.set")}</button>
        </div>
      </div>
      <div class="card">
        <div class="row">
          <h3 style="margin:0">${t("mixer.channelsHeading")}</h3>
          <button id="readAllChannelsBtn">${t("mixer.readAll")}</button>
        </div>
        <div id="channelRows"></div>
      </div>
    `;
    gateControls(this, store.connected);
    store.addEventListener("bb:connected", (e) => gateControls(this, e.detail));

    const masterSlider = this.querySelector("#masterSlider");
    const masterOut = this.querySelector("#masterOut");
    masterSlider.addEventListener("input", () => { masterOut.textContent = masterSlider.value; });

    this.querySelector("#readMasterBtn").addEventListener("click", async () => {
      try {
        const v = await store.amp.getMasterVolume();
        masterSlider.value = v.volume;
        masterOut.textContent = v.volume;
        store.log(t("mixer.masterLog", { v: v.volume }));
      } catch (e) { store.log(t("mixer.masterReadFailed", { err: e.message || e })); }
    });

    this.querySelector("#setMasterBtn").addEventListener("click", async () => {
      try { await store.amp.setMasterVolume(Number(masterSlider.value)); }
      catch (e) { store.log(t("mixer.masterSetFailed", { err: e.message || e })); }
    });

    this.renderChannelRows();
    this.querySelector("#readAllChannelsBtn").addEventListener("click", () => this.readAllChannels());
  }

  renderChannelRows() {
    const container = this.querySelector("#channelRows");
    this.channelInputs = {}; // channel -> last getChannelInput() result, needed before a Set
    for (const channel of MIXER_CHANNELS) {
      const row = document.createElement("div");
      row.className = "row";
      row.innerHTML = `
        <strong style="width:5.5rem">${t("mixer.channel", { n: channel })}</strong>
        <button data-ch-read="${channel}">${t("mixer.read")}</button>
        <input data-ch-slider="${channel}" type="range" min="0" max="32" value="16" style="width:150px">
        <output data-ch-out="${channel}">16</output>
        <button data-ch-set="${channel}">${t("mixer.set")}</button>
        <span class="status-text" data-ch-status="${channel}"></span>
      `;
      container.appendChild(row);
    }

    container.querySelectorAll("[data-ch-slider]").forEach(slider => {
      slider.addEventListener("input", () => {
        container.querySelector(`[data-ch-out="${slider.dataset.chSlider}"]`).textContent = slider.value;
      });
    });
    container.querySelectorAll("[data-ch-read]").forEach(btn => {
      btn.addEventListener("click", () => this.readChannel(Number(btn.dataset.chRead)));
    });
    container.querySelectorAll("[data-ch-set]").forEach(btn => {
      btn.addEventListener("click", () => this.setChannel(Number(btn.dataset.chSet)));
    });
  }

  async readAllChannels() {
    for (const channel of MIXER_CHANNELS) await this.readChannel(channel);
  }

  async readChannel(channel) {
    const container = this.querySelector("#channelRows");
    const statusEl = container.querySelector(`[data-ch-status="${channel}"]`);
    const slider = container.querySelector(`[data-ch-slider="${channel}"]`);
    const out = container.querySelector(`[data-ch-out="${channel}"]`);
    try {
      const input = await store.amp.getChannelInput(channel);
      this.channelInputs[channel] = input;
      if (!input.plugged) { statusEl.textContent = t("mixer.notPlugged"); return; }
      const v = await store.amp.getVolume(channel, input.inputType);
      slider.value = v.volume;
      out.textContent = v.volume;
      statusEl.textContent = t("mixer.channelOk", { type: input.inputType, v: v.volume });
    } catch (e) { statusEl.textContent = t("mixer.readChannelFailed", { err: e.message || e }); }
  }

  async setChannel(channel) {
    const container = this.querySelector("#channelRows");
    const statusEl = container.querySelector(`[data-ch-status="${channel}"]`);
    const slider = container.querySelector(`[data-ch-slider="${channel}"]`);
    try {
      const input = this.channelInputs[channel];
      if (!input || !input.plugged) throw new Error(t("mixer.readChannelFirst"));
      await store.amp.setChannelVolume(channel, input.inputType, Number(slider.value));
    } catch (e) { statusEl.textContent = t("mixer.setChannelFailed", { err: e.message || e }); }
  }
}
customElements.define("bb-mixer", BBMixer);
