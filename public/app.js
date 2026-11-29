/* Cadence — routine profiles, calendar-based day rotation, and explicit editing. */
let appData = null;
let selectedRoutineId = null;
let selectedCalendarISO = toIsoDate(new Date());
let currentMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
let routineEditing = false;
let routineBackup = null;
let loggingContext = null;
let activeView = 'dashboard';

const $ = (id) => document.getElementById(id);
const uid = (prefix) => prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);

function toIsoDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + d;
}
function fromIso(iso) {
  const parts = String(iso).split('-').map(Number);
  return new Date(parts[0], parts[1] - 1, parts[2]);
}
function displayDate(iso, options) {
  return fromIso(iso).toLocaleDateString('en-IN', options || { day: 'numeric', month: 'short', year: 'numeric' });
}
function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value == null ? '' : value).replace(/[&<>"']/g, (character) => entities[character]);
}
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function moveItem(list, id, direction) {
  const index = list.findIndex((item) => item.id === id);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= list.length) return;
  const moved = list.splice(index, 1)[0];
  list.splice(next, 0, moved);
}
function defaultRules() {
  return { successThreshold: 3, incSets: 0, incReps: 2, decSets: 1, decReps: 2 };
}

function normalizeData(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  data.routines = Array.isArray(data.routines) ? data.routines : [];
  data.logs = data.logs && typeof data.logs === 'object' ? data.logs : {};
  let migrated = Number(data.schemaVersion || 1) < 3;

  data.routines.forEach((routine) => {
    routine.id = routine.id || uid('routine');
    routine.name = routine.name || 'Untitled routine';

    if (!Array.isArray(routine.days)) {
      const oldWorkouts = Array.isArray(routine.workouts) ? routine.workouts : [];
      const schedule = routine.schedule && typeof routine.schedule === 'object' ? routine.schedule : {};
      const orderedIds = [];
      Object.keys(schedule).sort((a, b) => Number(a) - Number(b)).forEach((dayKey) => {
        const workoutId = schedule[dayKey];
        if (workoutId && !orderedIds.includes(workoutId)) orderedIds.push(workoutId);
      });
      oldWorkouts.forEach((workout) => {
        if (!orderedIds.includes(workout.id)) orderedIds.push(workout.id);
      });
      routine.days = orderedIds.map((workoutId, index) => ({
        id: uid('day'),
        name: 'Day ' + (index + 1),
        workouts: oldWorkouts.filter((workout) => workout.id === workoutId)
      }));
      routine.workouts = [];
      routine.schedule = undefined;
      migrated = true;
    }

    routine.days = routine.days.map((day, index) => ({
      id: day.id || uid('day'),
      name: day.name || 'Day ' + (index + 1),
      workouts: Array.isArray(day.workouts) ? day.workouts : []
    }));

    routine.days.forEach((day) => {
      day.workouts.forEach((workout) => {
        workout.id = workout.id || uid('workout');
        workout.name = workout.name || 'Workout';
        workout.exercises = Array.isArray(workout.exercises) ? workout.exercises : [];
        workout.exercises.forEach((exercise) => {
          exercise.id = exercise.id || uid('exercise');
          exercise.name = exercise.name || 'Exercise';
          exercise.successStreak = Number(exercise.successStreak || 0);
          exercise.rules = Object.assign(defaultRules(), exercise.rules || {});
          exercise.sets = Array.isArray(exercise.sets) ? exercise.sets : [];
          exercise.sets.forEach((set) => {
            set.id = set.id || uid('set');
            set.reps = Math.max(1, Number(set.reps || 10));
          });
        });
      });
    });

    const startDateValid = /^\d{4}-\d{2}-\d{2}$/.test(routine.startDate || '') &&
      !Number.isNaN(fromIso(routine.startDate).getTime()) &&
      toIsoDate(fromIso(routine.startDate)) === routine.startDate;
    if (!startDateValid) {
      routine.startDate = toIsoDate(new Date());
      migrated = true;
    }
  });

  // Normalize legacy logs into a per-routine structure. This keeps logs from
  // separate routine profiles independent even when they share the same date.
  Object.entries(data.logs).forEach(([iso, entry]) => {
    if (!entry || typeof entry !== 'object' || entry.routines) return;

    let routineId = entry.routineId || (data.routines[0] && data.routines[0].id) || 'legacy';
    let dayId = entry.dayId || null;
    let workouts = entry.workouts && typeof entry.workouts === 'object' ? entry.workouts : null;

    if (entry.workoutId) {
      const owner = data.routines.find((routine) =>
        routine.days.some((day) => day.workouts.some((workout) => workout.id === entry.workoutId))
      );
      const day = owner && owner.days.find((item) => item.workouts.some((workout) => workout.id === entry.workoutId));
      if (owner) routineId = owner.id;
      if (day) dayId = day.id;
      workouts = {
        [entry.workoutId]: {
          status: entry.status === 'partial' ? 'partial' : 'complete',
          exerciseStatuses: entry.exerciseStatuses || {},
          notes: entry.notes || '',
          completedAt: entry.completedAt || iso
        }
      };
    }

    if (workouts) {
      data.logs[iso] = { routines: { [routineId]: { dayId: dayId, workouts: workouts } } };
      migrated = true;
    }
  });

  data.activeRoutineId = data.activeRoutineId || (data.routines[0] && data.routines[0].id) || null;
  data.schemaVersion = 3;
  return { data: data, migrated: migrated };
}

function getRoutine() {
  return appData && appData.routines.find((routine) => routine.id === selectedRoutineId) || null;
}
function findWorkout(routine, workoutId) {
  if (!routine) return null;
  for (const day of routine.days) {
    const workout = day.workouts.find((item) => item.id === workoutId);
    if (workout) return workout;
  }
  return null;
}
function findExercise(exerciseId) {
  const routine = getRoutine();
  if (!routine) return null;
  for (const day of routine.days) {
    for (const workout of day.workouts) {
      const exercise = workout.exercises.find((item) => item.id === exerciseId);
      if (exercise) return exercise;
    }
  }
  return null;
}
function getDayForDate(routine, iso) {
  if (!routine || !routine.days.length) return null;
  const start = fromIso(routine.startDate || toIsoDate(new Date()));
  const target = fromIso(iso);
  const offset = Math.round((target - start) / 86400000);
  const index = ((offset % routine.days.length) + routine.days.length) % routine.days.length;
  return routine.days[index];
}
function getDayIndex(routine, day) {
  return routine && day ? routine.days.findIndex((item) => item.id === day.id) : -1;
}
function getRoutineLog(iso, routineId) {
  const dateLog = appData.logs[iso];
  if (!dateLog) return null;
  if (dateLog.routines) return dateLog.routines[routineId] || null;
  return dateLog.routineId === routineId ? dateLog : null;
}
function getWorkoutLog(iso, routineId, workoutId) {
  const routineLog = getRoutineLog(iso, routineId);
  return routineLog && routineLog.workouts ? routineLog.workouts[workoutId] || null : null;
}
function countCompleted(iso, day, routine) {
  if (!day || !routine) return { done: 0, total: 0, partial: 0 };
  let done = 0;
  let partial = 0;
  day.workouts.forEach((workout) => {
    const log = getWorkoutLog(iso, routine.id, workout.id);
    if (log) {
      done += 1;
      if (log.status === 'partial') partial += 1;
    }
  });
  return { done: done, total: day.workouts.length, partial: partial };
}
function ensureDateLog(iso, routine, day) {
  if (!appData.logs[iso] || typeof appData.logs[iso] !== 'object') {
    appData.logs[iso] = { routines: {} };
  }
  const dateLog = appData.logs[iso];
  if (!dateLog.routines) dateLog.routines = {};
  if (!dateLog.routines[routine.id]) {
    dateLog.routines[routine.id] = { dayId: day ? day.id : null, workouts: {} };
  }
  dateLog.routines[routine.id].dayId = day ? day.id : null;
  if (!dateLog.routines[routine.id].workouts) dateLog.routines[routine.id].workouts = {};
  return dateLog.routines[routine.id];
}

function setSyncStatus(status, kind) {
  const badge = $('sync-badge');
  if (!badge) return;
  badge.textContent = status;
  badge.className = 'sync-badge' + (kind ? ' sync-' + kind : '');
}
async function saveData() {
  setSyncStatus('Syncing…', 'busy');
  try {
    const response = await fetch('/api/data', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: appData })
    });
    if (response.status === 401) throw new Error('Your session expired. Please sign in again.');
    if (!response.ok) throw new Error('Google Drive sync failed (' + response.status + ').');
    const result = await response.json();
    setSyncStatus('Synced to Drive', 'ok');
    return result;
  } catch (error) {
    console.error('Drive save error:', error);
    setSyncStatus('Sync failed', 'error');
    showToast(error.message || 'Could not sync to Google Drive.', 'error');
    throw error;
  }
}
function showToast(message, type) {
  const toast = $('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.className = 'toast toast-' + (type || 'success');
  toast.classList.remove('hidden');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.add('hidden'), 3200);
}

function showView(viewName) {
  activeView = viewName;
  document.querySelectorAll('.tab-btn').forEach((button) => {
    button.classList.toggle('active', button.dataset.view === viewName);
  });
  document.querySelectorAll('.view-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === viewName + '-view');
  });
  if (viewName === 'calendar') renderCalendar();
  if (viewName === 'routines') renderRoutine();
  if (viewName === 'activity') renderActivity();
}

function renderAll() {
  renderDashboard();
  renderCalendar();
  renderRoutine();
  renderActivity();
}

function renderDashboard() {
  const routine = getRoutine();
  const today = toIsoDate(new Date());
  const title = $('dashboard-date');
  if (title) title.textContent = displayDate(today, { weekday: 'long', day: 'numeric', month: 'long' });

  const container = $('dashboard-content');
  if (!container) return;
  if (!routine) {
    container.innerHTML = '<div class="empty-state"><div class="empty-icon">＋</div><h2>Build your first routine</h2><p>Create a routine profile, then arrange its days and workouts.</p><button class="btn btn-primary" data-go-routines="true">Create routine</button></div>';
    return;
  }

  const day = getDayForDate(routine, today);
  const counts = countCompleted(today, day, routine);
  const percent = counts.total ? Math.round((counts.done / counts.total) * 100) : 0;
  const dayIndex = getDayIndex(routine, day) + 1;
  const workoutCards = day && day.workouts.length
    ? day.workouts.map((workout) => workoutCard(workout, today, true, routine.id)).join('')
    : '<div class="empty-day"><span class="rest-symbol">↗</span><div><strong>Open day</strong><p>No workouts are assigned to this day. Enjoy the recovery or add a workout in Routines.</p></div></div>';

  container.innerHTML =
    '<section class="welcome-row"><div><p class="eyebrow">YOUR TRAINING PLAN</p><h1>Today, in rhythm.</h1><p class="muted">Your routine advances by calendar day. Skipping a session never shifts the plan.</p></div><div class="date-chip"><span class="date-chip-dot"></span>' + escapeHtml(displayDate(today)) + '</div></section>' +
    '<section class="today-hero panel">' +
      '<div class="today-hero-main"><div class="hero-meta"><span class="tag tag-lime">TODAY’S DAY</span><span class="muted">' + escapeHtml(routine.name) + '</span></div>' +
      '<h2>' + escapeHtml(day ? day.name : 'No days configured') + '</h2><p class="hero-subtitle">' + (day && day.workouts.length ? day.workouts.length + ' workout' + (day.workouts.length === 1 ? '' : 's') + ' planned for Day ' + dayIndex : 'Add days and workouts to start your plan') + '</p>' +
      '<div class="progress-block"><div class="progress-caption"><span>' + counts.done + ' of ' + counts.total + ' workouts logged</span><strong>' + percent + '%</strong></div><div class="progress-track"><span style="width:' + percent + '%"></span></div></div></div>' +
      '<div class="hero-day-number"><span>DAY</span><strong>' + String(dayIndex).padStart(2, '0') + '</strong><small>OF ' + String(routine.days.length).padStart(2, '0') + '</small></div>' +
    '</section>' +
    '<div class="section-heading"><div><p class="eyebrow">TODAY’S WORKOUTS</p><h2>What’s on the plan</h2></div><button class="btn btn-subtle" data-go-routines="true">Configure routine ↗</button></div>' +
    '<div class="workout-grid">' + workoutCards + '</div>';
}

function workoutCard(workout, iso, canLog, routineId) {
  const activeRoutineId = routineId || selectedRoutineId;
  const log = activeRoutineId ? getWorkoutLog(iso, activeRoutineId, workout.id) : null;
  const count = workout.exercises.length;
  const sets = workout.exercises.reduce((sum, exercise) => sum + exercise.sets.length, 0);
  const exerciseList = workout.exercises.slice(0, 4).map((exercise) =>
    '<span class="exercise-preview">' + escapeHtml(exercise.name) + '<small>' + exercise.sets.length + ' sets</small></span>'
  ).join('');
  const more = count > 4 ? '<span class="exercise-more">+' + (count - 4) + ' more</span>' : '';
  const state = log ? (log.status === 'partial' ? '<span class="status-pill partial">Partial</span>' : '<span class="status-pill complete">Completed</span>') : '<span class="status-pill pending">Not logged</span>';
  const action = canLog
    ? '<button class="btn ' + (log ? 'btn-subtle' : 'btn-primary') + ' btn-block" data-log-workout="' + escapeHtml(workout.id) + '" data-log-routine="' + escapeHtml(activeRoutineId || '') + '" data-log-date="' + escapeHtml(iso) + '">' + (log ? 'View / update log' : 'Log workout') + '</button>'
    : '';
  return '<article class="workout-card panel"><div class="workout-card-top"><span class="workout-index">SESSION</span>' + state + '</div><h3>' + escapeHtml(workout.name) + '</h3><p class="muted">' + count + ' exercises <span class="dot-sep">·</span> ' + sets + ' total sets</p><div class="exercise-preview-list">' + (exerciseList || '<span class="muted">No exercises added yet</span>') + more + '</div>' + action + '</article>';
}

function renderCalendar() {
  const routine = getRoutine();
  const label = $('calendar-month-label');
  const grid = $('calendar-grid');
  if (!label || !grid) return;
  label.textContent = currentMonth.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
  const year = currentMonth.getFullYear();
  const month = currentMonth.getMonth();
  const firstWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  let html = '';
  for (let i = 0; i < firstWeekday; i++) html += '<div class="calendar-blank"></div>';

  for (let date = 1; date <= daysInMonth; date++) {
    const iso = year + '-' + String(month + 1).padStart(2, '0') + '-' + String(date).padStart(2, '0');
    const day = routine ? getDayForDate(routine, iso) : null;
    const counts = countCompleted(iso, day, routine);
    const today = iso === toIsoDate(new Date());
    const selected = iso === selectedCalendarISO;
    const complete = counts.total > 0 && counts.done === counts.total;
    const partial = counts.done > 0 && !complete;
    const dayNumber = day && routine ? routine.days.indexOf(day) + 1 : null;
    const statusClass = complete ? 'has-complete' : partial ? 'has-partial' : '';
    html += '<button class="calendar-cell ' + (today ? 'is-today' : '') + ' ' + (selected ? 'is-selected' : '') + ' ' + statusClass + '" data-calendar-date="' + iso + '">' +
      '<span class="calendar-date-number">' + date + '</span>' +
      (day ? '<span class="calendar-day-label">D' + dayNumber + '</span>' : '') +
      (counts.done ? '<span class="calendar-dot"></span>' : '') +
      '</button>';
  }
  grid.innerHTML = html;
  renderCalendarDetail();
}

function renderCalendarDetail() {
  const routine = getRoutine();
  const host = $('calendar-detail');
  if (!host) return;
  if (!routine) {
    host.innerHTML = '<div class="empty-state compact"><h3>No routine selected</h3><p>Create a routine to populate the calendar.</p></div>';
    return;
  }
  const day = getDayForDate(routine, selectedCalendarISO);
  if (!day) {
    host.innerHTML = '<div class="empty-state compact"><h3>No days configured</h3><p>Add days to this routine to begin the calendar cycle.</p></div>';
    return;
  }
  const index = getDayIndex(routine, day) + 1;
  const counts = countCompleted(selectedCalendarISO, day, routine);
  const cards = day.workouts.map((workout) => workoutCard(workout, selectedCalendarISO, true, routine.id)).join('');
  host.innerHTML =
    '<p class="eyebrow">' + (selectedCalendarISO === toIsoDate(new Date()) ? 'TODAY' : 'SELECTED DATE') + '</p>' +
    '<h2>' + escapeHtml(displayDate(selectedCalendarISO, { weekday: 'long', day: 'numeric', month: 'long' })) + '</h2>' +
    '<div class="calendar-day-summary"><span class="tag tag-lime">DAY ' + index + '</span><strong>' + escapeHtml(day.name) + '</strong><span class="muted">' + counts.done + '/' + counts.total + ' workouts logged</span></div>' +
    '<div class="calendar-workouts">' + (cards || '<div class="empty-day"><div><strong>Rest / recovery day</strong><p>No workouts assigned.</p></div></div>') + '</div>';
}

function renderRoutine() {
  const routine = getRoutine();
  const select = $('routine-select');
  const host = $('routine-tree');
  const header = $('routine-profile');
  const tools = $('routine-tools');
  if (!select || !host || !header || !tools) return;

  select.innerHTML = appData.routines.map((item) =>
    '<option value="' + escapeHtml(item.id) + '" ' + (item.id === selectedRoutineId ? 'selected' : '') + '>' + escapeHtml(item.name) + '</option>'
  ).join('');

  tools.innerHTML = routine
    ? (routineEditing
      ? '<button class="btn btn-subtle" data-action="cancel-edit">Cancel</button><button class="btn btn-primary" data-action="save-routine">Save routine</button>'
      : '<button class="btn btn-primary" data-action="edit-routine">Edit routine</button>')
    : '';

  if (!routine) {
    header.innerHTML = '<div><p class="eyebrow">ROUTINE PROFILE</p><h2>No routine yet</h2><p class="muted">Create a profile to build a repeatable training plan.</p></div>';
    host.innerHTML = '<div class="empty-state"><div class="empty-icon">＋</div><h3>Your routine starts here</h3><p>Keep routines as long-lived profiles. Edit the structure only when your plan changes.</p><button class="btn btn-primary" data-action="new-routine">Create routine</button></div>';
    return;
  }

  const todayDay = getDayForDate(routine, toIsoDate(new Date()));
  const startDate = routine.startDate || toIsoDate(new Date());
  header.innerHTML =
    '<div class="routine-profile-copy"><p class="eyebrow">ROUTINE PROFILE</p>' +
    (routineEditing
      ? '<input class="profile-name-input" type="text" data-edit-name="routine" value="' + escapeHtml(routine.name) + '" aria-label="Routine name">'
      : '<h2>' + escapeHtml(routine.name) + '</h2>') +
    '<p class="muted">' + routine.days.length + ' days in rotation <span class="dot-sep">·</span> Cycle starts ' + escapeHtml(displayDate(startDate)) + '</p></div>' +
    '<div class="routine-profile-side"><span class="default-label">' + (localStorage.getItem('cadence.defaultRoutineId') === routine.id ? '★ Default routine' : 'Routine profile') + '</span>' +
    (routineEditing
      ? '<label class="start-date-edit">Cycle starts<input type="date" data-edit-start value="' + escapeHtml(startDate) + '"></label>'
      : '<button class="btn btn-subtle btn-sm" data-action="make-default">' + (localStorage.getItem('cadence.defaultRoutineId') === routine.id ? 'Default selected' : 'Make default') + '</button>') +
    '</div>';

  if (!routine.days.length) {
    host.innerHTML = '<div class="empty-state compact"><h3>No days configured</h3><p>Add Day 1 to begin building the routine.</p>' + (routineEditing ? '<button class="btn btn-primary" data-action="add-day">+ Add day</button>' : '') + '</div>';
    return;
  }

  const todayIndex = getDayIndex(routine, todayDay);
  host.innerHTML = routine.days.map((day, dayIndex) => {
    const isCurrent = day.id === (todayDay && todayDay.id);
    const workoutMarkup = day.workouts.map((workout, workoutIndex) => {
      const exercises = workout.exercises.map((exercise, exerciseIndex) => {
        const rules = exercise.rules || defaultRules();
        const sets = exercise.sets.map((set, setIndex) =>
          routineEditing
            ? '<div class="set-edit"><span>S' + (setIndex + 1) + '</span><input type="number" min="1" max="999" value="' + Number(set.reps) + '" data-set-reps="' + escapeHtml(set.id) + '" data-exercise-id="' + escapeHtml(exercise.id) + '"><span>reps</span>' + reorderButtons('set', set.id, setIndex, exercise.sets.length, day.id, workout.id, exercise.id) + '<button class="icon-button danger" title="Remove set" data-action="remove-set" data-day-id="' + day.id + '" data-workout-id="' + workout.id + '" data-exercise-id="' + exercise.id + '" data-id="' + set.id + '">×</button></div>'
            : '<span class="set-static"><small>' + (setIndex + 1) + '</small>' + Number(set.reps) + '<em>reps</em></span>'
        ).join('');
        return '<div class="exercise-row"><div class="exercise-identity"><span class="exercise-ordinal">' + String(exerciseIndex + 1).padStart(2, '0') + '</span><div>' +
          (routineEditing
            ? '<input class="tree-name-input exercise-name-input" type="text" data-edit-name="exercise" data-day-id="' + day.id + '" data-workout-id="' + workout.id + '" data-exercise-id="' + exercise.id + '" value="' + escapeHtml(exercise.name) + '">'
            : '<strong>' + escapeHtml(exercise.name) + '</strong>') +
          '<small>Streak ' + Number(exercise.successStreak || 0) + '/' + Number(rules.successThreshold || 3) + '</small></div></div>' +
          '<div class="exercise-sets">' + (sets || '<span class="muted">No sets</span>') + '</div>' +
          (routineEditing ? '<div class="tree-actions">' + reorderButtons('exercise', exercise.id, exerciseIndex, workout.exercises.length, day.id, workout.id, exercise.id) +
            '<button class="btn btn-quiet btn-xs" data-action="add-set" data-day-id="' + day.id + '" data-workout-id="' + workout.id + '" data-exercise-id="' + exercise.id + '">+ Set</button>' +
            '<button class="icon-button" title="Progression rules" data-action="edit-rules" data-id="' + exercise.id + '">⚙</button>' +
            '<button class="icon-button danger" title="Remove exercise" data-action="remove-exercise" data-day-id="' + day.id + '" data-workout-id="' + workout.id + '" data-id="' + exercise.id + '">×</button></div>' : '') +
          '</div>';
      }).join('');

      return '<article class="tree-workout"><div class="tree-workout-head"><div class="tree-workout-title"><span class="tree-level workout-level">WORKOUT ' + (workoutIndex + 1) + '</span>' +
        (routineEditing
          ? '<input class="tree-name-input" type="text" data-edit-name="workout" data-day-id="' + day.id + '" data-workout-id="' + workout.id + '" value="' + escapeHtml(workout.name) + '">'
          : '<h4>' + escapeHtml(workout.name) + '</h4>') +
        '</div>' +
        (routineEditing ? '<div class="tree-actions">' + reorderButtons('workout', workout.id, workoutIndex, day.workouts.length, day.id, workout.id) +
          '<button class="btn btn-quiet btn-xs" data-action="add-exercise" data-day-id="' + day.id + '" data-workout-id="' + workout.id + '">+ Exercise</button>' +
          '<button class="icon-button danger" title="Remove workout" data-action="remove-workout" data-day-id="' + day.id + '" data-id="' + workout.id + '">×</button></div>' : '<span class="muted">' + workout.exercises.length + ' exercises</span>') +
        '</div><div class="exercise-list">' + (exercises || '<p class="muted no-exercises">No exercises in this workout.</p>') + '</div>' +
        (routineEditing ? '<button class="add-inline" data-action="add-exercise" data-day-id="' + day.id + '" data-workout-id="' + workout.id + '">＋ Add exercise</button>' : '') +
        '</article>';
    }).join('');

    return '<section class="tree-day panel ' + (isCurrent ? 'current-day' : '') + '"><header class="tree-day-head"><div class="tree-day-title"><span class="day-number">D' + (dayIndex + 1) + '</span><div>' +
      (routineEditing
        ? '<input class="tree-name-input day-name-input" type="text" data-edit-name="day" data-day-id="' + day.id + '" value="' + escapeHtml(day.name) + '">'
        : '<h3>' + escapeHtml(day.name) + '</h3>') +
      '<p class="muted">' + day.workouts.length + ' workout' + (day.workouts.length === 1 ? '' : 's') + '</p></div>' +
      (isCurrent ? '<span class="tag tag-lime current-tag">TODAY</span>' : '') + '</div>' +
      (routineEditing ? '<div class="tree-actions">' + reorderButtons('day', day.id, dayIndex, routine.days.length, day.id) +
        '<button class="btn btn-quiet btn-xs" data-action="add-workout" data-day-id="' + day.id + '">+ Workout</button>' +
        '<button class="icon-button danger" title="Remove day" data-action="remove-day" data-id="' + day.id + '">×</button></div>' : '') +
      '</header><div class="tree-workouts">' + (workoutMarkup || '<div class="empty-day compact-empty"><div><strong>Recovery / rest day</strong><p>Add one or more workouts to this day whenever you need them.</p></div></div>') + '</div>' +
      (routineEditing ? '<button class="add-inline" data-action="add-workout" data-day-id="' + day.id + '">＋ Add workout to ' + escapeHtml(day.name) + '</button>' : '') +
      '</section>';
  }).join('') + (routineEditing ? '<button class="btn btn-outline add-day-button" data-action="add-day">＋ Add day to routine</button><button class="btn btn-danger-outline delete-routine-button" data-action="delete-routine">Delete routine profile</button>' : '');

  if (routineEditing) {
    document.querySelectorAll('[data-edit-name="routine"]').forEach((input) => {
      input.addEventListener('input', () => { routine.name = input.value; });
    });
  }
}

function reorderButtons(type, id, index, length, dayId, workoutId, exerciseId) {
  return '<button class="icon-button" title="Move up" data-action="move" data-type="' + type + '" data-id="' + id + '" data-day-id="' + (dayId || '') + '" data-workout-id="' + (workoutId || '') + '" data-exercise-id="' + (exerciseId || '') + '" data-direction="-1" ' + (index === 0 ? 'disabled' : '') + '>↑</button>' +
    '<button class="icon-button" title="Move down" data-action="move" data-type="' + type + '" data-id="' + id + '" data-day-id="' + (dayId || '') + '" data-workout-id="' + (workoutId || '') + '" data-exercise-id="' + (exerciseId || '') + '" data-direction="1" ' + (index === length - 1 ? 'disabled' : '') + '>↓</button>';
}

function renderActivity() {
  const host = $('activity-list');
  if (!host) return;
  const entries = [];
  Object.entries(appData.logs || {}).forEach(([iso, dateLog]) => {
    if (!dateLog || typeof dateLog !== 'object') return;
    const routineLogs = dateLog.routines || (dateLog.routineId ? { [dateLog.routineId]: dateLog } : {});
    Object.entries(routineLogs).forEach(([routineId, routineLog]) => {
      const routine = appData.routines.find((item) => item.id === routineId) || null;
      Object.entries((routineLog && routineLog.workouts) || {}).forEach(([workoutId, log]) => {
        const workout = findWorkout(routine, workoutId);
        entries.push({
          iso: iso,
          workoutName: workout ? workout.name : 'Workout',
          routineName: routine ? routine.name : 'Routine',
          status: log.status || 'complete',
          notes: log.notes || '',
          completedAt: log.completedAt || iso
        });
      });
    });
  });
  entries.sort((a, b) => (b.iso + String(b.completedAt)).localeCompare(a.iso + String(a.completedAt)));
  if (!entries.length) {
    host.innerHTML = '<div class="empty-state"><div class="empty-icon">⌁</div><h2>No activity yet</h2><p>Logged workouts will appear here with their date, status, and notes.</p></div>';
    return;
  }
  host.innerHTML = '<div class="activity-summary"><div><p class="eyebrow">TRAINING HISTORY</p><h2>' + entries.length + ' logged workout' + (entries.length === 1 ? '' : 's') + '</h2></div><span class="muted">Most recent first</span></div>' +
    entries.map((entry) => '<article class="activity-row panel"><div class="activity-date"><strong>' + escapeHtml(fromIso(entry.iso).getDate()) + '</strong><span>' + escapeHtml(fromIso(entry.iso).toLocaleDateString('en-IN', { month: 'short' })) + '</span></div><div class="activity-copy"><h3>' + escapeHtml(entry.workoutName) + '</h3><p class="muted">' + escapeHtml(entry.routineName) + ' <span class="dot-sep">·</span> ' + escapeHtml(displayDate(entry.iso, { weekday: 'long', year: 'numeric' })) + '</p>' + (entry.notes ? '<p class="activity-note">' + escapeHtml(entry.notes) + '</p>' : '') + '</div><span class="status-pill ' + (entry.status === 'partial' ? 'partial' : 'complete') + '">' + (entry.status === 'partial' ? 'Partial' : 'Completed') + '</span></article>').join('');
}

function beginEdit() {
  const routine = getRoutine();
  if (!routine || routineEditing) return;
  routineBackup = clone(routine);
  routineEditing = true;
  renderRoutine();
}
function cancelEdit() {
  const routine = getRoutine();
  if (!routineEditing) return;
  if (routineBackup) {
    const index = appData.routines.findIndex((item) => item.id === routine.id);
    appData.routines[index] = routineBackup;
  } else {
    appData.routines = appData.routines.filter((item) => item.id !== routine.id);
    selectedRoutineId = appData.routines[0] ? appData.routines[0].id : null;
    appData.activeRoutineId = selectedRoutineId;
    if (selectedRoutineId) localStorage.setItem('cadence.defaultRoutineId', selectedRoutineId);
    else localStorage.removeItem('cadence.defaultRoutineId');
  }
  routineEditing = false;
  routineBackup = null;
  renderAll();
}
async function saveRoutine() {
  if (!routineEditing) return;
  const routine = getRoutine();
  if (!routine) return;
  routine.name = routine.name.trim() || 'Untitled routine';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(routine.startDate || '') ||
      Number.isNaN(fromIso(routine.startDate).getTime()) ||
      toIsoDate(fromIso(routine.startDate)) !== routine.startDate) {
    showToast('Choose a valid cycle start date before saving.', 'error');
    return;
  }
  routine.days.forEach((day, index) => {
    day.name = day.name.trim() || 'Day ' + (index + 1);
    day.workouts.forEach((workout) => {
      workout.name = workout.name.trim() || 'Workout';
      workout.exercises.forEach((exercise) => {
        exercise.name = exercise.name.trim() || 'Exercise';
        exercise.sets.forEach((set) => { set.reps = Math.max(1, Number(set.reps || 1)); });
      });
    });
  });
  try {
    await saveData();
    routineEditing = false;
    routineBackup = null;
    renderAll();
    showToast('Routine saved to Google Drive.');
  } catch (_) {
    // Keep edit mode active so the user can retry without losing the draft.
  }
}
function setDefaultRoutine() {
  if (!getRoutine()) return;
  localStorage.setItem('cadence.defaultRoutineId', selectedRoutineId);
  appData.activeRoutineId = selectedRoutineId;
  renderAll();
  showToast('Default routine remembered in this browser.');
}
function switchRoutine(nextId) {
  if (routineEditing) {
    if (!confirm('Discard unsaved routine changes and switch profiles?')) {
      renderRoutine();
      return;
    }
    cancelEdit();
  }
  selectedRoutineId = nextId;
  appData.activeRoutineId = nextId;
  localStorage.setItem('cadence.defaultRoutineId', nextId);
  renderAll();
}

function addNewRoutine() {
  const name = prompt('Name this routine profile:', 'My routine');
  if (!name || !name.trim()) return;
  if (routineEditing) {
    if (!confirm('Discard the unsaved edits to the current routine before creating another profile?')) return;
    cancelEdit();
  }
  const routine = { id: uid('routine'), name: name.trim(), startDate: toIsoDate(new Date()), days: [{ id: uid('day'), name: 'Day 1', workouts: [] }] };
  appData.routines.push(routine);
  selectedRoutineId = routine.id;
  appData.activeRoutineId = routine.id;
  routineBackup = null;
  routineEditing = true;
  renderRoutine();
}
function handleTreeAction(button) {
  const routine = getRoutine();
  const action = button.dataset.action;
  const day = routine && routine.days.find((item) => item.id === button.dataset.dayId);
  const workout = day && day.workouts.find((item) => item.id === button.dataset.workoutId);
  const exercise = workout && workout.exercises.find((item) => item.id === button.dataset.exerciseId);

  if (action === 'edit-routine') return beginEdit();
  if (action === 'cancel-edit') return cancelEdit();
  if (action === 'save-routine') return saveRoutine();
  if (action === 'new-routine') return addNewRoutine();
  if (action === 'make-default') return setDefaultRoutine();
  if (!routine || !routineEditing) return;

  if (action === 'add-day') {
    routine.days.push({ id: uid('day'), name: 'Day ' + (routine.days.length + 1), workouts: [] });
  } else if (action === 'add-workout' && day) {
    const name = prompt('Workout name:', 'New workout');
    if (!name || !name.trim()) return;
    day.workouts.push({ id: uid('workout'), name: name.trim(), exercises: [] });
  } else if (action === 'add-exercise' && workout) {
    const name = prompt('Exercise name:', 'New exercise');
    if (!name || !name.trim()) return;
    workout.exercises.push({ id: uid('exercise'), name: name.trim(), successStreak: 0, rules: defaultRules(), sets: [{ id: uid('set'), reps: 10 }, { id: uid('set'), reps: 10 }, { id: uid('set'), reps: 10 }] });
  } else if (action === 'add-set' && exercise) {
    const last = exercise.sets[exercise.sets.length - 1];
    exercise.sets.push({ id: uid('set'), reps: last ? last.reps : 10 });
  } else if (action === 'remove-set' && exercise) {
    exercise.sets = exercise.sets.filter((item) => item.id !== button.dataset.id);
  } else if (action === 'remove-day') {
    if (!confirm('Remove this day and all its workouts?')) return;
    routine.days = routine.days.filter((item) => item.id !== button.dataset.id);
  } else if (action === 'remove-workout' && day) {
    if (!confirm('Remove this workout?')) return;
    day.workouts = day.workouts.filter((item) => item.id !== button.dataset.id);
  } else if (action === 'remove-exercise' && workout) {
    workout.exercises = workout.exercises.filter((item) => item.id !== button.dataset.id);
  } else if (action === 'delete-routine') {
    if (!confirm('Delete this routine profile and its structure? Existing activity history will remain.')) return;
    appData.routines = appData.routines.filter((item) => item.id !== routine.id);
    selectedRoutineId = appData.routines[0] ? appData.routines[0].id : null;
    appData.activeRoutineId = selectedRoutineId;
    routineEditing = false;
    routineBackup = null;
    saveData().then(renderAll).catch(() => renderAll());
    return;
  } else if (action === 'move') {
    const type = button.dataset.type;
    const id = button.dataset.id;
    const direction = Number(button.dataset.direction);
    let list = null;
    if (type === 'day') list = routine.days;
    if (type === 'workout' && day) list = day.workouts;
    if (type === 'exercise' && workout) list = workout.exercises;
    if (type === 'set' && exercise) list = exercise.sets;
    if (list) moveItem(list, id, direction);
  } else if (action === 'edit-rules') {
    openRulesModal(button.dataset.id);
    return;
  }
  renderRoutine();
}

function openRulesModal(exerciseId) {
  const exercise = findExercise(exerciseId);
  if (!exercise) return;
  const rules = Object.assign(defaultRules(), exercise.rules || {});
  $('rules-exercise-id').value = exerciseId;
  $('rules-modal-title').textContent = 'Progression rules · ' + exercise.name;
  $('rule-threshold').value = rules.successThreshold;
  $('rule-inc-sets').value = rules.incSets;
  $('rule-inc-reps').value = rules.incReps;
  $('rule-dec-sets').value = rules.decSets;
  $('rule-dec-reps').value = rules.decReps;
  $('rules-modal').classList.remove('hidden');
}
function closeRulesModal() { $('rules-modal').classList.add('hidden'); }

function applyProgressionRules(workout, statuses) {
  const changes = [];
  workout.exercises.forEach((exercise) => {
    const status = statuses[exercise.id];
    const rules = Object.assign(defaultRules(), exercise.rules || {});
    if (!status) return;
    if (status === 'full') {
      exercise.successStreak = Number(exercise.successStreak || 0) + 1;
      if (exercise.successStreak >= rules.successThreshold) {
        exercise.successStreak = 0;
        exercise.sets.forEach((set) => { set.reps += Number(rules.incReps || 0); });
        if (rules.incSets > 0) {
          const base = exercise.sets.length ? exercise.sets[exercise.sets.length - 1].reps : 10;
          for (let i = 0; i < rules.incSets; i++) exercise.sets.push({ id: uid('set'), reps: base });
        }
        changes.push(exercise.name + ' levelled up');
      }
    } else if (status === 'partial') {
      exercise.successStreak = 0;
      const remove = Math.min(Number(rules.decSets || 0), Math.max(0, exercise.sets.length - 1));
      if (remove) exercise.sets.splice(-remove, remove);
      exercise.sets.forEach((set) => { set.reps = Math.max(1, set.reps - Number(rules.decReps || 0)); });
      changes.push(exercise.name + ' adjusted down');
    }
  });
  return changes;
}

function openWorkoutLog(workoutId, iso, routineId) {
  const routine = appData.routines.find((item) => item.id === (routineId || selectedRoutineId)) || getRoutine();
  const workout = findWorkout(routine, workoutId);
  const day = getDayForDate(routine, iso);
  if (!routine || !workout) return;
  loggingContext = { routineId: routine.id, dayId: day ? day.id : null, workoutId: workoutId, iso: iso };
  const existing = getWorkoutLog(iso, routine.id, workoutId);
  $('workout-log-title').textContent = workout.name;
  $('workout-log-subtitle').textContent = displayDate(iso, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) + ' · ' + (day ? day.name : routine.name);
  $('workout-log-exercises').innerHTML = workout.exercises.length
    ? workout.exercises.map((exercise) => {
        const previous = existing && existing.exerciseStatuses ? existing.exerciseStatuses[exercise.id] : 'full';
        return '<label class="log-exercise"><span><strong>' + escapeHtml(exercise.name) + '</strong><small>' + exercise.sets.length + ' sets · ' + exercise.sets.map((set) => set.reps).join(' / ') + ' reps</small></span><select data-log-status="' + escapeHtml(exercise.id) + '"><option value="full" ' + (previous !== 'partial' ? 'selected' : '') + '>Completed</option><option value="partial" ' + (previous === 'partial' ? 'selected' : '') + '>Partial</option></select></label>';
      }).join('')
    : '<p class="muted">This workout has no exercises configured yet.</p>';
  $('workout-log-notes').value = existing ? existing.notes || '' : '';
  $('workout-log-save').textContent = existing ? 'Update workout log' : 'Save workout log';
  $('workout-log-modal').classList.remove('hidden');
}
async function submitWorkoutLog(event) {
  event.preventDefault();
  if (!loggingContext) return;
  const routine = appData.routines.find((item) => item.id === loggingContext.routineId);
  const workout = findWorkout(routine, loggingContext.workoutId);
  if (!routine || !workout) return;
  const previous = getWorkoutLog(loggingContext.iso, routine.id, loggingContext.workoutId);
  if (previous && !confirm('This workout already has a log. Update it without applying progression a second time?')) return;

  const statuses = {};
  let hasPartial = false;
  document.querySelectorAll('[data-log-status]').forEach((select) => {
    statuses[select.dataset.logStatus] = select.value;
    if (select.value === 'partial') hasPartial = true;
  });
  const entry = ensureDateLog(loggingContext.iso, routine, getDayForDate(routine, loggingContext.iso));
  entry.workouts[loggingContext.workoutId] = {
    status: hasPartial ? 'partial' : 'complete',
    exerciseStatuses: statuses,
    notes: $('workout-log-notes').value.trim(),
    completedAt: new Date().toISOString()
  };
  const progression = previous ? [] : applyProgressionRules(workout, statuses);
  $('workout-log-modal').classList.add('hidden');
  loggingContext = null;
  try {
    await saveData();
    renderAll();
    if (progression.length) showToast('Workout logged. ' + progression.join(' · '), 'success');
    else showToast('Workout logged and synced to Drive.');
  } catch (_) {
    renderAll();
  }
}

async function init() {
  try {
    const meResponse = await fetch('/api/me', { credentials: 'same-origin', cache: 'no-store' });
    const me = await meResponse.json();
    if (!me.authenticated) {
      $('auth-screen').classList.remove('hidden');
      $('app-shell').classList.add('hidden');
      return;
    }
    $('auth-screen').classList.add('hidden');
    $('app-shell').classList.remove('hidden');
    if (me.user && me.user.picture) $('user-avatar').src = me.user.picture;
    if (me.user && me.user.name) $('user-name').textContent = me.user.name;

    setSyncStatus('Loading Drive…', 'busy');
    const response = await fetch('/api/data', { credentials: 'same-origin', cache: 'no-store' });
    if (response.status === 401) {
      $('auth-screen').classList.remove('hidden');
      $('app-shell').classList.add('hidden');
      return;
    }
    if (!response.ok) throw new Error('Could not load Google Drive data (' + response.status + ').');
    const payload = await response.json();
    const result = normalizeData(payload.data || {});
    appData = result.data;

    const savedDefault = localStorage.getItem('cadence.defaultRoutineId');
    selectedRoutineId = appData.routines.some((item) => item.id === savedDefault)
      ? savedDefault
      : appData.routines.some((item) => item.id === appData.activeRoutineId)
        ? appData.activeRoutineId
        : (appData.routines[0] ? appData.routines[0].id : null);
    if (selectedRoutineId) {
      appData.activeRoutineId = selectedRoutineId;
      localStorage.setItem('cadence.defaultRoutineId', selectedRoutineId);
    }
    if (result.migrated) await saveData();
    setSyncStatus('Synced to Drive', 'ok');
    renderAll();
    showView('dashboard');
  } catch (error) {
    console.error('Cadence initialization failed:', error);
    $('auth-screen').classList.add('hidden');
    $('app-shell').classList.remove('hidden');
    setSyncStatus('Load failed', 'error');
    $('dashboard-content').innerHTML = '<div class="empty-state"><h2>Could not load Cadence</h2><p>' + escapeHtml(error.message) + '</p><button class="btn btn-primary" id="retry-load">Retry</button></div>';
  }
}

// Navigation and event delegation.
document.querySelectorAll('.tab-btn').forEach((button) => {
  button.addEventListener('click', () => showView(button.dataset.view));
});
document.addEventListener('click', (event) => {
  const tabAction = event.target.closest('[data-go-routines]');
  if (tabAction) { showView('routines'); return; }
  const logButton = event.target.closest('[data-log-workout]');
  if (logButton) { openWorkoutLog(logButton.dataset.logWorkout, logButton.dataset.logDate, logButton.dataset.logRoutine); return; }
  const calendarButton = event.target.closest('[data-calendar-date]');
  if (calendarButton) {
    selectedCalendarISO = calendarButton.dataset.calendarDate;
    renderCalendar();
    return;
  }
  const actionButton = event.target.closest('[data-action]');
  if (actionButton) { handleTreeAction(actionButton); return; }
  if (event.target.id === 'retry-load') init();
});
document.addEventListener('change', (event) => {
  if (event.target.id === 'routine-select') {
    switchRoutine(event.target.value);
  }
});
document.addEventListener('input', (event) => {
  const input = event.target;
  if (input.dataset.editName) {
    const routine = getRoutine();
    if (!routine) return;
    const type = input.dataset.editName;
    if (type === 'routine') routine.name = input.value;
    if (type === 'day') {
      const day = routine.days.find((item) => item.id === input.dataset.dayId);
      if (day) day.name = input.value;
    }
    if (type === 'workout') {
      const day = routine.days.find((item) => item.id === input.dataset.dayId);
      const workout = day && day.workouts.find((item) => item.id === input.dataset.workoutId);
      if (workout) workout.name = input.value;
    }
    if (type === 'exercise') {
      const workout = findWorkout(routine, input.dataset.workoutId);
      const exercise = workout && workout.exercises.find((item) => item.id === input.dataset.exerciseId);
      if (exercise) exercise.name = input.value;
    }
  }
  if (input.dataset.setReps) {
    const exercise = findExercise(input.dataset.exerciseId);
    const set = exercise && exercise.sets.find((item) => item.id === input.dataset.setReps);
    if (set) set.reps = Math.max(1, Number(input.value || 1));
  }
  if (input.hasAttribute('data-edit-start')) {
    const routine = getRoutine();
    if (routine) routine.startDate = input.value;
  }
});
document.addEventListener('change', (event) => {
  if (event.target && event.target.hasAttribute('data-edit-start')) {
    const routine = getRoutine();
    if (routine) routine.startDate = event.target.value;
  }
});
$('add-routine-button').addEventListener('click', addNewRoutine);
$('calendar-prev').addEventListener('click', () => {
  currentMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 1, 1);
  renderCalendar();
});
$('calendar-next').addEventListener('click', () => {
  currentMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 1);
  renderCalendar();
});
$('workout-log-form').addEventListener('submit', submitWorkoutLog);
$('close-workout-log').addEventListener('click', () => {
  $('workout-log-modal').classList.add('hidden');
  loggingContext = null;
});
$('close-rules-modal').addEventListener('click', closeRulesModal);
$('rules-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const exercise = findExercise($('rules-exercise-id').value);
  if (!exercise) return;
  exercise.rules = {
    successThreshold: Number($('rule-threshold').value),
    incSets: Number($('rule-inc-sets').value),
    incReps: Number($('rule-inc-reps').value),
    decSets: Number($('rule-dec-sets').value),
    decReps: Number($('rule-dec-reps').value)
  };
  closeRulesModal();
  renderRoutine();
});
$('logout-btn').addEventListener('click', async () => {
  try { await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }); }
  finally { location.reload(); }
});
init();
