let appData = null;
let currentMonth = new Date();
let selectedDateStr = formatDateDDMMYYYY(new Date());
let selectedIsoStr = toIsoDate(new Date());

// Format helpers (dd/mm/yyyy display + ISO keys for sorting)
function toIsoDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDateDDMMYYYY(d) {
  const day = String(d.getDate()).padStart(2, '0');
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const y = d.getFullYear();
  return `${day}/${m}/${y}`;
}

function isoToDisplay(iso) {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

const uid = (prefix) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

// --- Init & Drive Sync ---
async function init() {
  const authScreen = document.getElementById('auth-screen');
  const appShell = document.getElementById('app-shell');
  let authenticated = false;

  try {
    const meRes = await fetch('/api/me', {
      credentials: 'same-origin',
      cache: 'no-store'
    });
    if (!meRes.ok) throw new Error(`Session check failed (${meRes.status})`);

    const me = await meRes.json();
    authenticated = Boolean(me.authenticated);

    if (!authenticated) {
      authScreen.classList.remove('hidden');
      appShell.classList.add('hidden');
      return;
    }

    authScreen.classList.add('hidden');
    appShell.classList.remove('hidden');
    if (me.user?.picture) document.getElementById('user-avatar').src = me.user.picture;

    setSyncStatus('Loading Drive...');
    const dataRes = await fetch('/api/data', {
      credentials: 'same-origin',
      cache: 'no-store'
    });

    if (dataRes.status === 401) {
      authenticated = false;
      authScreen.classList.remove('hidden');
      appShell.classList.add('hidden');
      return;
    }
    if (!dataRes.ok) throw new Error(`Drive API error (${dataRes.status})`);

    const payload = await dataRes.json();
    if (!payload || !payload.data) throw new Error('Google Drive returned an empty response');

    appData = payload.data;
    appData.routines = Array.isArray(appData.routines) ? appData.routines : [];
    appData.logs = appData.logs && typeof appData.logs === 'object' ? appData.logs : {};

    setSyncStatus('Synced to Drive');
    renderTree();
    renderCalendar();
    selectDay(selectedIsoStr);
  } catch (err) {
    console.error('Init error:', err);

    if (authenticated) {
      // Keep the authenticated app visible. A Drive/network failure is not a
      // reason to send a signed-in user back to the Google login screen.
      authScreen.classList.add('hidden');
      appShell.classList.remove('hidden');
      setSyncStatus('Drive load failed');

      const container = document.getElementById('tree-container');
      container.innerHTML = '';
      const message = document.createElement('p');
      message.className = 'muted';
      message.textContent = 'You are signed in, but Cadence could not load your Google Drive data. Check your connection and Drive access, then retry.';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn btn-primary';
      retry.textContent = 'Retry loading';
      retry.addEventListener('click', () => init());
      container.append(message, retry);
    } else {
      authScreen.classList.remove('hidden');
      appShell.classList.add('hidden');
    }
  }
}

let syncTimeout = null;
function saveToDrive() {
  setSyncStatus('Syncing...');
  clearTimeout(syncTimeout);
  syncTimeout = setTimeout(async () => {
    try {
      const res = await fetch('/api/data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: appData })
      });
      if (res.ok) setSyncStatus('Synced to Drive');
      else setSyncStatus('Sync Error');
    } catch {
      setSyncStatus('Offline');
    }
  }, 450);
}

function setSyncStatus(text) {
  document.getElementById('sync-badge').textContent = text;
}

// --- Tabs & Auth ---
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn, .tab-content').forEach((el) => el.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(btn.dataset.tab).classList.add('active');
  });
});

document.getElementById('logout-btn').addEventListener('click', async () => {
  await fetch('/auth/logout', { method: 'POST' });
  location.reload();
});

// --- Nested Tree Renderer & Mutations ---
function renderTree() {
  const container = document.getElementById('tree-container');
  container.innerHTML = '';

  appData.routines.forEach((routine) => {
    const rCard = document.createElement('div');
    rCard.className = 'glass-panel routine-card animate-pop';
    rCard.innerHTML = `
      <div class="node-header">
        <div class="node-title-group">
          <span class="badge-level lvl-routine">Routine</span>
          <h3>${escapeHtml(routine.name)}</h3>
        </div>
        <div>
          <button class="btn btn-ghost btn-sm" onclick="addWorkout('${routine.id}')">+ Add Workout</button>
          <button class="btn btn-ghost btn-sm" onclick="deleteRoutine('${routine.id}')">Delete</button>
        </div>
      </div>
      <div class="node-children" id="workouts-${routine.id}"></div>
    `;
    container.appendChild(rCard);

    const wContainer = rCard.querySelector(`#workouts-${routine.id}`);
    routine.workouts.forEach((workout) => {
      const wBox = document.createElement('div');
      wBox.className = 'workout-box tree-node';
      wBox.innerHTML = `
        <div class="node-header">
          <div class="node-title-group">
            <span class="badge-level lvl-workout">Workout</span>
            <strong>${escapeHtml(workout.name)}</strong>
          </div>
          <div>
            <button class="btn btn-ghost btn-sm" onclick="addExercise('${routine.id}', '${workout.id}')">+ Add Exercise</button>
            <button class="btn btn-ghost btn-sm" onclick="deleteWorkout('${routine.id}', '${workout.id}')">Remove</button>
          </div>
        </div>
        <div class="node-children" id="exercises-${workout.id}"></div>
      `;
      wContainer.appendChild(wBox);

      const eContainer = wBox.querySelector(`#exercises-${workout.id}`);
      workout.exercises.forEach((ex) => {
        const r = ex.rules || { successThreshold: 3, incSets: 0, incReps: 2, decSets: 1, decReps: 2 };
        const eBox = document.createElement('div');
        eBox.className = 'exercise-box tree-node';
        eBox.innerHTML = `
          <div class="node-header">
            <div>
              <div class="node-title-group">
                <span class="badge-level lvl-exercise">Exercise</span>
                <strong>${escapeHtml(ex.name)}</strong>
                <span class="muted">Streak: ${ex.successStreak || 0}/${r.successThreshold}</span>
              </div>
              <span class="rule-pill">
                Rule: ${r.successThreshold}x Full → +${r.incSets}S / +${r.incReps}R • Partial → -${r.decSets}S / -${r.decReps}R
              </span>
            </div>
            <div>
              <button class="btn btn-ghost btn-sm" onclick="openRulesModal('${routine.id}', '${workout.id}', '${ex.id}')">Rules</button>
              <button class="btn btn-ghost btn-sm" onclick="addSet('${routine.id}', '${workout.id}', '${ex.id}')">+ Set</button>
              <button class="btn btn-ghost btn-sm" onclick="deleteExercise('${routine.id}', '${workout.id}', '${ex.id}')">Remove</button>
            </div>
          </div>
          <div class="sets-row">
            ${ex.sets.map((s, idx) => `
              <div class="set-chip">
                <span>Set ${idx + 1}:</span>
                <button class="rep-btn" onclick="updateReps('${routine.id}', '${workout.id}', '${ex.id}', '${s.id}', -1)">-</button>
                <strong>${s.reps} reps</strong>
                <button class="rep-btn" onclick="updateReps('${routine.id}', '${workout.id}', '${ex.id}', '${s.id}', 1)">+</button>
                <button class="rep-btn" title="Remove set" onclick="deleteSet('${routine.id}', '${workout.id}', '${ex.id}', '${s.id}')">×</button>
              </div>
            `).join('')}
          </div>
        `;
        eContainer.appendChild(eBox);
      });
    });
  });
}

// Create & Delete Tree Actions
document.getElementById('add-routine-btn').addEventListener('click', () => {
  const name = prompt('Routine name (e.g., Push / Pull / Legs):');
  if (!name) return;
  appData.routines.push({ id: uid('r'), name: name.trim(), workouts: [] });
  saveToDrive();
  renderTree();
});

window.addWorkout = (rId) => {
  const name = prompt('Workout session name (e.g., Push Day):');
  if (!name) return;
  const routine = appData.routines.find((r) => r.id === rId);
  routine.workouts.push({ id: uid('w'), name: name.trim(), exercises: [] });
  saveToDrive();
  renderTree();
};

window.addExercise = (rId, wId) => {
  const name = prompt('Exercise name (e.g., Incline Bench Press):');
  if (!name) return;
  const workout = appData.routines.find((r) => r.id === rId).workouts.find((w) => w.id === wId);
  workout.exercises.push({
    id: uid('e'),
    name: name.trim(),
    successStreak: 0,
    rules: { successThreshold: 3, incSets: 0, incReps: 2, decSets: 1, decReps: 2 },
    sets: [
      { id: uid('s'), reps: 10 },
      { id: uid('s'), reps: 10 },
      { id: uid('s'), reps: 10 }
    ]
  });
  saveToDrive();
  renderTree();
};

window.addSet = (rId, wId, eId) => {
  const ex = findExercise(rId, wId, eId);
  const lastReps = ex.sets.length ? ex.sets[ex.sets.length - 1].reps : 10;
  ex.sets.push({ id: uid('s'), reps: lastReps });
  saveToDrive();
  renderTree();
};

window.updateReps = (rId, wId, eId, sId, delta) => {
  const ex = findExercise(rId, wId, eId);
  const set = ex.sets.find((s) => s.id === sId);
  set.reps = Math.max(1, set.reps + delta);
  saveToDrive();
  renderTree();
};

window.deleteSet = (rId, wId, eId, sId) => {
  const ex = findExercise(rId, wId, eId);
  ex.sets = ex.sets.filter((s) => s.id !== sId);
  saveToDrive();
  renderTree();
};

window.deleteExercise = (rId, wId, eId) => {
  const w = appData.routines.find((r) => r.id === rId).workouts.find((w) => w.id === wId);
  w.exercises = w.exercises.filter((e) => e.id !== eId);
  saveToDrive();
  renderTree();
};

window.deleteWorkout = (rId, wId) => {
  const r = appData.routines.find((r) => r.id === rId);
  r.workouts = r.workouts.filter((w) => w.id !== wId);
  saveToDrive();
  renderTree();
};

window.deleteRoutine = (rId) => {
  if (!confirm('Delete this entire routine?')) return;
  appData.routines = appData.routines.filter((r) => r.id !== rId);
  saveToDrive();
  renderTree();
};

function findExercise(rId, wId, eId) {
  return appData.routines.find((r) => r.id === rId).workouts.find((w) => w.id === wId).exercises.find((e) => e.id === eId);
}

// --- Auto-Progression Rules Modal & Engine ---
window.openRulesModal = (rId, wId, eId) => {
  const ex = findExercise(rId, wId, eId);
  const r = ex.rules || { successThreshold: 3, incSets: 0, incReps: 2, decSets: 1, decReps: 2 };
  document.getElementById('rule-r-id').value = rId;
  document.getElementById('rule-w-id').value = wId;
  document.getElementById('rule-e-id').value = eId;
  document.getElementById('rules-modal-title').textContent = `Rules: ${ex.name}`;
  document.getElementById('rule-threshold').value = r.successThreshold;
  document.getElementById('rule-inc-sets').value = r.incSets;
  document.getElementById('rule-inc-reps').value = r.incReps;
  document.getElementById('rule-dec-sets').value = r.decSets;
  document.getElementById('rule-dec-reps').value = r.decReps;
  document.getElementById('rules-modal').classList.remove('hidden');
};

document.getElementById('close-rules-btn').addEventListener('click', () => {
  document.getElementById('rules-modal').classList.add('hidden');
});

document.getElementById('rules-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const ex = findExercise(
    document.getElementById('rule-r-id').value,
    document.getElementById('rule-w-id').value,
    document.getElementById('rule-e-id').value
  );
  ex.rules = {
    successThreshold: Number(document.getElementById('rule-threshold').value),
    incSets: Number(document.getElementById('rule-inc-sets').value),
    incReps: Number(document.getElementById('rule-inc-reps').value),
    decSets: Number(document.getElementById('rule-dec-sets').value),
    decReps: Number(document.getElementById('rule-dec-reps').value)
  };
  document.getElementById('rules-modal').classList.add('hidden');
  saveToDrive();
  renderTree();
});

function applyProgressionRules(workout, exerciseStatuses) {
  const adjustments = [];

  workout.exercises.forEach((ex) => {
    const status = exerciseStatuses[ex.id]; // 'full' | 'partial'
    const rules = ex.rules;
    if (!rules || !status) return;

    if (status === 'full') {
      ex.successStreak = (ex.successStreak || 0) + 1;
      if (ex.successStreak >= rules.successThreshold) {
        ex.successStreak = 0; // Reset cycle after leveling up
        if (rules.incReps > 0) {
          ex.sets.forEach((s) => (s.reps += rules.incReps));
        }
        if (rules.incSets > 0) {
          const baseReps = ex.sets.length ? ex.sets[ex.sets.length - 1].reps : 10;
          for (let i = 0; i < rules.incSets; i++) {
            ex.sets.push({ id: uid('s'), reps: baseReps });
          }
        }
        adjustments.push(`${ex.name}: Leveled up (+${rules.incSets} sets, +${rules.incReps} reps)`);
      }
    } else if (status === 'partial') {
      ex.successStreak = 0;
      if (rules.decSets > 0 && ex.sets.length > 1) {
        const removeCount = Math.min(rules.decSets, ex.sets.length - 1);
        ex.sets.splice(-removeCount, removeCount);
      }
      if (rules.decReps > 0) {
        ex.sets.forEach((s) => (s.reps = Math.max(1, s.reps - rules.decReps)));
      }
      adjustments.push(`${ex.name}: Deloaded (-${rules.decSets} sets, -${rules.decReps} reps)`);
    }
  });

  return adjustments;
}

// --- Calendar & Daily Logging ---
function renderCalendar() {
  const year = currentMonth.getFullYear();
  const month = currentMonth.getMonth();
  document.getElementById('cal-month-label').textContent = currentMonth.toLocaleString('en-IN', {
    month: 'long',
    year: 'numeric'
  });

  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const grid = document.getElementById('cal-grid');
  grid.innerHTML = '';

  for (let i = 0; i < firstDay; i++) {
    const empty = document.createElement('div');
    empty.className = 'cal-day empty';
    grid.appendChild(empty);
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const log = appData.logs[iso];
    const cell = document.createElement('div');
    cell.className = `cal-day ${iso === selectedIsoStr ? 'selected' : ''} ${log ? 'status-' + log.status : ''}`;
    cell.innerHTML = `<span>${d}</span>${log ? '<span class="status-dot"></span>' : ''}`;
    cell.addEventListener('click', () => selectDay(iso));
    grid.appendChild(cell);
  }
}

document.getElementById('prev-month').addEventListener('click', () => {
  currentMonth.setMonth(currentMonth.getMonth() - 1);
  renderCalendar();
});
document.getElementById('next-month').addEventListener('click', () => {
  currentMonth.setMonth(currentMonth.getMonth() + 1);
  renderCalendar();
});

function selectDay(iso) {
  selectedIsoStr = iso;
  renderCalendar();

  document.getElementById('selected-date-title').textContent = `Session Log — ${isoToDisplay(iso)}`;
  const container = document.getElementById('log-form-container');
  container.classList.remove('hidden');

  const allWorkouts = appData.routines.flatMap((r) =>
    r.workouts.map((w) => ({ routineId: r.id, routineName: r.name, workout: w }))
  );

  if (!allWorkouts.length) {
    container.innerHTML = `<p class="muted">Create a Routine and Workout in the Routine Tree tab first.</p>`;
    return;
  }

  const existingLog = appData.logs[iso];
  const activeWorkoutId = existingLog?.workoutId || allWorkouts[0].workout.id;

  container.innerHTML = `
    <label>Workout Session:
      <select id="log-workout-select">
        ${allWorkouts.map((item) => `
          <option value="${item.workout.id}" ${item.workout.id === activeWorkoutId ? 'selected' : ''}>
            ${escapeHtml(item.routineName)} → ${escapeHtml(item.workout.name)}
          </option>
        `).join('')}
      </select>
    </label>
    <div id="log-exercises-list" style="margin-top:1rem;"></div>
    <label style="display:block; margin-top:0.8rem;">Notes (optional):
      <input type="text" id="log-notes" placeholder="e.g., Left shoulder tight on set 3" value="${escapeHtml(existingLog?.notes || '')}" />
    </label>
    <div style="display:flex; gap:0.6rem; margin-top:1rem;">
      <button type="button" id="save-log-btn" class="btn btn-green">Log Session & Apply Rules</button>
    </div>
    <div id="rule-feedback" class="rule-pill hidden" style="margin-top:0.8rem;"></div>
  `;

  const renderExerciseCheckers = () => {
    const wId = document.getElementById('log-workout-select').value;
    const found = allWorkouts.find((x) => x.workout.id === wId);
    const list = document.getElementById('log-exercises-list');
    list.innerHTML = found.workout.exercises.map((ex) => {
      const prevStatus = existingLog?.exerciseStatuses?.[ex.id] || 'full';
      return `
        <div class="log-exercise-row">
          <div>
            <strong>${escapeHtml(ex.name)}</strong>
            <div class="muted">${ex.sets.length} sets (${ex.sets.map((s) => s.reps).join(', ')} reps)</div>
          </div>
          <select class="ex-status-select" data-ex-id="${ex.id}" style="width:auto;">
            <option value="full" ${prevStatus === 'full' ? 'selected' : ''}>Full Completed</option>
            <option value="partial" ${prevStatus === 'partial' ? 'selected' : ''}>Partial / Incomplete</option>
          </select>
        </div>
      `;
    }).join('');
  };

  renderExerciseCheckers();
  document.getElementById('log-workout-select').addEventListener('change', renderExerciseCheckers);

  document.getElementById('save-log-btn').addEventListener('click', () => {
    const wId = document.getElementById('log-workout-select').value;
    const found = allWorkouts.find((x) => x.workout.id === wId);
    const exerciseStatuses = {};
    let hasPartial = false;

    document.querySelectorAll('.ex-status-select').forEach((sel) => {
      exerciseStatuses[sel.dataset.exId] = sel.value;
      if (sel.value === 'partial') hasPartial = true;
    });

    const dayStatus = hasPartial ? 'partial' : 'complete';
    appData.logs[iso] = {
      workoutId: wId,
      status: dayStatus,
      exerciseStatuses,
      notes: document.getElementById('log-notes').value.trim()
    };

    const adjustments = applyProgressionRules(found.workout, exerciseStatuses);
    saveToDrive();
    renderTree();
    renderCalendar();

    const fb = document.getElementById('rule-feedback');
    fb.classList.remove('hidden');
    fb.textContent = adjustments.length
      ? `Saved! Auto-adjusted: ${adjustments.join(' | ')}`
      : `Session logged (${dayStatus.toUpperCase()}) and synced to Google Drive.`;
  });
}

function escapeHtml(str) {
  const entities = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  };
  return String(str ?? '').replace(/[&<>"']/g, (character) => entities[character]);
}

init();