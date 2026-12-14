// Applies the saved theme before first paint (FR-THM-07). Loaded as a blocking
// script in <head>; the account copy of the setting is cached in localStorage.
(function () {
  var root = document.documentElement;
  try {
    var theme = localStorage.getItem('rsvp.theme') || 'system';
    if (theme === 'system') {
      theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'day';
    }
    root.setAttribute('data-theme', theme);
    var accent = localStorage.getItem('rsvp.accent');
    if (accent && /^#[0-9a-f]{6}$/i.test(accent)) {
      var lum = function (hex) {
        var c = [1, 3, 5].map(function (i) {
          var v = parseInt(hex.substr(i, 2), 16) / 255;
          return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      };
      root.style.setProperty('--accent', accent);
      root.style.setProperty('--accent-text', lum(accent) > 0.179 ? '#000000' : '#ffffff');
    }
  } catch (e) {
    root.setAttribute('data-theme', 'day');
  }
})();
