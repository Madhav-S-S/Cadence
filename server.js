require('dotenv').config();
const express = require('express');
const cookieSession = require('cookie-session');
const { google } = require('googleapis');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT || 3005);
const DRIVE_FILE_NAME = process.env.DRIVE_FILE_NAME || 'cadence_workout_data.json';

app.set('trust proxy', 1);
app.use(express.json({ limit: '5mb' }));
app.use(cookieSession({
  name: 'cadence_session',
  keys: [process.env.SESSION_SECRET || 'cadence-dev-secret-key'],
  maxAge: 30 * 24 * 60 * 60 * 1000,
  sameSite: 'lax',
  secure: process.env.NODE_ENV === 'production'
}));
app.use(express.static(path.join(__dirname, 'public'), {
  etag: true,
  maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0
}));

function getOAuthClient() {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
  );
}

const DEFAULT_DATA = {
  schemaVersion: 2,
  routines: [{
    id: 'r-1',
    name: 'Upper / Lower Split',
    days: [
      {
        id: 'day-1',
        name: 'Day 1',
        workouts: [{
          id: 'w-1',
          name: 'Upper Body Power',
          exercises: [
            {
              id: 'e-1',
              name: 'Push-Ups (Weighted / Deficit)',
              successStreak: 0,
              rules: { successThreshold: 3, incSets: 0, incReps: 2, decSets: 1, decReps: 2 },
              sets: [{ id: 's-1', reps: 12 }, { id: 's-2', reps: 12 }, { id: 's-3', reps: 10 }]
            },
            {
              id: 'e-2',
              name: 'Dumbbell Rows',
              successStreak: 0,
              rules: { successThreshold: 2, incSets: 1, incReps: 0, decSets: 0, decReps: 2 },
              sets: [{ id: 's-4', reps: 10 }, { id: 's-5', reps: 10 }, { id: 's-6', reps: 10 }]
            }
          ]
        }]
      },
      {
        id: 'day-2',
        name: 'Day 2',
        workouts: [{
          id: 'w-2',
          name: 'Lower & Core',
          exercises: [{
            id: 'e-3',
            name: 'Bulgarian Split Squats',
            successStreak: 0,
            rules: { successThreshold: 3, incSets: 0, incReps: 2, decSets: 1, decReps: 1 },
            sets: [{ id: 's-7', reps: 10 }, { id: 's-8', reps: 10 }, { id: 's-9', reps: 10 }]
          }]
        }]
      }
    ]
  }],
  activeRoutineId: 'r-1',
  logs: {}
};

app.get('/healthz', (req, res) => res.json({ ok: true, service: 'cadence' }));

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
    if (!req.query.code) throw new Error('Google did not return an authorization code.');
    const oauth2Client = getOAuthClient();
    const { tokens } = await oauth2Client.getToken(req.query.code);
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
  } catch (error) {
    console.error('OAuth callback error:', error);
    res.redirect('/?auth_error=1');
  }
});

app.get('/api/me', (req, res) => {
  if (!req.session || !req.session.tokens) return res.json({ authenticated: false });
  res.set('Cache-Control', 'no-store');
  res.json({ authenticated: true, user: req.session.user || null });
});

app.post('/auth/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

async function getDriveClient(req) {
  const oauth2Client = getOAuthClient();
  oauth2Client.setCredentials(req.session.tokens);
  oauth2Client.on('tokens', (newTokens) => {
    req.session.tokens = Object.assign({}, req.session.tokens, newTokens);
  });
  return google.drive({ version: 'v3', auth: oauth2Client });
}

async function findOrCreateDataFile(drive) {
  const listResponse = await drive.files.list({
    q: "name = '" + DRIVE_FILE_NAME.replace(/'/g, "\\'") + "' and trashed = false",
    fields: 'files(id, name, modifiedTime)',
    spaces: 'drive',
    pageSize: 10,
    orderBy: 'modifiedTime desc'
  });
  if (listResponse.data.files && listResponse.data.files.length) return listResponse.data.files[0].id;

  const createResponse = await drive.files.create({
    requestBody: { name: DRIVE_FILE_NAME, mimeType: 'application/json' },
    media: { mimeType: 'application/json', body: JSON.stringify(DEFAULT_DATA, null, 2) },
    fields: 'id'
  });
  return createResponse.data.id;
}

app.get('/api/data', async (req, res) => {
  if (!req.session || !req.session.tokens) return res.status(401).json({ error: 'Not authenticated' });
  try {
    const drive = await getDriveClient(req);
    const fileId = await findOrCreateDataFile(drive);
    const fileResponse = await drive.files.get({ fileId, alt: 'media' });
    res.set('Cache-Control', 'no-store');
    res.json({ fileId: fileId, data: fileResponse.data || DEFAULT_DATA });
  } catch (error) {
    console.error('Drive read error:', error);
    res.status(500).json({ error: 'Failed to retrieve data from Google Drive' });
  }
});

app.post('/api/data', async (req, res) => {
  if (!req.session || !req.session.tokens) return res.status(401).json({ error: 'Not authenticated' });
  if (!req.body || !req.body.data || typeof req.body.data !== 'object') {
    return res.status(400).json({ error: 'A valid data object is required' });
  }
  try {
    const drive = await getDriveClient(req);
    const fileId = await findOrCreateDataFile(drive);
    await drive.files.update({
      fileId: fileId,
      media: {
        mimeType: 'application/json',
        body: JSON.stringify(req.body.data, null, 2)
      }
    });
    res.json({ ok: true, syncedAt: new Date().toISOString() });
  } catch (error) {
    console.error('Drive write error:', error);
    res.status(500).json({ error: 'Failed to sync data to Google Drive' });
  }
});

app.listen(PORT, () => {
  console.log('Cadence is running at http://localhost:' + PORT);
});
