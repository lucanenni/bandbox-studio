// Collapsible log drawer, fed by store's "bb:log" events. Floating toggle
// button stays visible from every tab; the drawer itself starts closed so
// panels get full-height on small screens.
class BBLog extends HTMLElement {
  connectedCallback() {
    this.innerHTML = `
      <button id="logToggle">${t("log.toggle")}</button>
      <div id="logDrawer">
        <div class="log-bar">
          <strong>${t("log.title")}</strong>
          <button id="logClose">${t("log.close")}</button>
        </div>
        <div class="log-body" id="logBody"></div>
      </div>
    `;
    const drawer = this.querySelector("#logDrawer");
    const body = this.querySelector("#logBody");
    this.querySelector("#logToggle").addEventListener("click", () => drawer.classList.toggle("open"));
    this.querySelector("#logClose").addEventListener("click", () => drawer.classList.remove("open"));
    store.addEventListener("bb:log", (e) => {
      body.textContent += e.detail + "\n";
      body.scrollTop = body.scrollHeight;
    });
  }
}
customElements.define("bb-log", BBLog);
