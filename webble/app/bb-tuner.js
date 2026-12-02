// The amp's deviation scale (0x3106's "result" field) is -150..150 with its
// unit not independently verified (see bandbox-ble.js's parseTunerMeasurement).
// The needle clamps display to +/-50 of that range so small, musically useful
// deviations are still visible as motion rather than pinned at the rail.
const TUNER_METER_RANGE = 50;
const TUNER_IN_TUNE_THRESHOLD = 3;

class BBTuner extends HTMLElement {
  connectedCallback() {
    this.innerHTML = `
      <div class="card">
        <h2>${t("tuner.heading")}</h2>
        <p class="hint">${t("tuner.hint")}</p>
        <div class="row">
          <label>${t("tuner.instrument")}: <select id="tunerInstrument">
            <option value="guitar_3_plus_3">${t("tuner.guitar3")}</option>
            <option value="guitar_6_in_line">${t("tuner.guitar6")}</option>
            <option value="bass_4_string">${t("tuner.bass")}</option>
            <option value="ukulele">${t("tuner.ukulele")}</option>
          </select></label>
          <label>${t("tuner.string")}: <select id="tunerMode">
            <option value="auto">${t("tuner.auto")}</option>
            <option value="string_1">${t("tuner.string1")}</option><option value="string_2">2</option>
            <option value="string_3">3</option><option value="string_4">4</option>
            <option value="string_5">5</option><option value="string_6">${t("tuner.string6")}</option>
          </select></label>
        </div>
        <div class="row">
          <label>${t("tuner.tuning")}: <select id="tunerTuning"></select></label>
          <label>${t("tuner.reference")}: <input id="tunerReference" type="number" min="420" max="460" step="0.1" value="440" style="width:80px"> Hz</label>
        </div>
        <div class="row">
          <button id="tunerReadBtn">${t("tuner.readSettings")}</button>
          <button id="tunerStartBtn">${t("tuner.start")}</button>
          <button id="tunerStopBtn" disabled>${t("tuner.stop")}</button>
        </div>
        <div class="tuner-gauge">
          <div class="tuner-note" id="tunerNote">—</div>
          <div class="tuner-freq" id="tunerFreq">&nbsp;</div>
          <div class="tuner-meter-track">
            <div class="tuner-meter-center-tick"></div>
            <div class="tuner-meter-needle" id="tunerNeedle" style="left:50%"></div>
          </div>
          <div class="tuner-meter-labels"><span>${t("tuner.flat")}</span><span>${t("tuner.inTune")}</span><span>${t("tuner.sharp")}</span></div>
        </div>
      </div>
    `;

    const tuningSelect = this.querySelector("#tunerTuning");
    for (const name of Object.keys(TUNER_TUNINGS)) {
      const opt = document.createElement("option");
      opt.value = name;
      opt.textContent = name.replace(/_/g, " ");
      tuningSelect.appendChild(opt);
    }

    this.tunerNote = this.querySelector("#tunerNote");
    this.tunerFreq = this.querySelector("#tunerFreq");
    this.tunerNeedle = this.querySelector("#tunerNeedle");
    this.startBtn = this.querySelector("#tunerStartBtn");
    this.stopBtn = this.querySelector("#tunerStopBtn");

    gateControls(this, store.connected);
    this.stopBtn.disabled = true; // always starts stopped, even once connected
    store.addEventListener("bb:connected", (e) => {
      gateControls(this, e.detail);
      this.resetDisplay();
      this.stopBtn.disabled = true; // gateControls enables it on connect; never running yet
    });

    this.querySelector("#tunerReadBtn").addEventListener("click", async () => {
      try {
        const settings = await store.amp.getTunerSettings();
        this.querySelector("#tunerInstrument").value =
          Object.keys(TUNER_INSTRUMENTS).find(k => TUNER_INSTRUMENTS[k] === settings.instrument) || "guitar_3_plus_3";
        this.querySelector("#tunerMode").value =
          Object.keys(TUNER_MODES).find(k => TUNER_MODES[k] === settings.mode) || "auto";
        tuningSelect.value = Object.keys(TUNER_TUNINGS).find(k => TUNER_TUNINGS[k] === settings.tuning) || "standard";
        this.querySelector("#tunerReference").value = settings.referenceHz;
        store.log(t("tuner.settingsRead", { json: JSON.stringify(settings) }));
      } catch (e) { store.log(t("tuner.settingsReadFailed", { err: e.message || e })); }
    });

    this.startBtn.addEventListener("click", async () => {
      try {
        store.amp.onTunerMeasurement = (m) => this.render(m);
        await store.amp.startTuner({
          instrument: this.querySelector("#tunerInstrument").value,
          mode: this.querySelector("#tunerMode").value,
          tuning: tuningSelect.value,
          referenceHz: Number(this.querySelector("#tunerReference").value),
        });
        this.setRunning(true);
        this.tunerNote.textContent = "…";
        this.tunerFreq.textContent = t("tuner.listening");
      } catch (e) {
        store.amp.onTunerMeasurement = null;
        store.log(t("tuner.startFailed", { err: e.message || e }));
      }
    });

    this.stopBtn.addEventListener("click", async () => {
      try { await store.amp.stopTuner(); } catch (e) { store.log(t("tuner.stopFailed", { err: e.message || e })); }
      this.setRunning(false);
      this.resetDisplay();
    });
  }

  setRunning(running) {
    this.startBtn.disabled = running;
    this.stopBtn.disabled = !running;
  }

  resetDisplay() {
    store.amp.onTunerMeasurement = null;
    this.tunerNote.textContent = "—";
    this.tunerNote.classList.remove("in-tune");
    this.tunerFreq.innerHTML = "&nbsp;";
    this.tunerNeedle.style.left = "50%";
    this.tunerNeedle.classList.remove("in-tune");
  }

  render(m) {
    const noteNames = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    if (!m.hasSignal || m.frequency <= 0) {
      this.tunerNote.textContent = "—";
      this.tunerNote.classList.remove("in-tune");
      this.tunerFreq.textContent = t("tuner.noSignal");
      this.tunerNeedle.style.left = "50%";
      this.tunerNeedle.classList.remove("in-tune");
      return;
    }
    const midi = Math.round(69 + 12 * Math.log2(m.frequency / 440));
    const noteLabel = `${noteNames[(midi % 12 + 12) % 12]}${Math.floor(midi / 12) - 1}`;
    const inTune = Math.abs(m.result) < TUNER_IN_TUNE_THRESHOLD;

    this.tunerNote.textContent = noteLabel;
    this.tunerNote.classList.toggle("in-tune", inTune);
    this.tunerFreq.textContent = `${m.frequency.toFixed(1)} Hz · ${m.result.toFixed(1)}`;

    const pct = 50 + 50 * Math.max(-1, Math.min(1, m.result / TUNER_METER_RANGE));
    this.tunerNeedle.style.left = `${pct}%`;
    this.tunerNeedle.classList.toggle("in-tune", inTune);
  }
}
customElements.define("bb-tuner", BBTuner);
