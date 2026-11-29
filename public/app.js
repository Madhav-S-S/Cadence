/* Cadence — reusable workout library, routine planner, and shared exercise progression. */
let appData = null;
let selectedRoutineId = null;
let selectedCalendarISO = toIsoDate(new Date());
let currentMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
let planEditing = false;
let planBackup = null;
let workoutDraft = null;
let workoutProfilesDraft = null;
let workoutDraftOriginalId = null;
let workoutCommitBackup = null;
let loggingContext = null;
let dialogSubmit = null;
let activeView = 'dashboard';
let saveQueue = Promise.resolve();

const $ = (id) => document.getElementById(id);
const uid = (prefix) => prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
function toIsoDate(date) {
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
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
function normalizeExerciseKey(name) {
  return String(name || '').trim().toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'unnamed-exercise';
}
function defaultRules() {
  return { successThreshold: 2, incReps: 5, partialThreshold: 2, decReps: 5 };
}
function defaultExerciseProfile(name) {
  return {
    name: String(name || 'Exercise').trim(),
    rules: defaultRules(),
    progress: { successStreak: 0, partialStreak: 0, totalFull: 0, totalPartial: 0, lastOutcome: null }
  };
}
function validIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const date = fromIso(value);
  return !Number.isNaN(date.getTime()) && toIsoDate(date) === value;
}

function normalizeData(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  data.routines = Array.isArray(data.routines) ? data.routines : [];
  data.workouts = Array.isArray(data.workouts) ? data.workouts : [];
  data.exerciseProfiles = data.exerciseProfiles && typeof data.exerciseProfiles === 'object' ? data.exerciseProfiles : {};
  data.logs = data.logs && typeof data.logs === 'object' ? data.logs : {};
  const priorSchemaVersion = Number(data.schemaVersion || 1);
  let migrated = priorSchemaVersion < 5;
  const workoutMap = new Map(data.workouts.filter(Boolean).map((workout) => [workout.id, workout]));

  data.routines.forEach((routine) => {
    routine.id = routine.id || uid('routine');
    routine.name = routine.name || 'Untitled plan';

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

    routine.days = routine.days.map((day, index) => {
      const workoutIds = [];
      (Array.isArray(day.workouts) ? day.workouts : []).forEach((item) => {
        if (typeof item === 'string') {
          if (workoutMap.has(item) && !workoutIds.includes(item)) workoutIds.push(item);
          return;
        }
        if (!item || typeof item !== 'object') return;
        item.id = item.id || uid('workout');
        if (!workoutMap.has(item.id)) {
          workoutMap.set(item.id, item);
          data.workouts.push(item);
        }
        if (!workoutIds.includes(item.id)) workoutIds.push(item.id);
      });
      return { id: day.id || uid('day'), name: day.name || 'Day ' + (index + 1), workouts: workoutIds };
    });

    if (!validIsoDate(routine.startDate)) {
      routine.startDate = toIsoDate(new Date());
      migrated = true;
    }
    delete routine.workouts;
    delete routine.schedule;
  });

  // The library is now the single source of truth for workout definitions.
  data.workouts = Array.from(workoutMap.values());
  const exerciseIdsByWorkout = new Map();
  data.workouts.forEach((workout) => {
    workout.id = workout.id || uid('workout');
    workout.name = workout.name || 'Untitled workout';
    workout.description = workout.description || '';
    workout.exercises = Array.isArray(workout.exercises) ? workout.exercises : [];
    exerciseIdsByWorkout.set(workout.id, new Map());
    workout.exercises.forEach((exercise) => {
      exercise.id = exercise.id || uid('exercise');
      exercise.name = exercise.name || 'Exercise';
      if (!exercise.exerciseKey) {
        exercise.exerciseKey = normalizeExerciseKey(exercise.name);
        migrated = true;
      }
      exercise.sets = Array.isArray(exercise.sets) ? exercise.sets : [];
      exercise.sets.forEach((set) => {
        set.id = set.id || uid('set');
        set.reps = Math.max(1, Number(set.reps || 10));
      });
      exerciseIdsByWorkout.get(workout.id).set(exercise.id, exercise.exerciseKey);

      if (!data.exerciseProfiles[exercise.exerciseKey]) {
        const profile = defaultExerciseProfile(exercise.name);
        migrated = true;
        if (exercise.rules) profile.rules = Object.assign(defaultRules(), exercise.rules);
        profile.progress.successStreak = Number(exercise.successStreak || 0);
        data.exerciseProfiles[exercise.exerciseKey] = profile;
      } else {
        const profile = data.exerciseProfiles[exercise.exerciseKey];
        profile.name = profile.name || exercise.name;
        profile.rules = Object.assign(defaultRules(), profile.rules || {});
        delete profile.rules.incSets;
        delete profile.rules.decSets;
        if (priorSchemaVersion < 5) {
          if (Number(profile.rules.successThreshold) === 3) profile.rules.successThreshold = 2;
          if (Number(profile.rules.incReps) === 2) profile.rules.incReps = 5;
          if (Number(profile.rules.decReps) === 2) profile.rules.decReps = 5;
          migrated = true;
        }
        profile.rules.successThreshold = Math.max(1, Number(profile.rules.successThreshold || 2));
        profile.rules.partialThreshold = Math.max(1, Number(profile.rules.partialThreshold || 2));
        profile.rules.incReps = Math.max(0, Number(profile.rules.incReps ?? 5));
        profile.rules.decReps = Math.max(0, Number(profile.rules.decReps ?? 5));
        profile.progress = Object.assign({ successStreak: 0, partialStreak: 0, totalFull: 0, totalPartial: 0, lastOutcome: null }, profile.progress || {});
      }
      const sharedProfile = data.exerciseProfiles[exercise.exerciseKey];
      sharedProfile.rules = Object.assign(defaultRules(), sharedProfile.rules || {});
      if (priorSchemaVersion < 5) {
        if (Number(sharedProfile.rules.successThreshold) === 3) sharedProfile.rules.successThreshold = 2;
        if (Number(sharedProfile.rules.incReps) === 2) sharedProfile.rules.incReps = 5;
        if (Number(sharedProfile.rules.decReps) === 2) sharedProfile.rules.decReps = 5;
        migrated = true;
      }
      delete sharedProfile.rules.incSets;
      delete sharedProfile.rules.decSets;
      sharedProfile.rules.successThreshold = Math.max(1, Math.min(50, Number(sharedProfile.rules.successThreshold || 2)));
      sharedProfile.rules.partialThreshold = Math.max(1, Math.min(50, Number(sharedProfile.rules.partialThreshold || 2)));
      sharedProfile.rules.incReps = Math.max(0, Math.min(50, Number(sharedProfile.rules.incReps ?? 5)));
      sharedProfile.rules.decReps = Math.max(0, Math.min(50, Number(sharedProfile.rules.decReps ?? 5)));
      sharedProfile.progress = Object.assign({ successStreak: 0, partialStreak: 0, totalFull: 0, totalPartial: 0, lastOutcome: null }, sharedProfile.progress || {});
      delete exercise.rules;
      delete exercise.successStreak;
    });
  });

  Object.entries(data.logs).forEach(([iso, entry]) => {
    if (!entry || typeof entry !== 'object') return;
    if (!entry.routines) {
      let routineId = entry.routineId || (data.routines[0] && data.routines[0].id) || 'legacy';
      let dayId = entry.dayId || null;
      let workouts = entry.workouts && typeof entry.workouts === 'object' ? entry.workouts : null;
      if (entry.workoutId) {
        const owner = data.routines.find((routine) => routine.days.some((day) => day.workouts.includes(entry.workoutId)));
        const day = owner && owner.days.find((item) => item.workouts.includes(entry.workoutId));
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
        entry = data.logs[iso];
      }
      migrated = true;
    }
    const routineLogs = entry.routines || {};
    Object.values(routineLogs).forEach((routineLog) => {
      Object.entries(routineLog.workouts || {}).forEach(([workoutId, log]) => {
        const idMap = exerciseIdsByWorkout.get(workoutId);
        if (!idMap || !log || !log.exerciseStatuses) return;
        const converted = {};
        Object.entries(log.exerciseStatuses).forEach(([oldId, status]) => {
          converted[idMap.get(oldId) || oldId] = status;
        });
        log.exerciseStatuses = converted;
      });
    });
  });

  data.activeRoutineId = data.activeRoutineId || (data.routines[0] && data.routines[0].id) || null;
  data.schemaVersion = 5;
  return { data: data, migrated: migrated };
}

function getRoutine() {
  return appData && appData.routines.find((routine) => routine.id === selectedRoutineId) || null;
}
function getWorkout(workoutId) {
  return appData && appData.workouts.find((workout) => workout.id === workoutId) || null;
}
function findWorkout(routine, workoutId) {
  if (!routine || !routine.days.some((day) => day.workouts.includes(workoutId))) return null;
  return getWorkout(workoutId);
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
  let done = 0, partial = 0;
  day.workouts.forEach((workoutId) => {
    const log = getWorkoutLog(iso, routine.id, workoutId);
    if (log) { done += 1; if (log.status === 'partial') partial += 1; }
  });
  return { done: done, total: day.workouts.length, partial: partial };
}
function ensureDateLog(iso, routine, day) {
  if (!appData.logs[iso] || typeof appData.logs[iso] !== 'object') appData.logs[iso] = { routines: {} };
  const dateLog = appData.logs[iso];
  if (!dateLog.routines) dateLog.routines = {};
  if (!dateLog.routines[routine.id]) dateLog.routines[routine.id] = { dayId: day ? day.id : null, workouts: {} };
  dateLog.routines[routine.id].dayId = day ? day.id : null;
  if (!dateLog.routines[routine.id].workouts) dateLog.routines[routine.id].workouts = {};
  return dateLog.routines[routine.id];
}

function setSyncStatus(status, kind) {
  const badge = $('sync-badge');
  if (badge) { badge.textContent = status; badge.className = 'sync-badge' + (kind ? ' sync-' + kind : ''); }
}
function saveData() {
  // Capture each version at call time and serialize writes. If the user makes
  // another change while a Drive request is running, the newer snapshot is
  // queued after it rather than being lost behind a shared in-flight promise.
  const body = JSON.stringify({ data: appData });
  const operation = saveQueue.catch(() => null).then(async () => {
    setSyncStatus('Syncing…', 'busy');
    try {
      const response = await fetch('/api/data', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' }, body: body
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
  });
  saveQueue = operation;
  return operation;
}
function showToast(message, type) {
  const toast = $('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.className = 'toast toast-' + (type || 'success');
  toast.classList.remove('hidden');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.add('hidden'), 3400);
}
function showView(viewName) {
  activeView = viewName;
  document.querySelectorAll('.tab-btn').forEach((button) => button.classList.toggle('active', button.dataset.view === viewName));
  document.querySelectorAll('.view-panel').forEach((panel) => panel.classList.toggle('active', panel.id === viewName + '-view'));
  if (viewName === 'calendar') renderCalendar();
  if (viewName === 'plan') renderPlan();
  if (viewName === 'workouts') renderWorkouts();
  if (viewName === 'activity') renderActivity();
}
function renderAll() {
  renderDashboard();
  renderCalendar();
  renderPlan();
  renderWorkouts();
  renderActivity();
}

function workoutCard(workout, iso, routineId) {
  const log = getWorkoutLog(iso, routineId, workout.id);
  const exerciseList = workout.exercises.slice(0, 4).map((exercise) =>
    '<span class="exercise-preview">' + escapeHtml(exercise.name) + '<small>' + exercise.sets.length + ' sets</small></span>'
  ).join('');
  const setCount = workout.exercises.reduce((total, exercise) => total + exercise.sets.length, 0);
  const state = log ? (log.status === 'partial' ? '<span class="status-pill partial">Partial</span>' : '<span class="status-pill complete">Completed</span>') : '<span class="status-pill pending">Not logged</span>';
  return '<article class="workout-card panel"><div class="workout-card-top"><span class="workout-index">SESSION</span>' + state + '</div><h3>' + escapeHtml(workout.name) + '</h3><p class="muted">' + workout.exercises.length + ' exercises <span class="dot-sep">·</span> ' + setCount + ' sets</p><div class="exercise-preview-list">' + (exerciseList || '<span class="muted">No exercises configured</span>') + '</div><button class="btn ' + (log ? 'btn-subtle' : 'btn-primary') + ' btn-block" data-log-workout="' + escapeHtml(workout.id) + '" data-log-routine="' + escapeHtml(routineId) + '" data-log-date="' + escapeHtml(iso) + '">' + (log ? 'View / update log' : 'Log workout') + '</button></article>';
}

function renderDashboard() {
  const routine = getRoutine();
  const today = toIsoDate(new Date());
  if ($('dashboard-date')) $('dashboard-date').textContent = displayDate(today, { weekday: 'long', day: 'numeric', month: 'long' });
  const host = $('dashboard-content');
  if (!host) return;
  if (!routine) {
    host.innerHTML = '<div class="empty-state"><div class="empty-icon">＋</div><h2>Create your first plan</h2><p>Build reusable workouts in Workouts, then arrange them into a Plan.</p><button class="btn btn-primary" data-go-view="workouts">Create a workout</button></div>';
    return;
  }
  const day = getDayForDate(routine, today);
  const stats = countCompleted(today, day, routine);
  const percent = stats.total ? Math.round(stats.done / stats.total * 100) : 0;
  const dayIndex = Math.max(0, getDayIndex(routine, day)) + 1;
  const cards = day && day.workouts.length ? day.workouts.map((id) => getWorkout(id)).filter(Boolean).map((workout) => workoutCard(workout, today, routine.id)).join('') :
    '<div class="empty-day"><span class="rest-symbol">↗</span><div><strong>Recovery / open day</strong><p>No workouts assigned. Add a saved workout in Plan whenever needed.</p></div></div>';
  host.innerHTML =
    '<section class="welcome-row"><div><p class="eyebrow">YOUR TRAINING PLAN</p><h1>Today, in rhythm.</h1><p class="muted">Your plan follows the calendar. Skipping a day never shifts the cycle.</p></div><div class="date-chip"><span class="date-chip-dot"></span>' + escapeHtml(displayDate(today)) + '</div></section>' +
    '<section class="today-hero panel"><div class="today-hero-main"><div class="hero-meta"><span class="tag tag-lime">TODAY’S DAY</span><span class="muted">' + escapeHtml(routine.name) + '</span></div><h2>' + escapeHtml(day ? day.name : 'No days configured') + '</h2><p class="hero-subtitle">' + (day ? day.workouts.length + ' planned workout' + (day.workouts.length === 1 ? '' : 's') : 'Create days in Plan to begin') + '</p><div class="progress-block"><div class="progress-caption"><span>' + stats.done + ' of ' + stats.total + ' workouts logged</span><strong>' + percent + '%</strong></div><div class="progress-track"><span style="width:' + percent + '%"></span></div></div></div><div class="hero-day-number"><span>DAY</span><strong>' + String(dayIndex).padStart(2, '0') + '</strong><small>OF ' + String(routine.days.length).padStart(2, '0') + '</small></div></section>' +
    '<div class="section-heading"><div><p class="eyebrow">TODAY’S SESSIONS</p><h2>What’s on the plan</h2></div><button class="btn btn-subtle" data-go-view="plan">Open Plan ↗</button></div><div class="workout-grid">' + cards + '</div>';
}

function renderCalendar() {
  const routine = getRoutine(), label = $('calendar-month-label'), grid = $('calendar-grid');
  if (!label || !grid) return;
  label.textContent = currentMonth.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
  const year = currentMonth.getFullYear(), month = currentMonth.getMonth();
  const first = new Date(year, month, 1).getDay(), total = new Date(year, month + 1, 0).getDate();
  let html = '';
  for (let i = 0; i < first; i++) html += '<div class="calendar-blank"></div>';
  for (let date = 1; date <= total; date++) {
    const iso = year + '-' + String(month + 1).padStart(2, '0') + '-' + String(date).padStart(2, '0');
    const day = routine ? getDayForDate(routine, iso) : null;
    const stats = countCompleted(iso, day, routine);
    const complete = stats.total > 0 && stats.done === stats.total;
    const partial = stats.done > 0 && !complete;
    const dayNo = day ? routine.days.indexOf(day) + 1 : '';
    html += '<button class="calendar-cell ' + (iso === toIsoDate(new Date()) ? 'is-today ' : '') + (iso === selectedCalendarISO ? 'is-selected ' : '') + (complete ? 'has-complete' : partial ? 'has-partial' : '') + '" data-calendar-date="' + iso + '"><span class="calendar-date-number">' + date + '</span>' + (day ? '<span class="calendar-day-label">D' + dayNo + '</span>' : '') + (stats.done ? '<span class="calendar-dot"></span>' : '') + '</button>';
  }
  grid.innerHTML = html;
  renderCalendarDetail();
}
function renderCalendarDetail() {
  const routine = getRoutine(), host = $('calendar-detail');
  if (!host) return;
  if (!routine) { host.innerHTML = '<div class="empty-state compact"><h3>No plan selected</h3><p>Create a Plan to populate the calendar.</p></div>'; return; }
  const day = getDayForDate(routine, selectedCalendarISO);
  if (!day) { host.innerHTML = '<div class="empty-state compact"><h3>No days configured</h3><p>Add Days in Plan.</p></div>'; return; }
  const stats = countCompleted(selectedCalendarISO, day, routine);
  const cards = day.workouts.map((id) => getWorkout(id)).filter(Boolean).map((workout) => workoutCard(workout, selectedCalendarISO, routine.id)).join('');
  host.innerHTML = '<p class="eyebrow">' + (selectedCalendarISO === toIsoDate(new Date()) ? 'TODAY' : 'SELECTED DATE') + '</p><h2>' + escapeHtml(displayDate(selectedCalendarISO, { weekday: 'long', day: 'numeric', month: 'long' })) + '</h2><div class="calendar-day-summary"><span class="tag tag-lime">DAY ' + (getDayIndex(routine, day) + 1) + '</span><strong>' + escapeHtml(day.name) + '</strong><span class="muted">' + stats.done + '/' + stats.total + ' logged</span></div><div class="calendar-workouts">' + (cards || '<div class="empty-day"><div><strong>Rest / recovery day</strong><p>No workouts assigned.</p></div></div>') + '</div>';
}

function renderPlan() {
  const routine = getRoutine(), select = $('routine-select'), host = $('plan-tree'), header = $('plan-profile'), tools = $('plan-tools');
  if (!select || !host || !header || !tools) return;
  select.innerHTML = appData.routines.map((item) => '<option value="' + escapeHtml(item.id) + '" ' + (item.id === selectedRoutineId ? 'selected' : '') + '>' + escapeHtml(item.name) + '</option>').join('');
  tools.innerHTML = routine ? (planEditing
    ? '<button type="button" class="btn btn-danger-outline btn-sm" data-action="plan-delete">Delete plan</button><button type="button" class="btn btn-subtle" data-action="plan-cancel">Cancel</button><button type="button" class="btn btn-primary" data-action="plan-save">Save plan</button>'
    : '<button type="button" class="btn btn-primary" data-action="plan-edit">Edit plan</button>') : '';
  if (!routine) {
    header.innerHTML = '<p class="eyebrow">PLAN PROFILE</p><h2>No plan yet</h2><p class="muted">Create a profile, then arrange saved workouts into Days.</p>';
    host.innerHTML = '<div class="empty-state"><div class="empty-icon">＋</div><h3>Your Plan starts here</h3><p>Routines stay stable. Build reusable workouts in the Workouts tab and arrange them here.</p><button type="button" class="btn btn-primary" data-action="plan-new">Create plan</button></div>';
    return;
  }
  const startDate = routine.startDate;
  header.innerHTML = '<div class="routine-profile-copy"><p class="eyebrow">PLAN PROFILE</p>' + (planEditing ? '<input class="profile-name-input" data-plan-name value="' + escapeHtml(routine.name) + '" aria-label="Plan name">' : '<h2>' + escapeHtml(routine.name) + '</h2>') + '<p class="muted">' + routine.days.length + ' days in rotation · Cycle starts ' + escapeHtml(displayDate(startDate)) + '</p></div><div class="routine-profile-side"><span class="default-label">' + (localStorage.getItem('cadence.defaultRoutineId') === routine.id ? '★ Default plan' : 'Plan profile') + '</span>' + (planEditing ? '<label class="start-date-edit">Cycle starts<input type="date" data-plan-start value="' + escapeHtml(startDate) + '"></label>' : '<button type="button" class="btn btn-subtle btn-sm" data-action="plan-default">' + (localStorage.getItem('cadence.defaultRoutineId') === routine.id ? 'Default selected' : 'Make default') + '</button>') + '</div>';

  if (!routine.days.length) {
    host.innerHTML = '<div class="empty-state compact"><h3>No days in this plan</h3><p>Add a Day and assign saved workouts.</p>' + (planEditing ? '<button type="button" class="btn btn-primary" data-action="plan-add-day">＋ Add day</button>' : '') + '</div>';
    return;
  }
  host.innerHTML = routine.days.map((day, dayIndex) => {
    const todayDay = getDayForDate(routine, toIsoDate(new Date()));
    const current = todayDay && todayDay.id === day.id;
    const workoutHtml = day.workouts.map((workoutId, workoutIndex) => {
      const workout = getWorkout(workoutId);
      if (!workout) return '';
      const preview = workout.exercises.slice(0, 3).map((ex) => '<span class="plan-exercise-chip">' + escapeHtml(ex.name) + '</span>').join('');
      return '<article class="plan-workout-card"><div class="plan-workout-copy"><span class="tree-level workout-level">WORKOUT ' + (workoutIndex + 1) + '</span><h4>' + escapeHtml(workout.name) + '</h4><p class="muted">' + workout.exercises.length + ' exercises · ' + workout.exercises.reduce((n, ex) => n + ex.sets.length, 0) + ' sets</p><div class="plan-exercise-preview">' + preview + (workout.exercises.length > 3 ? '<span class="plan-exercise-chip">+' + (workout.exercises.length - 3) + ' more</span>' : '') + '</div></div>' + (planEditing ? '<div class="tree-actions">' + moveButtons('plan-workout-move', workoutId, workoutIndex, day.workouts.length, day.id) + '<button type="button" class="icon-button danger" title="Remove from this Day" data-action="plan-remove-workout" data-day-id="' + day.id + '" data-id="' + workoutId + '">×</button></div>' : '') + '</article>';
    }).join('');
    return '<section class="tree-day panel ' + (current ? 'current-day' : '') + '"><header class="tree-day-head"><div class="tree-day-title"><span class="day-number">D' + (dayIndex + 1) + '</span><div>' + (planEditing ? '<input class="tree-name-input day-name-input" data-plan-day-name="' + day.id + '" value="' + escapeHtml(day.name) + '">' : '<h3>' + escapeHtml(day.name) + '</h3>') + '<p class="muted">' + day.workouts.length + ' workout' + (day.workouts.length === 1 ? '' : 's') + '</p></div>' + (current ? '<span class="tag tag-lime current-tag">TODAY</span>' : '') + '</div>' + (planEditing ? '<div class="tree-actions">' + moveButtons('plan-day-move', day.id, dayIndex, routine.days.length, '') + '<button type="button" class="icon-button danger" title="Remove Day" data-action="plan-remove-day" data-id="' + day.id + '">×</button></div>' : '') + '</header><div class="plan-workout-list">' + (workoutHtml || '<div class="empty-day compact-empty"><div><strong>No workouts assigned</strong><p>Add a workout from your library.</p></div></div>') + '</div>' + (planEditing ? '<button type="button" class="add-inline" data-action="plan-pick-workout" data-day-id="' + day.id + '">＋ Add from workout library</button>' : '') + '</section>';
  }).join('') + (planEditing ? '<button type="button" class="btn btn-outline add-day-button" data-action="plan-add-day">＋ Add Day</button>' : '');
}
function moveButtons(action, id, index, length, dayId) {
  return '<button type="button" class="icon-button" title="Move up" data-action="' + action + '" data-id="' + escapeHtml(id) + '" data-day-id="' + escapeHtml(dayId || '') + '" data-direction="-1" ' + (index === 0 ? 'disabled' : '') + '>↑</button><button type="button" class="icon-button" title="Move down" data-action="' + action + '" data-id="' + escapeHtml(id) + '" data-day-id="' + escapeHtml(dayId || '') + '" data-direction="1" ' + (index === length - 1 ? 'disabled' : '') + '>↓</button>';
}

function renderWorkouts() {
  const list = $('workout-library-list'), editor = $('workout-editor'), empty = $('workout-editor-empty');
  if (!list || !editor || !empty) return;
  list.innerHTML = appData.workouts.length ? appData.workouts.map((workout) => {
    const active = workoutDraft && workoutDraft.id === workout.id;
    return '<article class="library-workout-card panel ' + (active ? 'is-active' : '') + '"><div class="library-card-icon">▤</div><div class="library-card-copy"><h3>' + escapeHtml(workout.name) + '</h3><p class="muted">' + workout.exercises.length + ' exercises · ' + workout.exercises.reduce((sum, ex) => sum + ex.sets.length, 0) + ' sets</p>' + (workout.description ? '<p class="library-description">' + escapeHtml(workout.description) + '</p>' : '') + '</div><button type="button" class="btn btn-subtle btn-sm" data-action="workout-edit" data-id="' + workout.id + '">Edit</button><button type="button" class="icon-button danger" title="Delete workout" data-action="workout-delete" data-id="' + workout.id + '">×</button></article>';
  }).join('') : '<div class="empty-state compact"><h3>Your workout library is empty</h3><p>Create workouts here once, then add them to any Day in Plan.</p></div>';

  if (!workoutDraft) {
    editor.classList.add('hidden');
    empty.classList.remove('hidden');
    return;
  }
  editor.classList.remove('hidden');
  empty.classList.add('hidden');
  const exercises = workoutDraft.exercises.map((exercise, index) => {
    const key = exercise.exerciseKey || normalizeExerciseKey(exercise.name);
    const profile = workoutProfilesDraft[key] || defaultExerciseProfile(exercise.name);
    const rules = Object.assign(defaultRules(), profile.rules || {});
    const sets = exercise.sets.map((set, setIndex) => '<div class="workout-set-edit"><span>SET ' + (setIndex + 1) + '</span><input type="number" min="1" max="999" data-workout-set-reps="' + set.id + '" value="' + Number(set.reps) + '" aria-label="Set ' + (setIndex + 1) + ' reps"><button type="button" class="icon-button" title="Move set up" aria-label="Move set up" data-action="workout-set-move" data-exercise-id="' + exercise.id + '" data-id="' + set.id + '" data-direction="-1" ' + (setIndex === 0 ? 'disabled' : '') + '>↑</button><button type="button" class="icon-button" title="Move set down" aria-label="Move set down" data-action="workout-set-move" data-exercise-id="' + exercise.id + '" data-id="' + set.id + '" data-direction="1" ' + (setIndex === exercise.sets.length - 1 ? 'disabled' : '') + '>↓</button><button type="button" class="icon-button danger" data-action="workout-set-remove" data-exercise-id="' + exercise.id + '" data-id="' + set.id + '">×</button></div>').join('');
    return '<section class="workout-exercise-editor"><div class="workout-exercise-head"><span class="exercise-ordinal">' + String(index + 1).padStart(2, '0') + '</span><input class="exercise-editor-name" data-workout-exercise-name="' + exercise.id + '" value="' + escapeHtml(exercise.name) + '" aria-label="Exercise name"><div class="tree-actions">' + moveButtons('workout-exercise-move', exercise.id, index, workoutDraft.exercises.length, '') + '<button type="button" class="icon-button danger" title="Remove exercise" data-action="workout-exercise-remove" data-id="' + exercise.id + '">×</button></div></div><div class="workout-sets-editor">' + sets + '<button type="button" class="btn btn-quiet btn-xs" data-action="workout-set-add" data-id="' + exercise.id + '">＋ Add set</button></div>' +
      '<details class="shared-rules" open><summary><span>Shared progression</span><small>One rule set for every "' + escapeHtml(profile.name || exercise.name) + '" across your library</small></summary><div class="shared-rules-grid">' +
      '<section class="rule-phase rule-phase-up"><div class="rule-phase-heading"><span class="rule-phase-icon">↗</span><div><strong>Progress</strong><small>After successful sessions</small></div></div>' +
      ruleField(key, 'successThreshold', 'Sessions in a row', rules.successThreshold, 'sessions') +
      ruleField(key, 'incReps', 'Add to every set', rules.incReps, 'reps') +
      '<p class="rule-phase-result">Every existing set increases by the selected reps.</p></section>' +
      '<section class="rule-phase rule-phase-down"><div class="rule-phase-heading"><span class="rule-phase-icon">↘</span><div><strong>Deload</strong><small>After consecutive partial sessions</small></div></div>' +
      ruleField(key, 'partialThreshold', 'Partial sessions in a row', rules.partialThreshold, 'sessions') +
      ruleField(key, 'decReps', 'Remove from every set', rules.decReps, 'reps') +
      '<p class="rule-phase-result">Every existing set decreases by the selected reps, with a minimum of 1.</p></section>' +
      '</div><p class="shared-rules-note">The streak and rep changes are shared across all workouts and Plans containing this exercise.</p></details></section>';
  }).join('');
  editor.innerHTML = '<form id="workout-editor-form" class="workout-editor-form"><div class="editor-topline"><div><p class="eyebrow">' + (workoutDraftOriginalId ? 'EDIT LIBRARY WORKOUT' : 'NEW LIBRARY WORKOUT') + '</p><h2>' + (workoutDraftOriginalId ? 'Configure workout' : 'Create workout') + '</h2></div><div class="editor-actions"><button type="button" class="btn btn-subtle" data-action="workout-cancel">Cancel</button><button type="submit" class="btn btn-primary">' + (workoutDraftOriginalId ? 'Save changes' : 'Save workout') + '</button></div></div><label class="field-label">Workout name<input class="field-control" data-workout-field="name" value="' + escapeHtml(workoutDraft.name) + '" placeholder="e.g. Upper Body Strength" required></label><label class="field-label">Description <span class="muted">(optional)</span><textarea class="field-control" data-workout-field="description" rows="2" placeholder="A short note about this session">' + escapeHtml(workoutDraft.description || '') + '</textarea></label><div class="editor-section-heading"><div><p class="eyebrow">EXERCISE SEQUENCE</p><h3>Build the workout</h3></div><span class="muted">' + workoutDraft.exercises.length + ' exercises</span></div><div class="workout-exercise-stack">' + (exercises || '<div class="empty-day compact-empty"><div><strong>No exercises added yet</strong><p>Add your first exercise to configure sets, reps and shared progression.</p></div></div>') + '</div><button type="button" class="btn btn-outline add-exercise-button" data-action="workout-exercise-add">＋ Add exercise</button><div class="editor-bottom-actions"><button type="button" class="btn btn-subtle" data-action="workout-cancel">Cancel</button><button type="submit" class="btn btn-primary">Save workout</button></div></form>';
}
function ruleField(key, field, label, value, unit) {
  const minimum = field === 'successThreshold' || field === 'partialThreshold' ? 1 : 0;
  const safeValue = Math.max(minimum, Number(value));
  return '<label class="rule-field"><span>' + escapeHtml(label) + '</span><div class="rule-number-control"><input type="number" min="' + minimum + '" max="50" step="1" inputmode="numeric" data-profile-field="' + field + '" data-exercise-key="' + escapeHtml(key) + '" value="' + safeValue + '"><small>' + escapeHtml(unit || '') + '</small></div></label>';
}
function startWorkoutEditor(workoutId) {
  if (workoutDraft) {
    showToast('Save or cancel the open workout draft before starting another.', 'error');
    return;
  }
  const existing = workoutId ? getWorkout(workoutId) : null;
  workoutDraft = existing ? clone(existing) : { id: uid('workout'), name: '', description: '', exercises: [] };
  workoutDraftOriginalId = existing ? existing.id : null;
  workoutProfilesDraft = clone(appData.exerciseProfiles);
  Object.values(workoutProfilesDraft).forEach((profile) => {
    profile.rules = Object.assign(defaultRules(), profile.rules || {});
    delete profile.rules.incSets;
    delete profile.rules.decSets;
  });
  workoutCommitBackup = null;
  showView('workouts');
  renderWorkouts();
  const nameInput = $('workout-editor') && $('workout-editor').querySelector('[data-workout-field="name"]');
  if (nameInput) nameInput.focus();
}
function cancelWorkoutEditor() {
  if (workoutCommitBackup) {
    appData.workouts = workoutCommitBackup.workouts;
    appData.exerciseProfiles = workoutCommitBackup.exerciseProfiles;
  }
  workoutCommitBackup = null;
  workoutDraft = null;
  workoutProfilesDraft = null;
  workoutDraftOriginalId = null;
  renderAll();
  renderWorkouts();
}
function updateExerciseKey(exercise) {
  const previous = exercise.exerciseKey;
  const next = normalizeExerciseKey(exercise.name);
  if (previous === next) return;
  exercise.exerciseKey = next;
  if (!workoutProfilesDraft[next]) {
    const existingGlobal = appData.exerciseProfiles[next];
    const previousDraft = workoutProfilesDraft[previous];
    if (existingGlobal) workoutProfilesDraft[next] = clone(existingGlobal);
    else if (previousDraft) {
      workoutProfilesDraft[next] = {
        name: exercise.name.trim() || 'Exercise',
        rules: clone(previousDraft.rules || defaultRules()),
        progress: { successStreak: 0, partialStreak: 0, totalFull: 0, totalPartial: 0, lastOutcome: null }
      };
    } else workoutProfilesDraft[next] = defaultExerciseProfile(exercise.name);
  }
  if (workoutProfilesDraft[next]) workoutProfilesDraft[next].name = exercise.name.trim() || 'Exercise';
}
async function saveWorkoutDraft(event) {
  if (event) event.preventDefault();
  if (!workoutDraft) return;
  workoutDraft.name = workoutDraft.name.trim();
  if (!workoutDraft.name) { showToast('Give this workout a name first.', 'error'); return; }
  if (!workoutDraft.exercises.length) { showToast('Add at least one exercise to this workout.', 'error'); return; }
  const emptyExercise = workoutDraft.exercises.find((exercise) => !Array.isArray(exercise.sets) || !exercise.sets.length);
  if (emptyExercise) { showToast('Add at least one set to "' + (emptyExercise.name || 'each exercise') + '" before saving.', 'error'); return; }

  workoutDraft.exercises.forEach((exercise) => {
    exercise.name = exercise.name.trim() || 'Exercise';
    exercise.exerciseKey = normalizeExerciseKey(exercise.name);
    exercise.sets.forEach((set) => { set.reps = Math.max(1, Number(set.reps || 1)); });
    const key = exercise.exerciseKey;
    if (!workoutProfilesDraft[key]) workoutProfilesDraft[key] = defaultExerciseProfile(exercise.name);
    workoutProfilesDraft[key].name = exercise.name;
  });
  Object.values(workoutProfilesDraft).forEach((profile) => {
    profile.rules = Object.assign(defaultRules(), profile.rules || {});
    profile.rules.successThreshold = Math.max(1, Math.min(50, Number(profile.rules.successThreshold) || 1));
    profile.rules.partialThreshold = Math.max(1, Math.min(50, Number(profile.rules.partialThreshold) || 1));
    ['incReps', 'decReps'].forEach((field) => {
      profile.rules[field] = Math.max(0, Math.min(50, Number(profile.rules[field]) || 0));
    });
    delete profile.rules.incSets;
    delete profile.rules.decSets;
    profile.progress = Object.assign({ successStreak: 0, partialStreak: 0, totalFull: 0, totalPartial: 0, lastOutcome: null }, profile.progress || {});
  });

  const before = workoutCommitBackup || { workouts: clone(appData.workouts), exerciseProfiles: clone(appData.exerciseProfiles) };
  const savedDraft = clone(workoutDraft);
  const savedProfiles = clone(workoutProfilesDraft);
  const original = workoutDraftOriginalId;
  const existingIndex = appData.workouts.findIndex((item) => item.id === original);
  if (existingIndex >= 0) appData.workouts[existingIndex] = clone(savedDraft);
  else appData.workouts.push(clone(savedDraft));
  appData.exerciseProfiles = clone(savedProfiles);

  workoutDraft = null;
  workoutProfilesDraft = null;
  workoutDraftOriginalId = null;
  workoutCommitBackup = null;
  renderAll();
  showView('workouts');
  showToast('Workout saved. Syncing to Drive…');
  saveData().then(() => {
    showToast('Workout saved to your library.');
  }).catch(() => {
    appData.workouts = before.workouts;
    appData.exerciseProfiles = before.exerciseProfiles;
    workoutDraft = savedDraft;
    workoutProfilesDraft = savedProfiles;
    workoutDraftOriginalId = original;
    workoutCommitBackup = null;
    renderAll();
    showView('workouts');
    showToast('Drive sync failed. Your workout draft has been restored; retry Save workout.', 'error');
  });
}
function openDialog(title, body, submitLabel, callback) {
  $('app-dialog-title').textContent = title;
  $('app-dialog-submit').classList.remove('hidden');
  $('app-dialog-body').innerHTML = body;
  $('app-dialog-submit').textContent = submitLabel || 'Save';
  dialogSubmit = callback || null;
  $('app-dialog').classList.remove('hidden');
  const first = $('app-dialog-body').querySelector('input:not([type=hidden]),textarea,select');
  if (first) setTimeout(() => first.focus(), 30);
}
function closeDialog() {
  $('app-dialog').classList.add('hidden');
  dialogSubmit = null;
}
function openNewPlanDialog() {
  openDialog('Create a Plan', '<p class="muted dialog-copy">A stable training profile. You can change its Days and workout order later.</p><label class="field-label">Plan name<input class="field-control" name="planName" required maxlength="70" placeholder="e.g. Upper / Lower Split"></label><label class="field-label">Cycle start date<input class="field-control" name="startDate" type="date" value="' + toIsoDate(new Date()) + '" required></label>', 'Create plan', (form) => {
    const name = form.elements.planName.value.trim();
    const startDate = form.elements.startDate.value;
    if (!name || !validIsoDate(startDate)) { showToast('Enter a plan name and valid cycle date.', 'error'); return false; }
    const routine = { id: uid('routine'), name: name, startDate: startDate, days: [{ id: uid('day'), name: 'Day 1', workouts: [] }] };
    appData.routines.push(routine);
    selectedRoutineId = routine.id;
    appData.activeRoutineId = routine.id;
    localStorage.setItem('cadence.defaultRoutineId', routine.id);
    closeDialog(); renderAll(); showView('plan'); showToast('Plan created. Add workouts from your library.');
    return true;
  });
}
function openWorkoutPicker(dayId) {
  const routine = getRoutine();
  const day = routine && routine.days.find((item) => item.id === dayId);
  if (!day) return;
  const options = appData.workouts.map((workout) => {
    const already = day.workouts.includes(workout.id);
    return '<label class="picker-workout ' + (already ? 'is-added' : '') + '"><input type="checkbox" name="workoutIds" value="' + escapeHtml(workout.id) + '" ' + (already ? 'disabled' : '') + '><span class="picker-check"></span><span class="picker-copy"><strong>' + escapeHtml(workout.name) + '</strong><small>' + workout.exercises.length + ' exercises · ' + workout.exercises.reduce((n, ex) => n + ex.sets.length, 0) + ' sets</small></span>' + (already ? '<em>Already added</em>' : '') + '</label>';
  }).join('');
  openDialog('Add workouts to ' + day.name, appData.workouts.length
    ? '<p class="muted dialog-copy">Choose one or more saved workouts. You can reorder them in the Plan tree.</p><div class="picker-list">' + options + '</div>'
    : '<div class="empty-state compact"><h3>Your library is empty</h3><p>Create a workout first, then add it to this Day.</p><button type="button" class="btn btn-primary" data-dialog-go-workouts>Open Workouts</button></div>',
    'Add selected', (form) => {
      const ids = Array.from(form.querySelectorAll('input[name="workoutIds"]:checked')).map((input) => input.value);
      if (!ids.length) { showToast('Choose at least one workout.', 'error'); return false; }
      ids.forEach((id) => { if (getWorkout(id) && !day.workouts.includes(id)) day.workouts.push(id); });
      closeDialog(); renderPlan(); renderDashboard(); showToast(ids.length + ' workout' + (ids.length === 1 ? '' : 's') + ' added to ' + day.name + '.');
      return true;
    });
  if (!appData.workouts.length) $('app-dialog-submit').classList.add('hidden');
  else $('app-dialog-submit').classList.remove('hidden');
}
function confirmAction(title, message, label, callback) {
  openDialog(title, '<p class="dialog-copy">' + escapeHtml(message) + '</p>', label || 'Confirm', () => {
    closeDialog();
    callback();
    return true;
  });
}

function renderActivity() {
  const host = $('activity-list');
  if (!host) return;
  const entries = [];
  Object.entries(appData.logs || {}).forEach(([iso, dateLog]) => {
    const routineLogs = dateLog && (dateLog.routines || (dateLog.routineId ? { [dateLog.routineId]: dateLog } : {}));
    Object.entries(routineLogs || {}).forEach(([routineId, routineLog]) => {
      const routine = appData.routines.find((item) => item.id === routineId);
      Object.entries((routineLog && routineLog.workouts) || {}).forEach(([workoutId, log]) => {
        const workout = getWorkout(workoutId);
        entries.push({ iso: iso, workoutName: workout ? workout.name : 'Archived workout', routineName: routine ? routine.name : 'Archived plan', status: log.status || 'complete', notes: log.notes || '', completedAt: log.completedAt || iso });
      });
    });
  });
  entries.sort((a, b) => (b.iso + String(b.completedAt)).localeCompare(a.iso + String(a.completedAt)));
  if (!entries.length) { host.innerHTML = '<div class="empty-state"><div class="empty-icon">⌁</div><h2>No activity yet</h2><p>Your logged workouts will appear here.</p></div>'; return; }
  host.innerHTML = '<div class="activity-summary"><div><p class="eyebrow">TRAINING HISTORY</p><h2>' + entries.length + ' logged workout' + (entries.length === 1 ? '' : 's') + '</h2></div><span class="muted">Most recent first</span></div>' +
    entries.map((entry) => '<article class="activity-row panel"><div class="activity-date"><strong>' + fromIso(entry.iso).getDate() + '</strong><span>' + escapeHtml(fromIso(entry.iso).toLocaleDateString('en-IN', { month: 'short' })) + '</span></div><div class="activity-copy"><h3>' + escapeHtml(entry.workoutName) + '</h3><p class="muted">' + escapeHtml(entry.routineName) + ' · ' + escapeHtml(displayDate(entry.iso, { weekday: 'long', year: 'numeric' })) + '</p>' + (entry.notes ? '<p class="activity-note">' + escapeHtml(entry.notes) + '</p>' : '') + '</div><span class="status-pill ' + (entry.status === 'partial' ? 'partial' : 'complete') + '">' + (entry.status === 'partial' ? 'Partial' : 'Completed') + '</span></article>').join('');
}

function beginPlanEdit() {
  if (planEditing || !getRoutine()) return;
  planBackup = clone(getRoutine());
  planEditing = true;
  renderPlan();
}
function cancelPlanEdit() {
  if (!planEditing) return;
  const routine = getRoutine();
  if (routine && planBackup) appData.routines[appData.routines.findIndex((item) => item.id === routine.id)] = planBackup;
  planEditing = false; planBackup = null;
  renderAll();
}
function savePlan() {
  const routine = getRoutine();
  if (!planEditing || !routine) return;
  if (!validIsoDate(routine.startDate)) { showToast('Choose a valid cycle date.', 'error'); return; }
  const before = clone(routine);
  const originalBackup = planBackup ? clone(planBackup) : null;
  routine.name = routine.name.trim() || 'Untitled plan';
  routine.days.forEach((day, index) => { day.name = day.name.trim() || 'Day ' + (index + 1); });
  planEditing = false; planBackup = null;
  renderAll();
  showToast('Plan saved. Syncing to Drive…');
  saveData().then(() => showToast('Plan saved to Google Drive.')).catch(() => {
    const currentIndex = appData.routines.findIndex((item) => item.id === before.id);
    if (currentIndex >= 0) appData.routines[currentIndex] = before;
    planEditing = true; planBackup = originalBackup;
    renderAll();
    showToast('Drive sync failed. Your Plan changes are back in edit mode.', 'error');
  });
}
function setDefaultPlan() {
  if (!getRoutine()) return;
  localStorage.setItem('cadence.defaultRoutineId', selectedRoutineId);
  appData.activeRoutineId = selectedRoutineId;
  renderPlan(); showToast('Default Plan remembered in this browser.');
}
function switchPlan(nextId) {
  if (planEditing) { showToast('Save or cancel your Plan edits before switching profiles.', 'error'); renderPlan(); return; }
  selectedRoutineId = nextId; appData.activeRoutineId = nextId;
  localStorage.setItem('cadence.defaultRoutineId', nextId);
  renderAll();
}
function handlePlanAction(button) {
  const routine = getRoutine(), action = button.dataset.action;
  const day = routine && routine.days.find((item) => item.id === button.dataset.dayId);
  if (action === 'plan-new') return openNewPlanDialog();
  if (action === 'plan-edit') return beginPlanEdit();
  if (action === 'plan-cancel') return cancelPlanEdit();
  if (action === 'plan-save') return savePlan();
  if (action === 'plan-default') return setDefaultPlan();
  if (action === 'plan-delete') {
    if (!routine) return;
    confirmAction('Delete this Plan?', 'The Plan and its Day assignments will be removed. The workout library and existing activity history will be kept.', 'Delete Plan', async () => {
      const before = clone(appData.routines);
      const previousSelected = selectedRoutineId;
      const previousEditing = planEditing;
      const previousBackup = planBackup ? clone(planBackup) : null;
      const deletedId = routine.id;
      appData.routines = appData.routines.filter((item) => item.id !== deletedId);
      selectedRoutineId = appData.routines[0] ? appData.routines[0].id : null;
      appData.activeRoutineId = selectedRoutineId;
      if (selectedRoutineId) localStorage.setItem('cadence.defaultRoutineId', selectedRoutineId);
      else localStorage.removeItem('cadence.defaultRoutineId');
      planEditing = false; planBackup = null;
      renderAll(); showView('plan'); showToast('Plan removed. Syncing to Drive…');
      saveData().then(() => showToast('Plan deleted.')).catch(() => {
        appData.routines = before; selectedRoutineId = previousSelected; appData.activeRoutineId = previousSelected;
        if (previousSelected) localStorage.setItem('cadence.defaultRoutineId', previousSelected);
        else localStorage.removeItem('cadence.defaultRoutineId');
        planEditing = previousEditing; planBackup = previousBackup; renderAll();
        showToast('Drive sync failed. The Plan has been restored.', 'error');
      });
    });
    return;
  }
  if (!routine || !planEditing) return;
  if (action === 'plan-add-day') routine.days.push({ id: uid('day'), name: 'Day ' + (routine.days.length + 1), workouts: [] });
  else if (action === 'plan-pick-workout' && day) return openWorkoutPicker(day.id);
  else if (action === 'plan-remove-workout' && day) day.workouts = day.workouts.filter((id) => id !== button.dataset.id);
  else if (action === 'plan-remove-day') routine.days = routine.days.filter((item) => item.id !== button.dataset.id);
  else if (action === 'plan-workout-move' && day) moveItem(day.workouts, button.dataset.id, Number(button.dataset.direction));
  else if (action === 'plan-day-move') moveItem(routine.days, button.dataset.id, Number(button.dataset.direction));
  renderPlan();
}

function handleWorkoutAction(button) {
  const action = button.dataset.action, id = button.dataset.id;
  if (action === 'workout-delete') return deleteWorkoutFromLibrary(id);
  if (action === 'workout-new') return startWorkoutEditor();
  if (action === 'workout-edit') {
    if (workoutDraft) { showToast('Save or cancel the open workout draft first.', 'error'); return; }
    return startWorkoutEditor(id);
  }
  if (action === 'workout-cancel') { cancelWorkoutEditor(); return; }
  if (!workoutDraft) return;
  if (action === 'workout-set-move') return moveWorkoutSet(button);
  const exercise = workoutDraft.exercises.find((item) => item.id === (button.dataset.exerciseId || id));
  if (action === 'workout-exercise-add') workoutDraft.exercises.push({ id: uid('exercise'), name: 'New exercise', exerciseKey: normalizeExerciseKey('New exercise'), sets: [{ id: uid('set'), reps: 10 }, { id: uid('set'), reps: 10 }, { id: uid('set'), reps: 10 }] });
  else if (action === 'workout-exercise-remove') workoutDraft.exercises = workoutDraft.exercises.filter((item) => item.id !== id);
  else if (action === 'workout-exercise-move') moveItem(workoutDraft.exercises, id, Number(button.dataset.direction));
  else if (action === 'workout-set-add' && exercise) {
    const last = exercise.sets[exercise.sets.length - 1];
    exercise.sets.push({ id: uid('set'), reps: last ? last.reps : 10 });
  } else if (action === 'workout-set-remove' && exercise) exercise.sets = exercise.sets.filter((set) => set.id !== id);
  renderWorkouts();
}
function moveWorkoutSet(button) {
  if (!workoutDraft) return;
  const exerciseId = button.getAttribute('data-exercise-id');
  const setId = button.getAttribute('data-id');
  const direction = Number(button.getAttribute('data-direction'));
  const exercise = workoutDraft.exercises.find((item) => item.id === exerciseId);
  if (!exercise || !Array.isArray(exercise.sets)) return;
  const index = exercise.sets.findIndex((set) => set.id === setId);
  const target = index + direction;
  if (index < 0 || !Number.isInteger(direction) || Math.abs(direction) !== 1 || target < 0 || target >= exercise.sets.length) return;
  const [set] = exercise.sets.splice(index, 1);
  exercise.sets.splice(target, 0, set);
  renderWorkouts();
}
function deleteWorkoutFromLibrary(id) {
  const workout = getWorkout(id);
  if (!workout) return;
  if (workoutDraft) { showToast('Save or cancel the open workout draft before deleting a library workout.', 'error'); return; }
  confirmAction('Delete workout?', '“' + workout.name + '” will be removed from the library and from every Plan Day that uses it. Existing activity history will remain.', 'Delete workout', () => {
    const beforeWorkouts = clone(appData.workouts);
    const beforeRoutines = clone(appData.routines);
    appData.workouts = appData.workouts.filter((item) => item.id !== id);
    appData.routines.forEach((routine) => routine.days.forEach((day) => { day.workouts = day.workouts.filter((workoutId) => workoutId !== id); }));
    renderAll();
    showView('workouts');
    showToast('Workout removed. Syncing to Drive…');
    saveData().then(() => showToast('Workout deleted.')).catch(() => {
      appData.workouts = beforeWorkouts;
      appData.routines = beforeRoutines;
      renderAll();
      showView('workouts');
      showToast('Drive sync failed. The workout has been restored.', 'error');
    });
  });
}
function renderWorkoutLog(workout, iso, routine) {
  const existing = getWorkoutLog(iso, routine.id, workout.id);
  loggingContext = { routineId: routine.id, workoutId: workout.id, iso: iso };
  $('workout-log-title').textContent = workout.name;
  const day = getDayForDate(routine, iso);
  $('workout-log-subtitle').textContent = displayDate(iso, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) + ' · ' + (day ? day.name : routine.name);
  $('workout-log-exercises').innerHTML = workout.exercises.length ? workout.exercises.map((exercise) => {
    const key = exercise.exerciseKey || normalizeExerciseKey(exercise.name);
    const previous = existing && existing.exerciseStatuses ? existing.exerciseStatuses[key] : 'full';
    const profile = appData.exerciseProfiles[key] || defaultExerciseProfile(exercise.name);
    const progress = profile.progress || {};
    return '<label class="log-exercise"><span><strong>' + escapeHtml(exercise.name) + '</strong><small>' + exercise.sets.length + ' sets · ' + exercise.sets.map((set) => set.reps).join(' / ') + ' reps · shared streak ' + Number(progress.partialStreak || 0) + '/' + Number(profile.rules.partialThreshold || 2) + ' partials</small></span><select data-log-status="' + escapeHtml(key) + '"><option value="full" ' + (previous !== 'partial' ? 'selected' : '') + '>Completed</option><option value="partial" ' + (previous === 'partial' ? 'selected' : '') + '>Partial</option></select></label>';
  }).join('') : '<p class="muted">This workout has no exercises configured. Add them in Workouts first.</p>';
  $('workout-log-notes').value = existing ? existing.notes || '' : '';
  $('workout-log-save').textContent = existing ? 'Update workout log' : 'Save workout log';
  $('workout-log-modal').classList.remove('hidden');
}
function openWorkoutLog(workoutId, iso, routineId) {
  const routine = appData.routines.find((item) => item.id === (routineId || selectedRoutineId)) || getRoutine();
  const workout = getWorkout(workoutId);
  if (!routine || !workout || !routine.days.some((day) => day.workouts.includes(workoutId))) return;
  renderWorkoutLog(workout, iso, routine);
}
function adjustAllWorkoutCopies(exerciseKey, direction, rules) {
  const amount = Math.max(0, Number(direction === 'up' ? rules.incReps : rules.decReps) || 0);
  if (!amount) return;
  appData.workouts.forEach((workout) => {
    workout.exercises.forEach((exercise) => {
      if (exercise.exerciseKey !== exerciseKey) return;
      // Apply the rep adjustment to every existing set in every library copy.
      exercise.sets.forEach((set) => {
        set.reps = Math.max(1, Number(set.reps || 1) + (direction === 'up' ? amount : -amount));
      });
    });
  });
}
function applySharedProgression(workout, statuses) {
  const changes = [];
  const handled = new Set();
  workout.exercises.forEach((exercise) => {
    const key = exercise.exerciseKey || normalizeExerciseKey(exercise.name);
    if (handled.has(key)) return;
    handled.add(key);
    const outcome = statuses[key];
    if (!outcome) return;
    const profile = appData.exerciseProfiles[key] || (appData.exerciseProfiles[key] = defaultExerciseProfile(exercise.name));
    profile.rules = Object.assign(defaultRules(), profile.rules || {});
    profile.progress = Object.assign({ successStreak: 0, partialStreak: 0, totalFull: 0, totalPartial: 0, lastOutcome: null }, profile.progress || {});
    const rules = profile.rules, progress = profile.progress;
    if (outcome === 'partial') {
      progress.totalPartial += 1;
      progress.partialStreak += 1;
      progress.successStreak = 0;
      progress.lastOutcome = 'partial';
      if (progress.partialStreak >= Math.max(1, Number(rules.partialThreshold || 2))) {
        adjustAllWorkoutCopies(key, 'down', rules);
        changes.push(exercise.name + ' deloaded after ' + progress.partialStreak + ' partial sessions');
        progress.partialStreak = 0;
      }
    } else {
      progress.totalFull += 1;
      progress.successStreak += 1;
      progress.partialStreak = 0;
      progress.lastOutcome = 'full';
      if (progress.successStreak >= Math.max(1, Number(rules.successThreshold || 3))) {
        adjustAllWorkoutCopies(key, 'up', rules);
        changes.push(exercise.name + ' progressed');
        progress.successStreak = 0;
      }
    }
  });
  return changes;
}
function submitWorkoutLog(event) {
  event.preventDefault();
  if (!loggingContext) return;
  const routine = appData.routines.find((item) => item.id === loggingContext.routineId);
  const workout = getWorkout(loggingContext.workoutId);
  if (!routine || !workout) return;
  const before = clone(appData);
  const previous = getWorkoutLog(loggingContext.iso, routine.id, workout.id);
  const statuses = {};
  document.querySelectorAll('[data-log-status]').forEach((select) => { statuses[select.dataset.logStatus] = select.value; });
  const partial = Object.values(statuses).some((status) => status === 'partial');
  const dateLog = ensureDateLog(loggingContext.iso, routine, getDayForDate(routine, loggingContext.iso));
  dateLog.workouts[workout.id] = {
    status: partial ? 'partial' : 'complete',
    exerciseStatuses: statuses,
    notes: $('workout-log-notes').value.trim(),
    completedAt: new Date().toISOString()
  };
  const changes = previous ? [] : applySharedProgression(workout, statuses);
  $('workout-log-modal').classList.add('hidden');
  loggingContext = null;
  renderAll();
  showToast('Workout logged. Syncing to Drive…');
  saveData().then(() => {
    showToast(previous ? 'Workout log updated.' : (changes.length ? 'Session saved. ' + changes.join(' · ') : 'Workout saved and synced to Drive.'));
  }).catch(() => {
    appData = before;
    renderAll();
    showToast('Drive sync failed. The previous data has been restored.', 'error');
  });
}
function switchOrConfirm(viewName) {
  if (planEditing && viewName !== 'plan') { showToast('Save or cancel Plan edits before leaving this tab.', 'error'); return; }
  if (workoutDraft && viewName !== 'workouts') { showToast('Save or cancel the open workout draft before leaving this tab.', 'error'); return; }
  showView(viewName);
}
function handleDocumentClick(event) {
  const target = event.target;
  const go = target.closest('[data-go-view]');
  if (go) { switchOrConfirm(go.dataset.goView); return; }
  const log = target.closest('[data-log-workout]');
  if (log) { openWorkoutLog(log.dataset.logWorkout, log.dataset.logDate, log.dataset.logRoutine); return; }
  const calendar = target.closest('[data-calendar-date]');
  if (calendar) { selectedCalendarISO = calendar.dataset.calendarDate; renderCalendar(); return; }
  // Handle set movement directly so it cannot be swallowed by other workout actions.
  const setMoveButton = target.closest('button[data-action="workout-set-move"]');
  if (setMoveButton) { event.preventDefault(); moveWorkoutSet(setMoveButton); return; }
  const button = target.closest('[data-action]');
  if (!button) {
    if (target.closest('[data-dialog-go-workouts]')) { closeDialog(); showView('workouts'); return; }
    if (target === $('app-dialog')) closeDialog();
    return;
  }
  const action = button.dataset.action;
  if (action.startsWith('plan-')) return handlePlanAction(button);
  if (action.startsWith('workout-')) return handleWorkoutAction(button);
}
document.querySelectorAll('.tab-btn').forEach((button) => button.addEventListener('click', () => switchOrConfirm(button.dataset.view)));
document.addEventListener('click', handleDocumentClick);
document.addEventListener('change', (event) => {
  if (event.target.id === 'routine-select') switchPlan(event.target.value);
  if (event.target.hasAttribute('data-plan-start')) { const routine = getRoutine(); if (routine) routine.startDate = event.target.value; }
});
document.addEventListener('input', (event) => {
  const input = event.target;
  if (input.hasAttribute('data-plan-name')) { const routine = getRoutine(); if (routine) routine.name = input.value; }
  if (input.hasAttribute('data-plan-day-name')) {
    const routine = getRoutine(), day = routine && routine.days.find((item) => item.id === input.dataset.planDayName);
    if (day) day.name = input.value;
  }
  if (input.hasAttribute('data-plan-start')) { const routine = getRoutine(); if (routine) routine.startDate = input.value; }
  if (input.hasAttribute('data-workout-field') && workoutDraft) workoutDraft[input.dataset.workoutField] = input.value;
  if (input.hasAttribute('data-workout-exercise-name') && workoutDraft) {
    const exercise = workoutDraft.exercises.find((item) => item.id === input.dataset.workoutExerciseName);
    if (exercise) { exercise.name = input.value; updateExerciseKey(exercise); }
  }
  if (input.hasAttribute('data-workout-set-reps') && workoutDraft) {
    const set = workoutDraft.exercises.flatMap((item) => item.sets).find((item) => item.id === input.dataset.workoutSetReps);
    if (set) set.reps = Math.max(1, Number(input.value || 1));
  }
  if (input.hasAttribute('data-profile-field') && workoutProfilesDraft) {
    const profile = workoutProfilesDraft[input.dataset.exerciseKey] || (workoutProfilesDraft[input.dataset.exerciseKey] = defaultExerciseProfile(input.dataset.exerciseKey));
    profile.rules[input.dataset.profileField] = Math.max(0, Number(input.value || 0));
  }
});
document.addEventListener('submit', (event) => {
  if (event.target.id === 'workout-editor-form') saveWorkoutDraft(event);
  if (event.target.id === 'workout-log-form') submitWorkoutLog(event);
  if (event.target.id === 'app-dialog-form') {
    event.preventDefault();
    if (dialogSubmit) dialogSubmit(event.target);
  }
});
$('add-routine-button').addEventListener('click', openNewPlanDialog);
$('add-workout-button').addEventListener('click', () => startWorkoutEditor());
$('calendar-prev').addEventListener('click', () => { currentMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 1, 1); renderCalendar(); });
$('calendar-next').addEventListener('click', () => { currentMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 1); renderCalendar(); });
$('close-workout-log').addEventListener('click', () => { $('workout-log-modal').classList.add('hidden'); loggingContext = null; });
$('workout-log-modal').addEventListener('click', (event) => { if (event.target === $('workout-log-modal')) { $('workout-log-modal').classList.add('hidden'); loggingContext = null; } });
$('app-dialog-close').addEventListener('click', closeDialog);
$('app-dialog-cancel').addEventListener('click', closeDialog);
$('app-dialog').addEventListener('click', (event) => { if (event.target === $('app-dialog')) closeDialog(); });
$('workout-library-search').addEventListener('input', (event) => {
  const query = event.target.value.trim().toLowerCase();
  document.querySelectorAll('.library-workout-card').forEach((card) => { card.classList.toggle('filtered-out', query && !card.textContent.toLowerCase().includes(query)); });
});
$('logout-btn').addEventListener('click', async () => { try { await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }); } finally { location.reload(); } });

async function init() {
  try {
    const meResponse = await fetch('/api/me', { credentials: 'same-origin', cache: 'no-store' });
    const me = await meResponse.json();
    if (!me.authenticated) { $('auth-screen').classList.remove('hidden'); $('app-shell').classList.add('hidden'); return; }
    $('auth-screen').classList.add('hidden'); $('app-shell').classList.remove('hidden');
    if (me.user && me.user.picture) $('user-avatar').src = me.user.picture;
    if (me.user && me.user.name) $('user-name').textContent = me.user.name;
    setSyncStatus('Loading Drive…', 'busy');
    const response = await fetch('/api/data', { credentials: 'same-origin', cache: 'no-store' });
    if (response.status === 401) { $('auth-screen').classList.remove('hidden'); $('app-shell').classList.add('hidden'); return; }
    if (!response.ok) throw new Error('Could not load Google Drive data (' + response.status + ').');
    const payload = await response.json();
    const normalized = normalizeData(payload.data || {});
    appData = normalized.data;
    const savedDefault = localStorage.getItem('cadence.defaultRoutineId');
    selectedRoutineId = appData.routines.some((item) => item.id === savedDefault) ? savedDefault :
      (appData.routines.some((item) => item.id === appData.activeRoutineId) ? appData.activeRoutineId : (appData.routines[0] ? appData.routines[0].id : null));
    if (selectedRoutineId) { appData.activeRoutineId = selectedRoutineId; localStorage.setItem('cadence.defaultRoutineId', selectedRoutineId); }
    if (normalized.migrated) await saveData();
    setSyncStatus('Synced to Drive', 'ok');
    renderAll(); showView('dashboard');
  } catch (error) {
    console.error('Cadence initialization failed:', error);
    $('auth-screen').classList.add('hidden'); $('app-shell').classList.remove('hidden');
    setSyncStatus('Load failed', 'error');
    $('dashboard-content').innerHTML = '<div class="empty-state"><h2>Could not load Cadence</h2><p>' + escapeHtml(error.message) + '</p><button class="btn btn-primary" id="retry-load">Retry</button></div>';
  }
}
document.addEventListener('click', (event) => { if (event.target.id === 'retry-load') init(); });
init();
