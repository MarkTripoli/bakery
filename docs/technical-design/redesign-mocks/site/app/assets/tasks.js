(function () {
  var go = { 'Inbox': 'inbox.html', 'Issues': 'issues.html', 'Delivery': 'delivery.html', 'Files': 'files.html', 'Library': 'library.html', 'Machines': 'machines.html', 'Settings': 'settings.html' };
  document.querySelectorAll('.sidebar .nav-item').forEach(function (b) { var url = go[b.textContent.trim()]; if (url) b.addEventListener('click', function () { location.href = url; }); });
  document.getElementById('newTaskBtn').addEventListener('click', function () { location.href = 'new.html'; });
  new MutationObserver(function () { try { var t = document.documentElement.getAttribute('data-theme'); if (localStorage.getItem('bk-theme') !== t) localStorage.removeItem('bk-theme-pref'); localStorage.setItem('bk-theme', t); } catch (e) {} }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  document.addEventListener('keydown', function (e) { var t = e.target.tagName; if (t !== 'INPUT' && t !== 'TEXTAREA' && !e.metaKey && !e.ctrlKey && e.key === 'c') location.href = 'new.html'; });

  var tabs = document.querySelectorAll('.mobile-bottom-nav .mobile-tab');
  tabs[0].addEventListener('click', function () { location.href = 'inbox.html'; });
  tabs[2].addEventListener('click', function () { location.href = 'new.html'; });
  var oldMore = document.getElementById('mobileMoreTab');
  var more = oldMore.cloneNode(true); more.querySelector('span').textContent = 'More'; oldMore.replaceWith(more);
  var sheet = document.createElement('div'); sheet.className = 'more-sheet'; sheet.id = 'bkMore';
  sheet.innerHTML = Object.keys(go).filter(function (k) { return k !== 'Inbox'; }).map(function (k) { return '<a class="nav-item" href="' + go[k] + '">' + k + '</a>'; }).join('');
  var veil = document.createElement('div'); veil.className = 'drawer-backdrop';
  document.body.appendChild(veil); document.body.appendChild(sheet);
  function closeMore() { sheet.classList.remove('open'); veil.classList.remove('open'); }
  more.addEventListener('click', function () { sheet.classList.add('open'); veil.classList.add('open'); });
  veil.addEventListener('click', closeMore);

  var statusText = document.getElementById('headerStatusText');
  var row = document.querySelector('[data-task-id="BK-482"]');
  var what = document.querySelector('.approval-what');
  var original = what.innerHTML;
  var groups = Array.prototype.slice.call(document.querySelectorAll('.task-group'));
  function move(index) { var target = groups[index].querySelector('.task-rows'); target.insertBefore(row, target.firstChild); }
  var state = 'Needs your approval';
  function syncRow() {
    var sub = row.querySelector('.task-row-sub'); var icon = row.querySelector('.task-status-icon');
    if (state === 'Releasing') { sub.textContent = 'Releasing · now'; icon.style.color = 'var(--accent)'; what.textContent = 'Merging pull requests #218 and #94 into main.'; move(1); }
    else if (state === 'Released') { sub.textContent = 'Released · now'; icon.style.color = 'var(--status-green)'; what.textContent = 'Pull requests #218 and #94 are merged into main.'; move(groups.length - 1); document.getElementById('doneTodayList').style.display = 'flex'; document.getElementById('doneChevron').style.transform = 'rotate(90deg)'; document.getElementById('doneTodayToggle').setAttribute('aria-expanded', 'true'); }
    else if (state === 'Changes requested') { sub.textContent = 'Changes requested · now'; icon.style.color = 'var(--status-red)'; move(1); }
    else { what.innerHTML = original; }
  }

  var inner = document.querySelector('.main-inner');
  var approvalNodes = Array.prototype.slice.call(inner.children);
  var other = document.createElement('div'); other.style.display = 'none'; inner.appendChild(other);
  function step(color, icon, name, summary, time) { return '<div class="step-item"><div class="step-header"><span class="step-header-left"><span style="color:' + color + '">' + BK.icon(icon) + '</span><span class="step-name">' + name + '</span><span class="step-summary">' + summary + '</span></span><span class="step-header-right">' + time + '</span></div></div>'; }
  var ok = 'var(--status-green)', live = 'var(--status-amber)', idle = 'var(--ink-ghost)';
  var views = {
    'BK-479': { pill: 'Needs your answer', title: 'Choose a currency rounding rule', summary: 'The planner stopped to ask you one question. Nothing changes until you answer.', card: '<section class="approval-card"><p class="approval-what">How should totals be rounded when a currency has no minor unit?</p><div class="field"><label class="rule-item"><input type="radio" name="round" checked> Round half up on the final total</label><label class="rule-item"><input type="radio" name="round"> Round half to even on each line</label><label class="rule-item"><input type="radio" name="round"> Let me describe it</label></div><div class="approval-actions" style="display:flex"><button class="btn btn-primary" type="button" id="answerBtn">Send answer</button></div></section>', steps: step(live, 'question', 'Plan', 'Waiting for your answer', '2h') + step(idle, 'clock', 'Build', 'Not started', '') },
    'BK-481': { pill: 'Running', title: 'Fix duplicate order emails', summary: 'The developer is working on it. You do not need to do anything.', card: '', steps: step(ok, 'check', 'Plan', 'Plan written', '3m') + step(live, 'running', 'Build', 'In progress', '9m') + step(idle, 'clock', 'Checks', 'Not started', '') },
    'BK-476': { pill: 'Running', title: 'Product video for the spring launch', summary: 'Rendering scene 3 of 5.', card: '', steps: step(ok, 'check', 'Script', 'Script approved', '') + step(ok, 'check', 'Storyboard', '5 scenes', '') + step(live, 'running', 'Render', 'Scene 3 of 5', '') + step(idle, 'clock', 'Review', 'Not started', '') },
    'BK-470': { pill: 'Running', title: 'Upgrade the payments SDK', summary: 'Checks are running.', card: '', steps: step(ok, 'check', 'Plan', 'Plan written', '') + step(ok, 'check', 'Build', 'Changes committed', '') + step(live, 'running', 'Checks', 'In progress', '') },
    'BK-483': { pill: 'Queued', title: 'Dark mode for receipts', summary: 'Waiting for a free machine. It starts on its own.', card: '<section class="approval-card"><p class="approval-what">Every machine that can run this task is busy.</p><div class="approval-actions" style="display:flex"><a class="btn btn-secondary" href="machines.html">See machines</a></div></section>', steps: step(idle, 'clock', 'Plan', 'Not started', '') },
    'BK-475': { pill: 'Done', title: 'Rotate webhook signing keys', summary: 'Done.', card: '', steps: step(ok, 'check', 'Release', 'Completed', '') },
    'BK-474': { pill: 'Done', title: 'Add VAT number field to invoices', summary: 'Done.', card: '', steps: step(ok, 'check', 'Release', 'Completed', '') }
  };
  var pill = document.getElementById('headerStatusPill');
  var approvalPill = { className: pill.className, text: statusText.textContent };
  var shown = 'BK-482';
  function show(id) {
    if (shown === 'BK-482') approvalPill = { className: pill.className, text: statusText.textContent };
    shown = id;
    var v = views[id];
    approvalNodes.forEach(function (n) { n.style.display = v ? 'none' : ''; });
    other.style.display = v ? '' : 'none';
    document.getElementById('openDetailsBtn').style.visibility = v ? 'hidden' : 'visible';
    var bar = document.getElementById('mobileStickyBar'); bar.style.display = v ? 'none' : '';
    document.getElementById('headerTaskId').textContent = id;
    if (!v) { pill.className = approvalPill.className; statusText.textContent = approvalPill.text; return; }
    pill.className = 'status-pill' + (v.pill === 'Done' ? ' done' : v.pill === 'Running' ? ' releasing' : '');
    statusText.textContent = v.pill;
    other.innerHTML = '<div class="task-hero"><h1 class="task-title">' + v.title + '</h1><p class="task-summary">' + v.summary + '</p></div>' + v.card + '<div class="timeline">' + v.steps + '</div>';
    var answer = document.getElementById('answerBtn'); if (answer) answer.addEventListener('click', function () { answer.disabled = true; answer.textContent = 'Answer sent'; BK.toast('Answer sent to the planner'); });
  }
  document.querySelectorAll('.task-row').forEach(function (r) { r.addEventListener('click', function () { show(r.dataset.taskId); }); });
  new MutationObserver(function () { if (shown !== 'BK-482') return; var next = statusText.textContent.trim(); if (next !== state) { state = next; syncRow(); } }).observe(statusText, { childList: true, characterData: true, subtree: true });
  document.addEventListener('keyup', function (e) { if (e.key === 'j' || e.key === 'k') { var s = document.querySelector('.task-row.selected'); if (s && s.dataset.taskId !== shown) show(s.dataset.taskId); } });
  var wanted = new URLSearchParams(location.search).get('task');
  var target = wanted && document.querySelector('[data-task-id="' + wanted + '"]');
  if (target) target.click();
  var kind = new URLSearchParams(location.search).get('state');
  if (kind) {
    var copy = { empty: ['No tasks yet', 'Describe an outcome and agents will plan it, build it and ask you to review.', '<a class="btn btn-primary" href="new.html">New task</a>'], loading: null, error: ['Tasks didn’t load', 'The server did not answer. Nothing was changed.', '<a class="btn btn-primary" href="tasks.html">Try again</a>'], denied: ['You don’t have access to tasks', 'Ask an organization owner to give you access.', ''] };
    if (kind in copy) {
      document.getElementById('appShell').classList.add('mobile-task-open');
      document.querySelector('.task-list-scroll').innerHTML = '';
      document.querySelector('.header-right').style.display = 'none';
      document.querySelectorAll('.main-header .breadcrumb-sep, .main-header .breadcrumb-id').forEach(function (n) { n.style.display = 'none'; });
      document.getElementById('mobileStickyBar').style.display = 'none';
      var c = copy[kind];
      inner.innerHTML = c ? '<div class="empty-state"><h2>' + c[0] + '</h2><p>' + c[1] + '</p>' + c[2] + '</div>' : '<div aria-busy="true"><div class="skeleton" style="height:24px;width:60%;margin-bottom:12px"></div><div class="skeleton" style="height:12px;width:85%;margin-bottom:28px"></div><div class="skeleton" style="height:150px;margin-bottom:28px"></div><div class="skeleton" style="height:220px"></div></div>';
    }
  }
})();
