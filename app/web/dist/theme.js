// Applies the theme chosen on this device before the first paint, so a light/dark choice that
// differs from the device setting never flashes. Loaded as a same-origin file: the content security
// policy allows no inline scripts. Storage can be blocked; the page then follows the device setting.
(function () {
  try {
    var theme = localStorage.getItem("rc-theme");
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  } catch (e) {
    /* follow the device setting */
  }
})();
