const ogApi = window.ogApi;
const $ = (id) => document.getElementById(id);

const tabs = document.querySelectorAll(".tab[data-tab]");
let activeTab = "agent";

export function initTabs() {
  tabs.forEach((t) => {
    t.addEventListener("click", () => {
      const name = t.dataset.tab;
      if (!name || name === activeTab) return;
      document.querySelector(`.tab[data-tab="${activeTab}"]`)?.classList.remove("active");
      document.querySelector(`.tab[data-tab="${name}"]`)?.classList.add("active");
      activeTab = name;
    });
  });
}
