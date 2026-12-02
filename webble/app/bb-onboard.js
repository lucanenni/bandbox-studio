// Controls ported from examining the independent, MIT-licensed
// bandbox-stagehand project's hardware captures of a Trio, then exercised
// against a real Trio over this project's own native Swift client in Dec
// 2026 (see docs/protocol.md) -- not yet exercised through webble itself.
// Most round-tripped correctly. Five reads are expected to time out on that
// same unit regardless of client (a capability gap, not a bug here): music
// source muted, pickup type, favorite presets, and the dedicated STEM
// channel type/volume reads. STEM channel type/volume still update live via
// an unsolicited push when toggling the STEM AI / Karaoke checkboxes below,
// just not via their own direct read.
class BBOnboard extends HTMLElement {
  connectedCallback() {
    this.innerHTML = `
      <div class="card">
        <h2>${t("onboard.heading")} <span class="hint">${t("onboard.unverified")}</span></h2>
        <p class="hint">${t("onboard.hint", { link: '<a href="https://github.com/glebb/bandbox-stagehand" target="_blank" rel="noopener">bandbox-stagehand</a>' })}</p>
      </div>

      <div class="card">
        <h3>${t("onboard.musicSourceHeading")}</h3>
        <div class="row">
          <button id="musicSourceReadBtn">${t("onboard.readVolMuted")}</button>
          <input id="musicSourceSlider" type="range" min="0" max="32" value="16" style="width:180px">
          <output id="musicSourceOut">16</output>
          <button id="musicSourceSetBtn">${t("onboard.setVolume")}</button>
          <span class="status-text" id="musicSourceStatus"></span>
        </div>
      </div>

      <div class="card">
        <h3>${t("onboard.pitchHeading")}</h3>
        <div class="row">
          <button id="pitchShiftReadBtn">${t("onboard.read")}</button>
          <input id="pitchShiftInput" type="number" min="-3" max="3" value="0" style="width:70px">
          <button id="pitchShiftSetBtn">${t("onboard.setPitch")}</button>
          <span class="status-text" id="pitchShiftStatus"></span>
        </div>
      </div>

      <div class="card">
        <h3>${t("onboard.diHeading")}</h3>
        <div class="row">
          <button id="diReadBtn">${t("onboard.readDi")}</button>
          <label>${t("onboard.output")}: <select id="diOutputLocation">
            <option value="phone">${t("onboard.phone")}</option><option value="flash_drive">${t("onboard.flashDrive")}</option><option value="computer">${t("onboard.computer")}</option>
          </select></label>
          <button id="diSetBtn">${t("onboard.setOutput")}</button>
        </div>
        <div class="row">
          <label><input type="checkbox" id="diDirectMonitor"> ${t("onboard.directMonitor")}</label>
          <button id="diMonitorSetBtn">${t("onboard.setMonitor")}</button>
          <span class="status-text" id="diStatus"></span>
        </div>
      </div>

      <div class="card">
        <h3>${t("onboard.usbHeading")}</h3>
        <div class="row">
          <button id="usbStatusBtn">${t("onboard.readUsb")}</button>
          <span class="status-text" id="usbStatusResult"></span>
        </div>
      </div>

      <div class="card">
        <h3>${t("onboard.micHeading")}</h3>
        <div class="row">
          <label>${t("onboard.mic")}: <select id="micNumber"><option value="1">1</option><option value="2">2</option></select></label>
          <button id="micReadBtn">${t("onboard.readMic")}</button>
          <span class="status-text" id="micStatus"></span>
        </div>
        <div class="row">
          <label>${t("onboard.delay")}</label>
          <input id="micDelaySlider" type="range" min="0" max="12" value="0" style="width:140px">
          <output id="micDelayOut">0</output>
          <button id="micDelaySetBtn">${t("onboard.setDelay")}</button>
        </div>
        <div class="row">
          <label>${t("onboard.reverb")}</label>
          <input id="micReverbSlider" type="range" min="0" max="12" value="0" style="width:140px">
          <output id="micReverbOut">0</output>
          <button id="micReverbSetBtn">${t("onboard.setReverb")}</button>
        </div>
      </div>

      <div class="card">
        <h3>${t("onboard.pickupHeading")}</h3>
        <div class="row">
          <label>${t("onboard.guitarChannel")}: <select id="pickupChannel"><option value="1">1</option><option value="3">3</option></select></label>
          <button id="pickupReadBtn">${t("onboard.readPickup")}</button>
          <select id="pickupType">
            <option value="single_coil">${t("onboard.singleCoil")}</option><option value="active">${t("onboard.activePickup")}</option><option value="passive_humbucker">${t("onboard.passiveHumbucker")}</option>
          </select>
          <button id="pickupSetBtn">${t("onboard.setPickup")}</button>
          <span class="status-text" id="pickupStatus"></span>
        </div>
      </div>

      <div class="card">
        <h3>${t("onboard.stemHeading")}</h3>
        <div class="row">
          <label>${t("onboard.stemChannel")}: <select id="stemChannel"><option value="1">1</option><option value="2">2</option><option value="3">${t("onboard.stemOthers")}</option></select></label>
          <button id="stemTypeReadBtn">${t("onboard.readType")}</button>
          <select id="stemType">
            <option value="off">${t("onboard.off")}</option><option value="guitar">${t("onboard.guitar")}</option><option value="vocals">${t("onboard.vocals")}</option><option value="drums">${t("onboard.drums")}</option>
          </select>
          <button id="stemTypeSetBtn">${t("onboard.setType")}</button>
        </div>
        <div class="row">
          <input id="stemVolumeSlider" type="range" min="0" max="32" value="16" style="width:180px">
          <output id="stemVolumeOut">16</output>
          <button id="stemVolumeSetBtn">${t("onboard.setStemVolume")}</button>
        </div>
        <div class="row">
          <label><input type="checkbox" id="stemAiEnabled"> ${t("onboard.stemAi")}</label>
          <label><input type="checkbox" id="stemKaraokeEnabled"> ${t("onboard.karaoke")}</label>
          <button id="stemFlagsSetBtn">${t("onboard.setFlags")}</button>
          <span class="status-text" id="stemStatus"></span>
        </div>
      </div>

      <div class="card">
        <h3>${t("onboard.favoritesHeading")}</h3>
        <div class="row">
          <button id="favoritePresetsBtn">${t("onboard.readFavorites")}</button>
          <span class="status-text" id="favoritePresetsResult"></span>
        </div>
      </div>
    `;

    gateControls(this, store.connected);
    store.addEventListener("bb:connected", (e) => gateControls(this, e.detail));
    this.wire();
  }

  wire() {
    const q = (id) => this.querySelector(`#${id}`);

    const musicSourceSlider = q("musicSourceSlider");
    const musicSourceOut = q("musicSourceOut");
    musicSourceSlider.addEventListener("input", () => { musicSourceOut.textContent = musicSourceSlider.value; });

    q("musicSourceReadBtn").addEventListener("click", async () => {
      const s = q("musicSourceStatus");
      try {
        const volume = await store.amp.getMusicSourceVolume();
        const muted = await store.amp.getMusicSourceMuted();
        musicSourceSlider.value = volume;
        musicSourceOut.textContent = volume;
        s.textContent = t("onboard.musicSourceOk", { v: volume, muted });
      } catch (e) { s.textContent = t("onboard.readFailed", { err: e.message || e }); }
    });

    q("musicSourceSetBtn").addEventListener("click", async () => {
      const s = q("musicSourceStatus");
      try {
        await store.amp.setMusicSourceVolume(Number(musicSourceSlider.value));
        s.textContent = t("onboard.volumeSetTo", { v: musicSourceSlider.value });
      } catch (e) { s.textContent = t("onboard.setFailed", { err: e.message || e }); }
    });

    q("pitchShiftReadBtn").addEventListener("click", async () => {
      const s = q("pitchShiftStatus");
      try {
        const value = await store.amp.getPitchShift();
        q("pitchShiftInput").value = value;
        s.textContent = t("onboard.pitchRead", { v: value });
      } catch (e) { s.textContent = t("onboard.readFailed", { err: e.message || e }); }
    });

    q("pitchShiftSetBtn").addEventListener("click", async () => {
      const s = q("pitchShiftStatus");
      try {
        const value = Number(q("pitchShiftInput").value);
        await store.amp.setPitchShift(value);
        s.textContent = t("onboard.pitchSet", { v: value });
      } catch (e) { s.textContent = t("onboard.setFailed", { err: e.message || e }); }
    });

    q("diReadBtn").addEventListener("click", async () => {
      const s = q("diStatus");
      try {
        const location = await store.amp.getDiOutputLocation();
        const monitor = await store.amp.getDiDirectMonitor();
        q("diOutputLocation").value = Object.keys(DI_OUTPUT_LOCATIONS).find(k => DI_OUTPUT_LOCATIONS[k] === location) ?? location;
        q("diDirectMonitor").checked = monitor;
        s.textContent = t("onboard.diOk", { loc: location, mon: monitor });
      } catch (e) { s.textContent = t("onboard.readFailed", { err: e.message || e }); }
    });

    q("diSetBtn").addEventListener("click", async () => {
      const s = q("diStatus");
      try {
        await store.amp.setDiOutputLocation(q("diOutputLocation").value);
        s.textContent = t("onboard.outputSetTo", { v: q("diOutputLocation").value });
      } catch (e) { s.textContent = t("onboard.setFailed", { err: e.message || e }); }
    });

    q("diMonitorSetBtn").addEventListener("click", async () => {
      const s = q("diStatus");
      try {
        const checked = q("diDirectMonitor").checked;
        await store.amp.setDiDirectMonitor(checked);
        s.textContent = t("onboard.monitorSetTo", { v: checked });
      } catch (e) { s.textContent = t("onboard.setFailed", { err: e.message || e }); }
    });

    q("usbStatusBtn").addEventListener("click", async () => {
      const s = q("usbStatusResult");
      try {
        const usb = await store.amp.getUsbStatus();
        const source = await store.amp.getActiveAudioSource();
        s.textContent = t("onboard.usbOk", { inserted: usb.inserted, raw: usb.sourceRaw, source: source.name ?? source.value });
      } catch (e) { s.textContent = t("onboard.readFailed", { err: e.message || e }); }
    });

    q("micReadBtn").addEventListener("click", async () => {
      const s = q("micStatus");
      try {
        const mic = q("micNumber").value;
        const delay = mic === "1" ? await store.amp.getMic1Delay() : await store.amp.getMic2Delay();
        const reverb = mic === "1" ? await store.amp.getMic1Reverb() : await store.amp.getMic2Reverb();
        const sensitivity = mic === "1" ? await store.amp.getMic1Sensitivity() : await store.amp.getMic2Sensitivity();
        q("micDelaySlider").value = delay;
        q("micDelayOut").textContent = delay;
        q("micReverbSlider").value = reverb;
        q("micReverbOut").textContent = reverb;
        s.textContent = t("onboard.micOk", { n: mic, delay, reverb, sens: sensitivity });
      } catch (e) { s.textContent = t("onboard.readFailed", { err: e.message || e }); }
    });

    q("micDelaySlider").addEventListener("input", (e) => { q("micDelayOut").textContent = e.target.value; });
    q("micReverbSlider").addEventListener("input", (e) => { q("micReverbOut").textContent = e.target.value; });

    q("micDelaySetBtn").addEventListener("click", async () => {
      const s = q("micStatus");
      try {
        const mic = q("micNumber").value;
        const value = Number(q("micDelaySlider").value);
        if (mic === "1") await store.amp.setMic1Delay(value); else await store.amp.setMic2Delay(value);
        s.textContent = t("onboard.delaySetTo", { n: mic, v: value });
      } catch (e) { s.textContent = t("onboard.setFailed", { err: e.message || e }); }
    });

    q("micReverbSetBtn").addEventListener("click", async () => {
      const s = q("micStatus");
      try {
        const mic = q("micNumber").value;
        const value = Number(q("micReverbSlider").value);
        if (mic === "1") await store.amp.setMic1Reverb(value); else await store.amp.setMic2Reverb(value);
        s.textContent = t("onboard.reverbSetTo", { n: mic, v: value });
      } catch (e) { s.textContent = t("onboard.setFailed", { err: e.message || e }); }
    });

    q("pickupReadBtn").addEventListener("click", async () => {
      const s = q("pickupStatus");
      try {
        const channel = Number(q("pickupChannel").value);
        const result = await store.amp.getPickupType(channel);
        if (result.name) q("pickupType").value = result.name;
        s.textContent = t("onboard.pickupOk", { ch: result.channel, v: result.name ?? result.value });
      } catch (e) { s.textContent = t("onboard.readFailed", { err: e.message || e }); }
    });

    q("pickupSetBtn").addEventListener("click", async () => {
      const s = q("pickupStatus");
      try {
        const channel = Number(q("pickupChannel").value);
        const pickupType = q("pickupType").value;
        await store.amp.setPickupType(channel, pickupType);
        s.textContent = t("onboard.pickupSetTo", { ch: channel, v: pickupType });
      } catch (e) { s.textContent = t("onboard.setFailed", { err: e.message || e }); }
    });

    q("stemTypeReadBtn").addEventListener("click", async () => {
      const s = q("stemStatus");
      try {
        const channel = Number(q("stemChannel").value);
        if (channel === 3) throw new Error(t("onboard.stemTypeNoChannel3"));
        const result = await store.amp.getStemChannelType(channel);
        s.textContent = t("onboard.stemTypeOk", { ch: result.channel, v: result.value });
      } catch (e) { s.textContent = t("onboard.readFailed", { err: e.message || e }); }
    });

    q("stemTypeSetBtn").addEventListener("click", async () => {
      const s = q("stemStatus");
      try {
        const channel = Number(q("stemChannel").value);
        const stemType = q("stemType").value;
        await store.amp.setStemChannelType(channel, stemType);
        s.textContent = t("onboard.stemTypeSetTo", { ch: channel, v: stemType });
      } catch (e) { s.textContent = t("onboard.setFailed", { err: e.message || e }); }
    });

    const stemVolumeSlider = q("stemVolumeSlider");
    const stemVolumeOut = q("stemVolumeOut");
    stemVolumeSlider.addEventListener("input", () => { stemVolumeOut.textContent = stemVolumeSlider.value; });

    q("stemVolumeSetBtn").addEventListener("click", async () => {
      const s = q("stemStatus");
      try {
        const channel = Number(q("stemChannel").value);
        await store.amp.setStemChannelVolume(channel, Number(stemVolumeSlider.value));
        s.textContent = t("onboard.stemVolumeSetTo", { ch: channel, v: stemVolumeSlider.value });
      } catch (e) { s.textContent = t("onboard.setFailed", { err: e.message || e }); }
    });

    q("stemFlagsSetBtn").addEventListener("click", async () => {
      const s = q("stemStatus");
      try {
        await store.amp.setStemAiEnabled(q("stemAiEnabled").checked);
        await store.amp.setStemKaraokeEnabled(q("stemKaraokeEnabled").checked);
        s.textContent = t("onboard.flagsSet");
      } catch (e) { s.textContent = t("onboard.setFailed", { err: e.message || e }); }
    });

    q("favoritePresetsBtn").addEventListener("click", async () => {
      const s = q("favoritePresetsResult");
      try {
        const ids = await store.amp.getFavoritePresets();
        s.textContent = t("onboard.favoritesOk", { ids: ids.join(", ") || t("onboard.none") });
      } catch (e) { s.textContent = t("onboard.readFailed", { err: e.message || e }); }
    });
  }
}
customElements.define("bb-onboard", BBOnboard);
