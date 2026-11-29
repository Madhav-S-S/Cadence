require('dotenv').config();
const express = require('express');
const cookieSession = require('cookie-session');
const { google } = require('googleapis');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3005;
const DRIVE_FILE_NAME = process.env.DRIVE_FILE_NAME || 'cadence_workout_data.json';

app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.set('trust proxy', 1);
app.use(
  cookieSession({
    name: 'cadence_session',
    keys: [process.env.SESSION_SECRET || 'cadence-dev-secret-key'],
    maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production'
  })
);

function getOAuthClient() {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
  );
}

const DEFAULT_DATA = {
  routines: [
    {
      id: 'r-1',
      name: 'Upper / Lower Split',
      schedule: { 1: 'w-1', 2: 'w-2', 4: 'w-1', 5: 'w-2' }, // 0=Sun..6=Sat
      workouts: [
        {
          id: 'w-1',
          name: 'Upper Body Power',
          exercises: [
            {
              id: 'e-1',
              name: 'Push-Ups (Weighted / Deficit)',
              successStreak: 0,
              rules: {
                successThreshold: 3, // After 3 full completions...
                incSets: 0,
                incReps: 2,          // ...increase target reps by 2
                decSets: 1,          // On partial completion, drop sets by 1 (min 1)
                decReps: 2           // ...and drop reps by 2 (min 1)
              },
              sets: [
                { id: 's-1', reps: 12 },
                { id: 's-2', reps: 12 },
                { id: 's-3', reps: 10 }
              ]
            },
            {
              id: 'e-2',
              name: 'Dumbbell Rows',
              successStreak: 0,
              rules: {
                successThreshold: 2,
                incSets: 1,
                incReps: 0,
                decSets: 0,
                decReps: 2
              },
              sets: [
                { id: 's-4', reps: 10 },
                { id: 's-5', reps: 10 },
                { id: 's-6', reps: 10 }
              ]
            }
          ]
        },
        {
          id: 'w-2',
          name: 'Lower & Core',
          exercises: [
            {
              id: 'e-3',
              name: 'Bulgarian Split Squats',
              successStreak: 0,
              rules: {
                successThreshold: 3,
                incSets: 0,
                incReps: 2,
                decSets: 1,
                decReps: 1
              },
              sets: [
                { id: 's-7', reps: 10 },
                { id: 's-8', reps: 10 },
                { id: 's-9', reps: 10 }
              ]
            }
          ]
        }
      ]
    }
  ],
  activeRoutineId: 'r-1',
  logs: {} // Keyed by 'YYYY-MM-DD' -> { status: 'complete'|'partial'|'missed', workoutId, notes, exerciseResults: [] }
};

// --- Auth Routes ---
app.get('/auth/google', (req, res) => {
  const oauth2Client = getOAuthClient();
  const url = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: [
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/userinfo.email',
      'https://www.googleapis.com/auth/drive.file'
    ]
  });
  res.redirect(url);
});

app.get('/auth/google/callback', async (req, res) => {
  try {
    const { code } = req.query;
    const oauth2Client = getOAuthClient();
    const { tokens } = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokens);

    const oauth2 = google.oauth2({ version: 'v2', auth: oauth2Client });
    const { data: userInfo } = await oauth2.userinfo.get();

    req.session.tokens = tokens;
    req.session.user = {
      name: userInfo.name,
      email: userInfo.email,
      picture: userInfo.picture
    };

    res.redirect('/');
  } catch (err) {
    console.error('OAuth Callback Error:', err);
    res.redirect('/?auth_error=1');
  }
});

app.get('/api/me', (req, res) => {
  if (!req.session || !req.session.tokens) {
    return res.json({ authenticated: false });
  }
  res.json({ authenticated: true, user: req.session.user });
});

app.post('/auth/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

// --- Google Drive Helpers ---
async function getDriveClient(req) {
  const oauth2Client = getOAuthClient();
  oauth2Client.setCredentials(req.session.tokens);
  oauth2Client.on('tokens', (newTokens) => {
    req.session.tokens = { ...req.session.tokens, ...newTokens };
  });
  return google.drive({ version: 'v3', auth: oauth2Client });
}

async function findOrCreateDataFile(drive) {
  const listRes = await drive.files.list({
    q: `name = '${DRIVE_FILE_NAME}' and trashed = false`,
    fields: 'files(id, name)',
    spaces: 'drive'
  });

  if (listRes.data.files && listRes.data.files.length > 0) {
    return listRes.data.files[0].id;
  }

  const createRes = await drive.files.create({
    requestBody: {
      name: DRIVE_FILE_NAME,
      mimeType: 'application/json'
    },
    media: {
      mimeType: 'application/json',
      body: JSON.stringify(DEFAULT_DATA, null, 2)
    },
    fields: 'id'
  });

  return createRes.data.id;
}

// --- Data API ---
app.get('/api/data', async (req, res) => {
  if (!req.session || !req.session.tokens) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  try {
    const drive = await getDriveClient(req);
    const fileId = await findOrCreateDataFile(drive);
    const fileRes = await drive.files.get({ fileId, alt: 'media' });
    res.json({ fileId, data: fileRes.data || DEFAULT_DATA });
  } catch (err) {
    console.error('Drive Read Error:', err);
    res.status(500).json({ error: 'Failed to retrieve data from Google Drive' });
  }
});

app.post('/api/data', async (req, res) => {
  if (!req.session || !req.session.tokens) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  try {
    const drive = await getDriveClient(req);
    const fileId = await findOrCreateDataFile(drive);
    await drive.files.update({
      fileId,
      media: {
        mimeType: 'application/json',
        body: JSON.stringify(req.body.data, null, 2)
      }
    });
    res.json({ ok: true, syncedAt: new Date().toISOString() });
  } catch (err) {
    console.error('Drive Write Error:', err);
    res.status(500).json({ error: 'Failed to sync data to Google Drive' });
  }
});

app.listen(PORT, () => {
  console.log(`Cadence server running on http://localhost:${PORT}`);
});