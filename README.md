# Cadence

Cadence is a personal workout planner with routine profiles, calendar-led day rotation, workout logging, progression rules, and Google Drive sync.

## Start Cadence with one click

### Windows
Double-click **\`Cadence.bat\`** in the project folder. It checks Node.js, installs dependencies on the first run, starts the server, waits until it is ready, and opens Cadence in your browser.

### macOS / Linux
Run **\`bash Cadence.sh\`** from the project folder. It starts the server in the background and opens your browser when available.

### Android / Termux
Run **\`bash Cadence.sh\`** from the Cadence directory. It uses Termux's URL opener when available.

The local address is **http://localhost:3005**. If Cadence is already running, the launcher simply opens the existing instance.

## First-time Google sign-in setup

The launcher creates \`.env\` from \`.env.example\` if it does not exist. Make sure \`.env\` contains your Google OAuth credentials:

- \`GOOGLE_CLIENT_ID\`
- \`GOOGLE_CLIENT_SECRET\`
- \`GOOGLE_REDIRECT_URI\` (for local use, \`http://localhost:3005/auth/google/callback\`)
- \`SESSION_SECRET\` (a long random value)

The redirect URI must also be registered in the Google OAuth client. Keep \`.env\` private; it is ignored by Git.

## How routine days work

A routine is a long-lived profile containing an ordered sequence of Days. Each Day can contain multiple Workouts, and each Workout can contain Exercises and Sets.

The calendar maps dates to that ordered sequence using the routine's **Cycle starts** date. The mapping advances with the calendar whether a workout is completed or skipped. Skipping a day therefore never shifts later workouts.

The selected/default routine is remembered in the current browser. Routine structure changes are drafts until **Save routine** is pressed. Existing completion history is migrated to the new routine/day format when the app loads, without discarding legacy workout logs.

## Development

```bash
npm install
npm start
```

Server health check: `http://localhost:3005/healthz`
