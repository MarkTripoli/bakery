(function () {
  var NAV_SVG = {"New task":"<svg class=\"icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><line x1=\"12\" y1=\"5\" x2=\"12\" y2=\"19\"/><line x1=\"5\" y1=\"12\" x2=\"19\" y2=\"12\"/></svg>","Search":"<svg class=\"icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.75\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"11\" cy=\"11\" r=\"7\"/><line x1=\"20\" y1=\"20\" x2=\"16.2\" y2=\"16.2\"/></svg>","Inbox":"<svg class=\"icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.75\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><polyline points=\"22 12 16 12 14 15 10 15 8 12 2 12\"/><path d=\"M5.4 5.1L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.4-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.8 1.1z\"/></svg>","Tasks":"<svg class=\"icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.75\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><polyline points=\"9 12 11 14 15 10\"/></svg>","Issues":"<svg class=\"icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.75\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><circle cx=\"12\" cy=\"12\" r=\"2\" fill=\"currentColor\"/></svg>","Delivery":"<svg class=\"icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.75\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"6\" cy=\"6\" r=\"3\"/><circle cx=\"18\" cy=\"18\" r=\"3\"/><path d=\"M6 9v6a3 3 0 0 0 3 3h6\"/></svg>","Files":"<svg class=\"icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.75\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z\"/></svg>","Library":"<svg class=\"icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.75\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M4 19.5A2.5 2.5 0 0 1 6.5 17H20\"/><path d=\"M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z\"/></svg>","Machines":"<svg class=\"icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.75\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"3\" y=\"4\" width=\"18\" height=\"12\" rx=\"2\"/><line x1=\"8\" y1=\"20\" x2=\"16\" y2=\"20\"/><line x1=\"12\" y1=\"16\" x2=\"12\" y2=\"20\"/></svg>","Settings":"<svg class=\"icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.75\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"12\" cy=\"12\" r=\"3\"/><path d=\"M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z\"/></svg>"};
  var MOB_SVG = {"Inbox":"<svg class=\"icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.75\"><polyline points=\"22 12 16 12 14 15 10 15 8 12 2 12\"/><path d=\"M5.4 5.1L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.4-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.8 1.1z\"/></svg>","Tasks":"<svg class=\"icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.75\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><polyline points=\"9 12 11 14 15 10\"/></svg>","New":"<svg class=\"icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\"><line x1=\"12\" y1=\"5\" x2=\"12\" y2=\"19\"/><line x1=\"5\" y1=\"12\" x2=\"19\" y2=\"12\"/></svg>","Search":"<svg class=\"icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.75\"><circle cx=\"11\" cy=\"11\" r=\"7\"/><line x1=\"20\" y1=\"20\" x2=\"16.2\" y2=\"16.2\"/></svg>","Details":"<svg class=\"icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\"><circle cx=\"5\" cy=\"12\" r=\"1\"/><circle cx=\"12\" cy=\"12\" r=\"1\"/><circle cx=\"19\" cy=\"12\" r=\"1\"/></svg>"};
  var PATHS = {"check":"<circle cx=\"12\" cy=\"12\" r=\"9\"/><polyline points=\"9 12 11 14 15 10\"/>","tick":"<polyline points=\"5 12 10 17 19 7\"/>","wait":"<circle cx=\"12\" cy=\"12\" r=\"9\"/><circle cx=\"12\" cy=\"12\" r=\"3\" fill=\"currentColor\"/>","question":"<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7\"/><line x1=\"12\" y1=\"16.5\" x2=\"12\" y2=\"16.6\"/>","running":"<path d=\"M21 12a9 9 0 1 1-6.2-8.6\"/>","clock":"<circle cx=\"12\" cy=\"12\" r=\"9\"/><polyline points=\"12 7 12 12 15 14\"/>","fail":"<circle cx=\"12\" cy=\"12\" r=\"9\"/><line x1=\"9\" y1=\"9\" x2=\"15\" y2=\"15\"/><line x1=\"15\" y1=\"9\" x2=\"9\" y2=\"15\"/>","warn":"<path d=\"M12 3l10 18H2L12 3z\"/><line x1=\"12\" y1=\"10\" x2=\"12\" y2=\"14\"/><line x1=\"12\" y1=\"17.5\" x2=\"12\" y2=\"17.6\"/>","lock":"<rect x=\"5\" y=\"11\" width=\"14\" height=\"9\" rx=\"2\"/><path d=\"M8 11V8a4 4 0 0 1 8 0v3\"/>","plus":"<line x1=\"12\" y1=\"5\" x2=\"12\" y2=\"19\"/><line x1=\"5\" y1=\"12\" x2=\"19\" y2=\"12\"/>","chevron":"<polyline points=\"9 6 15 12 9 18\"/>","back":"<polyline points=\"15 6 9 12 15 18\"/>","close":"<line x1=\"6\" y1=\"6\" x2=\"18\" y2=\"18\"/><line x1=\"18\" y1=\"6\" x2=\"6\" y2=\"18\"/>","more":"<circle cx=\"5\" cy=\"12\" r=\"1\"/><circle cx=\"12\" cy=\"12\" r=\"1\"/><circle cx=\"19\" cy=\"12\" r=\"1\"/>","search":"<circle cx=\"11\" cy=\"11\" r=\"7\"/><line x1=\"20\" y1=\"20\" x2=\"16.2\" y2=\"16.2\"/>","file":"<path d=\"M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z\"/><polyline points=\"14 3 14 9 20 9\"/>","folder":"<path d=\"M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z\"/>","upload":"<path d=\"M12 16V4\"/><polyline points=\"7 9 12 4 17 9\"/><path d=\"M4 20h16\"/>","paperclip":"<path d=\"M21 11l-8.5 8.5a5 5 0 0 1-7-7L14 4a3.3 3.3 0 0 1 4.7 4.7L10 17.4a1.7 1.7 0 0 1-2.4-2.4L15 7.6\"/>","copy":"<rect x=\"9\" y=\"9\" width=\"11\" height=\"11\" rx=\"2\"/><path d=\"M5 15V5a1 1 0 0 1 1-1h10\"/>","branch":"<circle cx=\"6\" cy=\"6\" r=\"3\"/><circle cx=\"18\" cy=\"18\" r=\"3\"/><path d=\"M6 9v6a3 3 0 0 0 3 3h6\"/>","machine":"<rect x=\"3\" y=\"4\" width=\"18\" height=\"12\" rx=\"2\"/><line x1=\"8\" y1=\"20\" x2=\"16\" y2=\"20\"/><line x1=\"12\" y1=\"16\" x2=\"12\" y2=\"20\"/>","send":"<line x1=\"12\" y1=\"19\" x2=\"12\" y2=\"5\"/><polyline points=\"6 11 12 5 18 11\"/>","info":"<circle cx=\"12\" cy=\"12\" r=\"9\"/><line x1=\"12\" y1=\"11\" x2=\"12\" y2=\"16\"/><line x1=\"12\" y1=\"8\" x2=\"12\" y2=\"8.1\"/>","message":"<path d=\"M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5z\"/>"};
  var NAV = [['inbox','Inbox','inbox.html'],['tasks','Tasks','tasks.html'],['issues','Issues','issues.html'],['delivery','Delivery','delivery.html'],['files','Files','files.html'],['library','Library','library.html'],['machines','Machines','machines.html']];
  var html = document.documentElement;
  var params = new URLSearchParams(location.search);
  var BK = {};

  BK.esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  BK.icon = function (name, cls) { return '<svg class="icon ' + (cls || '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (PATHS[name] || '') + '</svg>'; };
  BK.hydrate = function (root) { (root || document).querySelectorAll('[data-icon]').forEach(function (el) { var n = el.getAttribute('data-icon'); el.removeAttribute('data-icon'); el.insertAdjacentHTML('afterbegin', BK.icon(n, el.getAttribute('data-icon-class'))); }); };
  BK.toggleTheme = function () { var next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'; html.setAttribute('data-theme', next); try { localStorage.setItem('bk-theme', next); localStorage.removeItem('bk-theme-pref'); } catch (e) {} };

  function el(markup) { var t = document.createElement('template'); t.innerHTML = markup.trim(); return t.content.firstElementChild; }

  var toastEl, toastTimer;
  BK.toast = function (text, actionLabel, action) {
    if (!toastEl) { toastEl = el('<div class="toast" role="status"></div>'); document.body.appendChild(toastEl); }
    toastEl.textContent = text;
    if (actionLabel) { var b = el('<button type="button"></button>'); b.textContent = actionLabel; b.onclick = function () { toastEl.classList.remove('open'); action(); }; toastEl.appendChild(b); }
    toastEl.classList.add('open'); clearTimeout(toastTimer); toastTimer = setTimeout(function () { toastEl.classList.remove('open'); }, actionLabel ? 6000 : 2600);
  };

  BK.confirm = function (o) {
    return new Promise(function (resolve) {
      var m = el('<div class="modal-backdrop open" role="dialog" aria-modal="true"><div class="confirm-dialog"><h2 class="confirm-title"></h2><p class="confirm-body"></p><div class="confirm-actions"><button type="button" class="btn btn-quiet">Cancel</button><button type="button" class="btn btn-primary"></button></div></div></div>');
      m.querySelector('h2').textContent = o.title; m.querySelector('p').textContent = o.body;
      var buttons = m.querySelectorAll('button'); buttons[1].textContent = o.ok || 'Confirm';
      function done(v) { m.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); }
      function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); done(false); } }
      buttons[0].onclick = function () { done(false); }; buttons[1].onclick = function () { done(true); };
      m.addEventListener('click', function (e) { if (e.target === m) done(false); });
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(m); buttons[1].focus();
    });
  };

  var openSheetEl = null, backdrop;
  BK.sheet = function (id) {
    BK.closeSheet();
    openSheetEl = document.getElementById(id);
    if (!openSheetEl) return;
    if (!backdrop) { backdrop = el('<div class="drawer-backdrop"></div>'); backdrop.onclick = BK.closeSheet; document.body.appendChild(backdrop); }
    openSheetEl.classList.add('open'); backdrop.classList.add('open');
  };
  BK.closeSheet = function () {
    if (openSheetEl) openSheetEl.classList.remove('open');
    openSheetEl = null; if (backdrop) backdrop.classList.remove('open');
    var more = document.getElementById('bkMore'); if (more) more.classList.remove('open');
  };
  function openMore() { BK.closeSheet(); if (!backdrop) { backdrop = el('<div class="drawer-backdrop"></div>'); backdrop.onclick = BK.closeSheet; document.body.appendChild(backdrop); } backdrop.classList.add('open'); document.getElementById('bkMore').classList.add('open'); }

  function navItem(key, label, href, active) {
    return '<a class="nav-item' + (key === active ? ' active' : '') + '" href="' + href + '"' + (key === active ? ' aria-current="page"' : '') + ' title="' + label + '"><span class="nav-left">' + NAV_SVG[label] + '<span class="hide-when-collapsed">' + label + '</span></span></a>';
  }
  function sidebar(active) {
    var star = '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2L14.8 9.2L22 12L14.8 14.8L12 22L9.2 14.8L2 12L9.2 9.2L12 2Z"/></svg>';
    var moon = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/></svg>';
    var panel = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="9" y1="4" x2="9" y2="20"/></svg>';
    return el('<aside class="sidebar" aria-label="Workspace navigation"><div class="sidebar-top"><a class="workspace-btn" href="map.html" title="All screens" style="text-decoration:none"><span class="ws-badge" aria-hidden="true">' + star + '</span><span class="ws-info hide-when-collapsed"><span class="ws-name">Northwind Labs</span><span class="ws-brand">Bakery</span></span></a><button class="collapse-btn" type="button" aria-label="Collapse sidebar">' + panel + '</button></div>'
      + '<div class="sidebar-actions"><a class="new-task-btn" href="new.html" title="New task (C)"><span class="nav-left">' + NAV_SVG['New task'] + '<span class="hide-when-collapsed">New task</span></span><span class="hover-kbd hide-when-collapsed">C</span></a>'
      + '<button class="search-trigger" type="button" title="Search (⌘K)"><span class="nav-left">' + NAV_SVG['Search'] + '<span class="hide-when-collapsed">Search</span></span><span class="hover-kbd hide-when-collapsed">⌘K</span></button></div>'
      + '<nav class="nav-list" aria-label="Main">' + NAV.map(function (n) { return navItem(n[0], n[1], n[2], active); }).join('') + '</nav>'
      + '<div class="sidebar-footer">' + navItem('settings', 'Settings', 'settings.html', active) + '<div class="user-row"><div class="user-left"><span class="user-avatar" aria-hidden="true">SR</span><span class="user-name hide-when-collapsed">Sam Rivera</span></div><button class="theme-btn" type="button" aria-label="Toggle light or dark theme" title="Toggle theme (L)">' + moon + '</button></div></div></aside>');
  }
  function mobileNav(active) {
    function tab(label, href, on, icon, id) { var inner = icon + '<span>' + label + '</span>'; return href ? '<a class="mobile-tab' + (on ? ' active' : '') + '" href="' + href + '">' + inner + '</a>' : '<button type="button" class="mobile-tab' + (on ? ' active' : '') + '" id="' + id + '">' + inner + '</button>'; }
    var main = active === 'inbox' || active === 'tasks' || active === 'new';
    return el('<nav class="mobile-bottom-nav" aria-label="Mobile navigation">' + tab('Inbox', 'inbox.html', active === 'inbox', MOB_SVG.Inbox) + tab('Tasks', 'tasks.html', active === 'tasks', MOB_SVG.Tasks) + tab('New', 'new.html', active === 'new', MOB_SVG.New) + tab('Search', null, false, MOB_SVG.Search, 'bkSearchTab') + tab('More', null, !main, MOB_SVG.Details, 'bkMoreTab') + '</nav>');
  }
  function moreSheet(active) {
    var items = NAV.slice(2).concat([['settings', 'Settings', 'settings.html']]);
    return el('<div class="more-sheet" id="bkMore">' + items.map(function (n) { return navItem(n[0], n[1], n[2], active); }).join('') + '<button type="button" class="nav-item" id="bkThemeMore"><span class="nav-left">' + BK.icon('info') + '<span>Switch light or dark</span></span></button></div>');
  }

  var cmdBackdrop, cmdInput, cmdList, commands = [], cmdIndex = 0;
  function renderCommands(q) {
    q = (q || '').toLowerCase(); cmdIndex = 0; cmdList.innerHTML = ''; var last = '';
    commands.filter(function (c) { return c.label.toLowerCase().indexOf(q) > -1; }).forEach(function (c, i) {
      if (c.group !== last) { last = c.group; var g = el('<div class="cmd-group-title"></div>'); g.textContent = last; cmdList.appendChild(g); }
      var b = el('<button type="button" class="cmd-item"><span class="cmd-item-left"></span><span class="cmd-key"></span></button>');
      if (i === 0) b.classList.add('active');
      b.firstChild.textContent = c.label; b.lastChild.textContent = c.key || '↵';
      b.onclick = function () { BK.closeCmd(); if (c.href) location.href = c.href; else c.run(); };
      cmdList.appendChild(b);
    });
    if (!cmdList.children.length) cmdList.appendChild(el('<div class="cmd-group-title">Nothing matches</div>'));
  }
  BK.openCmd = function () { BK.closeSheet(); cmdBackdrop.classList.add('open'); cmdInput.value = ''; renderCommands(''); cmdInput.focus(); };
  BK.closeCmd = function () { cmdBackdrop.classList.remove('open'); };
  function buildCmd() {
    cmdBackdrop = el('<div class="cmd-backdrop" role="dialog" aria-modal="true" aria-label="Command menu"><div class="cmd-panel"><div class="cmd-input-wrap">' + BK.icon('search') + '<input class="cmd-input" type="text" placeholder="Search commands or screens…" autocomplete="off"><span class="cmd-key">Esc</span></div><div class="cmd-list"></div></div></div>');
    document.body.appendChild(cmdBackdrop); cmdInput = cmdBackdrop.querySelector('input'); cmdList = cmdBackdrop.querySelector('.cmd-list');
    cmdBackdrop.addEventListener('click', function (e) { if (e.target === cmdBackdrop) BK.closeCmd(); });
    cmdInput.addEventListener('input', function () { renderCommands(cmdInput.value); });
  }

  function stateBlock(kind, o) {
    o = o || {};
    if (kind === 'loading') { var rows = ''; for (var i = 0; i < 6; i++) rows += '<div class="row"><span class="skeleton" style="width:14px;height:14px;border-radius:50%"></span><div class="row-main"><div class="skeleton" style="height:10px;width:' + (38 + (i * 13) % 34) + '%;margin-bottom:7px"></div><div class="skeleton" style="height:8px;width:' + (22 + (i * 7) % 20) + '%"></div></div></div>'; return '<div aria-busy="true" aria-label="Loading"><div class="skeleton" style="height:20px;width:180px;margin-bottom:24px"></div><div class="list">' + rows + '</div></div>'; }
    var d = { empty: { icon: 'info', title: 'Nothing here yet', body: '', action: null }, error: { icon: 'warn', title: 'This didn’t load', body: 'The server did not answer. Nothing was changed.', action: 'Try again' }, denied: { icon: 'lock', title: 'You don’t have access', body: 'Ask an organization owner to give you access.', action: null } }[kind];
    var title = o.title || d.title, body = o.body || d.body, action = o.action === undefined ? d.action : o.action;
    var button = action ? (o.href ? '<a class="btn btn-primary" href="' + o.href + '">' + BK.esc(action) + '</a>' : '<button type="button" class="btn btn-primary" onclick="location.search=\'\'">' + BK.esc(action) + '</button>') : '';
    return '<div class="empty-state" role="' + (kind === 'error' ? 'alert' : 'status') + '"><div class="empty-icon">' + BK.icon(d.icon) + '</div><h2>' + BK.esc(title) + '</h2><p>' + BK.esc(body) + '</p>' + button + '</div>';
  }

  BK.mount = function (o) {
    o = o || {};
    var shell = document.getElementById('appShell');
    if (shell && !o.bare) { shell.insertBefore(sidebar(o.active), shell.firstChild); shell.appendChild(mobileNav(o.active)); document.body.appendChild(moreSheet(o.active)); }
    buildCmd();
    commands = (o.commands || []).map(function (c) { return Object.assign({ group: 'Actions' }, c); })
      .concat(NAV.map(function (n) { return { group: 'Go to', label: n[1], href: n[2] }; }))
      .concat([{ group: 'Go to', label: 'New task', href: 'new.html', key: 'C' }, { group: 'Go to', label: 'Settings', href: 'settings.html' }, { group: 'Go to', label: 'All screens', href: 'map.html' }, { group: 'Actions', label: 'Toggle light / dark theme', key: 'L', run: BK.toggleTheme }]);
    var order = ['Actions', 'Go to']; commands.sort(function (a, b) { return order.indexOf(a.group) - order.indexOf(b.group); });
    document.querySelectorAll('.theme-btn, #bkThemeMore, [data-theme-toggle]').forEach(function (b) { b.addEventListener('click', BK.toggleTheme); });
    var s = document.querySelector('.search-trigger'); if (s) s.addEventListener('click', BK.openCmd);
    var st = document.getElementById('bkSearchTab'); if (st) st.addEventListener('click', BK.openCmd);
    var mt = document.getElementById('bkMoreTab'); if (mt) mt.addEventListener('click', openMore);
    var cb = document.querySelector('.collapse-btn'); if (cb) cb.addEventListener('click', function () { document.querySelector('.sidebar').classList.toggle('collapsed'); });
    document.querySelectorAll('[data-sheet]').forEach(function (b) { b.addEventListener('click', function () { BK.sheet(b.getAttribute('data-sheet')); }); });
    document.querySelectorAll('[data-sheet-close]').forEach(function (b) { b.addEventListener('click', BK.closeSheet); });
    var kind = params.get('state');
    if (kind && ['empty', 'loading', 'error', 'denied'].indexOf(kind) > -1) {
      var region = document.querySelector('[data-state-region]');
      if (region) { region.innerHTML = stateBlock(kind, (o.states || {})[kind]); document.querySelectorAll('[data-state-hide]').forEach(function (n) { n.remove(); }); BK.state = kind; }
    }
    BK.hydrate(document);
    document.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); cmdBackdrop.classList.contains('open') ? BK.closeCmd() : BK.openCmd(); return; }
      if (cmdBackdrop.classList.contains('open')) {
        var items = cmdList.querySelectorAll('.cmd-item');
        if (e.key === 'Escape') BK.closeCmd();
        else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && items.length) { e.preventDefault(); items[cmdIndex].classList.remove('active'); cmdIndex = (cmdIndex + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length; items[cmdIndex].classList.add('active'); items[cmdIndex].scrollIntoView({ block: 'nearest' }); }
        else if (e.key === 'Enter' && items.length) { e.preventDefault(); items[cmdIndex].click(); }
        return;
      }
      if (e.key === 'Escape') { BK.closeSheet(); return; }
      var t = e.target.tagName; if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.modal-backdrop.open')) return;
      if (e.key === 'c' && !o.bare) location.href = 'new.html';
      else if (e.key === 'l') BK.toggleTheme();
    });
  };

  BK.listKeys = function (selector, onOpen) {
    var index = 0;
    function rows() { return Array.prototype.filter.call(document.querySelectorAll(selector), function (r) { return r.offsetParent !== null; }); }
    function select(i) { var r = rows(); if (!r.length) return; index = Math.max(0, Math.min(r.length - 1, i)); r.forEach(function (x) { x.classList.remove('selected'); }); r[index].classList.add('selected'); r[index].scrollIntoView({ block: 'nearest' }); }
    document.addEventListener('keydown', function (e) {
      var t = e.target.tagName; if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || e.metaKey || e.ctrlKey || document.querySelector('.cmd-backdrop.open, .modal-backdrop.open')) return;
      if (e.key === 'j') { e.preventDefault(); select(index + 1); } else if (e.key === 'k') { e.preventDefault(); select(index - 1); }
      else if (e.key === 'Enter' && onOpen && t !== 'BUTTON' && t !== 'A') { var r = rows(); if (r[index]) onOpen(r[index]); }
    });
    return { select: select, current: function () { return rows()[index]; } };
  };

  window.BK = BK;
})();
