// Connection controls: connect / connect-all / scan, amp model picker, the
// connected/disconnected badge, and the IT/EN language switch. The only
// panel never gated by store.connected, since it's what sets that state in
// the first place.
class BBTopbar extends HTMLElement {
  connectedCallback() {
    const lang = getLang();
    this.innerHTML = `
      <span class="title">BandBox Control Center</span>
      <select id="ampModel">
        <option value="3">${t("topbar.ampTrio")}</option>
        <option value="1">${t("topbar.ampSolo")}</option>
      </select>
      <button id="connectBtn">${t("topbar.connect")}</button>
      <button id="connectAllBtn" title="${t("topbar.connectAllTitle")}">${t("topbar.connectAll")}</button>
      <button id="scanBtn" title="${t("topbar.scanTitle")}">${t("topbar.scan")}</button>
      <button id="scanStopBtn" disabled>${t("topbar.scanStop")}</button>
      <button id="langToggle" title="IT/EN">${lang === "it" ? "EN" : "IT"}</button>
      <span class="spacer"></span>
      <span class="badge disconnected" id="statusBadge">${t("topbar.disconnected")}</span>
      <div class="row" id="scanList" style="width:100%"></div>
    `;

    this.querySelector("#langToggle").addEventListener("click", () => setLang(lang === "it" ? "en" : "it"));

    const badge = this.querySelector("#statusBadge");
    const connectBtn = this.querySelector("#connectBtn");
    const connectAllBtn = this.querySelector("#connectAllBtn");
    const scanBtn = this.querySelector("#scanBtn");
    const scanStopBtn = this.querySelector("#scanStopBtn");
    const scanListEl = this.querySelector("#scanList");
    let stopScan = null;

    const setBadge = (connected) => {
      badge.textContent = connected ? t("topbar.connected", { name: store.amp.deviceName }) : t("topbar.disconnected");
      badge.classList.toggle("connected", connected);
      badge.classList.toggle("disconnected", !connected);
    };

    connectBtn.addEventListener("click", async () => {
      try {
        await store.amp.connect();
        setBadge(true);
        store.setConnected(true);
      } catch (e) { store.log(t("topbar.connectFailed", { err: e.message || e })); }
    });

    connectAllBtn.addEventListener("click", async () => {
      try {
        await store.amp.connect(true);
        setBadge(true);
        store.setConnected(true);
      } catch (e) { store.log(t("topbar.connectFailed", { err: e.message || e })); }
    });

    function renderScanList(candidates) {
      scanListEl.innerHTML = "";
      for (const c of candidates) {
        const btn = document.createElement("button");
        btn.textContent = `${c.rssi} dBm — ${c.name || t("topbar.unnamed")} — ${c.device.id.slice(0, 8)}`;
        btn.addEventListener("click", async () => {
          if (stopScan) { await stopScan(); stopScan = null; }
          scanBtn.disabled = false;
          scanStopBtn.disabled = true;
          try {
            await store.amp.connectScanned(c.device);
            setBadge(true);
            store.setConnected(true);
          } catch (e) { store.log(t("topbar.connectFailed", { err: e.message || e })); }
        });
        scanListEl.appendChild(btn);
      }
    }

    scanBtn.addEventListener("click", () => {
      try {
        stopScan = store.amp.scanByRssi(renderScanList);
        scanBtn.disabled = true;
        scanStopBtn.disabled = false;
      } catch (e) { store.log(t("topbar.scanFailed", { err: e.message || e })); }
    });

    scanStopBtn.addEventListener("click", async () => {
      if (stopScan) { await stopScan(); stopScan = null; }
      scanBtn.disabled = false;
      scanStopBtn.disabled = true;
    });

    store.addEventListener("bb:connected", (e) => {
      setBadge(e.detail);
      if (!e.detail) scanListEl.innerHTML = "";
    });
  }
}
customElements.define("bb-topbar", BBTopbar);
