(function () {
  var p = new URLSearchParams(location.search).get('theme');
  var s = null;
  if (p) { try { localStorage.setItem('bk-theme', p); localStorage.removeItem('bk-theme-pref'); } catch (e) {} }
  try { s = localStorage.getItem('bk-theme'); } catch (e) {}
  document.documentElement.setAttribute('data-theme', p || s || 'light');
})();
