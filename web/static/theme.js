"use strict";

(function () {
  const storageKey = "phisim-theme";
  const root = document.documentElement;
  // Fictional product surfaces carry their own fixed brand palette and opt
  // out of the shared theme by omitting the boot script.
  if (!root.dataset.theme) return;
  const media = window.matchMedia("(prefers-color-scheme: dark)");

  function storedTheme() {
    try {
      const value = window.localStorage.getItem(storageKey);
      return value === "light" || value === "dark" ? value : null;
    } catch (_error) {
      return null;
    }
  }

  function preferredTheme() {
    return media.matches ? "dark" : "light";
  }

  function resolvedTheme() {
    return storedTheme() || preferredTheme();
  }

  function updateButton(button, theme) {
    const dark = theme === "dark";
    button.textContent = dark ? "☀" : "☾";
    button.setAttribute("aria-pressed", String(dark));
    button.setAttribute(
      "aria-label",
      dark ? "Switch to light mode" : "Switch to dark mode",
    );
    button.setAttribute("title", dark ? "Light mode" : "Dark mode");
  }

  function applyTheme(theme) {
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    const button = document.querySelector("[data-theme-toggle]");
    if (button) updateButton(button, theme);
  }

  function persistTheme(theme) {
    try {
      window.localStorage.setItem(storageKey, theme);
    } catch (_error) {
      // Private browsing can reject storage; the in-page theme still applies.
    }
  }

  function toggleTheme() {
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    persistTheme(next);
    applyTheme(next);
  }

  function createToggle() {
    if (document.querySelector("[data-theme-toggle]")) return;
    // Fictional product pages keep their native brand palette, so they do
    // not receive the shared theme switch.
    if (document.body.classList.contains("product-victim")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "theme-toggle";
    button.dataset.themeToggle = "";
    button.addEventListener("click", toggleTheme);
    document.body.appendChild(button);
    updateButton(button, root.dataset.theme || resolvedTheme());
  }

  applyTheme(root.dataset.theme || resolvedTheme());
  media.addEventListener("change", function () {
    if (!storedTheme()) applyTheme(preferredTheme());
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", createToggle);
  } else {
    createToggle();
  }
})();
