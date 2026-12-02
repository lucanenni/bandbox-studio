// Shared app-wide state for the BandBox Control Center.
//
// Panels are light-DOM custom elements (no shadow root) defined as separate
// classic <script> files, same pattern bandbox-ble.js already uses: a plain
// top-level `const` is visible as a bare identifier to every later classic
// script on the page. `store` is that shared handle -- one BandBoxBLE
// instance, the selected amp channel/preset, and a tiny EventTarget bus so
// panels can react to connect/preset changes without reaching into each
// other's DOM directly.
const store = new EventTarget();

store.amp = new BandBoxBLE(line => store.log(line));
store.connected = false;
store.currentPresetId = null;
store.currentDetail = null; // last getPresetDetail() result
store.channelInput = null;  // last getChannelInput() result
store.catalog = null;

store.channel = function () {
  const el = document.getElementById("ampModel");
  return el ? Number(el.value) : 3;
};

store.log = function (line) {
  const ts = new Date().toLocaleTimeString();
  this.dispatchEvent(new CustomEvent("bb:log", { detail: `[${ts}] ${line}` }));
};

store.setConnected = function (connected) {
  this.connected = connected;
  this.dispatchEvent(new CustomEvent("bb:connected", { detail: connected }));
};

store.setPreset = function (presetId) {
  this.currentPresetId = presetId;
  this.dispatchEvent(new CustomEvent("bb:preset", { detail: presetId }));
};

EffectCatalog.load().then(c => {
  store.catalog = c;
  store.log("effect catalog loaded");
}).catch(e => store.log(`failed to load effect catalog: ${e.message || e}`));

// On connect, sync whichever preset the amp already has selected -- the
// user shouldn't have to click it again in the grid just to see what's
// currently loaded. Panels (bb-presets' grid highlight, bb-effects' chain
// read) react to the resulting "bb:preset" event rather than this calling
// into them directly.
store.addEventListener("bb:connected", async (e) => {
  if (!e.detail) { store.setPreset(null); return; }
  try {
    const selection = await store.amp.getSelection(store.channel());
    store.setPreset(selection.presetId);
  } catch (err) { store.log(`active preset sync failed: ${err.message || err}`); }
});

// Disable/enable every interactive control inside `root` on connect/disconnect.
// Each panel calls this on itself from a "bb:connected" listener instead of
// tracking its own control list by hand.
function gateControls(root, connected) {
  root.querySelectorAll("button, select, input").forEach(el => { el.disabled = !connected; });
}
