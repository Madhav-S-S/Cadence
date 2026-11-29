# Cadence

Cadence is a workout planner with a reusable workout library, calendar-based Plans, shared exercise progression, and Google Drive sync.

## Launch

- **Windows:** Double-click `Cadence.bat`.
- **macOS / Linux:** Run `bash Cadence.sh`.
- **Android / Termux:** Run `bash Cadence.sh` from the Cadence folder.

The launcher starts the server and opens **http://localhost:3005**. On the first launch it installs npm dependencies and creates `.env` from `.env.example` if needed.

## Google sign-in setup

Configure `.env` with your Google OAuth credentials:

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REDIRECT_URI` — local use: `http://localhost:3005/auth/google/callback`
- `SESSION_SECRET` — use a long random value

Register the redirect URI in the Google OAuth client. Keep `.env` private; Git ignores it.

## How Cadence is organized

- **Workouts** is the reusable library. Create and configure each workout here, including its exercises, set/reps targets, ordering and shared progression rules.
- **Plan** is the calendar blueprint. Create routine profiles, Days, then add saved workouts from the library to each Day. Days and their workouts can be reordered independently.
- **Calendar** displays the selected Plan's day cycle. The sequence advances by date even when a session is skipped.
- **Dashboard** shows today's Day and sessions.
- **Last activity** shows completed and partial sessions.

Workout templates are referenced by ID from Plan Days. Editing a library workout updates every Plan Day that uses that template.

## Shared exercise progression

Exercises with the same normalized name share one progression profile across all workouts and Plans. The default rules progress by **+5 reps on every existing set after 2 consecutive full sessions** and deload by **−5 reps on every existing set after 2 consecutive partial sessions** (never below 1 rep). These changes apply to every library workout containing that exercise; progression never adds or removes sets. Rules and streaks live on the shared exercise profile, not on an individual Day.

Changes to workout templates and Plans are saved through their respective Save buttons. Adding a set or changing the editor draft does not immediately sync to Drive.

## Data compatibility

On first load after the v4 update, existing workout definitions embedded in the previous routine tree are migrated into the shared workout library. Existing Plan Days are converted to workout-library references, and completion logs are retained with exercise statuses mapped to shared exercise identities.

## Development

```bash
npm install
npm start
```

Health check: `http://localhost:3005/healthz`
