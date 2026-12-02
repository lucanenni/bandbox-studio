// Looper transport + live state-machine diagram. recordingState 1-3 means
// "recording" regardless of layer; playbackState 1 (play) and 3 (resume)
// both render as "playing" -- see ../../re/PROTOCOL.md's "Looper state
// machine (read side)". The raw rec=.../play=... readout uses the
// protocol's own short English labels, unchanged across languages -- they
// name wire states, not UI copy.
const LOOPER_RECORDING_LABELS = ["empty", "rec L1", "rec L2", "rec L3", "undo", "discard", "cancel"];
const LOOPER_PLAYBACK_LABELS = ["stop", "play", "pause", "resume"];

function currentLooperNode(state) {
  if (state.recordingState >= 1 && state.recordingState <= 3) return "recording";
  if (state.playbackState === 1 || state.playbackState === 3) return "playing";
  if (state.playbackState === 2) return "paused";
  return "empty";
}

class BBLooper extends HTMLElement {
  connectedCallback() {
    this.innerHTML = `
      <div class="card">
        <h2>${t("looper.heading")}</h2>
        <div class="row">
          <button data-looper="start">${t("looper.recStart")}</button>
          <button data-looper="stop">${t("looper.recStop")}</button>
          <button data-looper="undo">${t("looper.undo")}</button>
          <button data-looper="delete">${t("looper.delete")}</button>
          <button data-looper="play">${t("looper.play")}</button>
          <button data-looper="pause">${t("looper.pause")}</button>
        </div>
        <div class="looper-status">
          <svg viewBox="0 0 460 200" width="100%" style="max-width:460px">
            <defs>
              <marker id="looperArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0,0 L10,5 L0,10 z" fill="#555"></path>
              </marker>
            </defs>
            <path class="looper-edge" d="M115,100 L160,100"></path>
            <text class="looper-edge-label" x="137" y="90">start</text>
            <path class="looper-edge" d="M265,90 L325,45"></path>
            <text class="looper-edge-label" x="300" y="60">stop</text>
            <path class="looper-edge" d="M365,65 L365,135"></path>
            <text class="looper-edge-label" x="345" y="100">pause</text>
            <path class="looper-edge" d="M395,135 L395,65"></path>
            <text class="looper-edge-label" x="420" y="100">play</text>
            <path class="looper-edge undo" d="M215,125 C215,180 65,180 65,125"></path>
            <text class="looper-edge-label" x="140" y="196">undo / delete</text>
            <g class="looper-node" id="looperNode_empty"><rect x="15" y="75" width="100" height="50" rx="6"></rect><text x="65" y="100">${t("looper.nodeEmpty")}</text></g>
            <g class="looper-node" id="looperNode_recording"><rect x="165" y="75" width="100" height="50" rx="6"></rect><text x="215" y="100">${t("looper.nodeRecording")}</text></g>
            <g class="looper-node" id="looperNode_playing"><rect x="330" y="15" width="110" height="50" rx="6"></rect><text x="385" y="40">${t("looper.nodePlaying")}</text></g>
            <g class="looper-node" id="looperNode_paused"><rect x="330" y="135" width="110" height="50" rx="6"></rect><text x="385" y="160">${t("looper.nodePaused")}</text></g>
          </svg>
          <div class="looper-meta">
            <span id="looperLayers">&nbsp;</span>
            <span id="looperRaw">&nbsp;</span>
          </div>
          <div class="looper-progress-track"><div class="looper-progress-fill" id="looperProgressFill"></div></div>
        </div>
      </div>
    `;
    gateControls(this, store.connected);
    this.state = {};
    this.render(this.state);

    this.querySelectorAll("[data-looper]").forEach(b => {
      b.addEventListener("click", () => store.amp.looper(b.dataset.looper).catch(e => store.log(t("looper.failed", { err: e.message || e }))));
    });

    store.addEventListener("bb:connected", (e) => {
      gateControls(this, e.detail);
      this.state = {};
      this.render(this.state);
      if (e.detail) {
        store.amp.startLooperMonitor((partial) => {
          Object.assign(this.state, partial);
          this.render(this.state);
        });
      } else {
        store.amp.stopLooperMonitor();
      }
    });
  }

  render(state) {
    const node = currentLooperNode(state);
    for (const id of ["empty", "recording", "playing", "paused"]) {
      this.querySelector(`#looperNode_${id}`).classList.toggle("active", id === node);
    }
    this.querySelector("#looperLayers").textContent =
      state.layers != null ? t(state.layers === 1 ? "looper.layer1" : "looper.layersN", { n: state.layers }) : " ";
    this.querySelector("#looperRaw").textContent =
      state.recordingState != null && state.playbackState != null
        ? `rec=${LOOPER_RECORDING_LABELS[state.recordingState] ?? state.recordingState} play=${LOOPER_PLAYBACK_LABELS[state.playbackState] ?? state.playbackState}`
        : " ";
    const fill = this.querySelector("#looperProgressFill");
    fill.style.width = state.length > 0 && state.position != null
      ? `${Math.max(0, Math.min(100, (state.position / state.length) * 100))}%`
      : "0%";
  }
}
customElements.define("bb-looper", BBLooper);
