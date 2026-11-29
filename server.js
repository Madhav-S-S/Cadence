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
  maxAge: 0
}));

function getOAuthClient() {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
  );
}

const DEFAULT_DATA = {
  schemaVersion: 5,
  workouts: [
    {
      id: 'w-1',
      name: 'Upper Body Power',
      description: 'Upper-body strength session',
      exercises: [
        { id: 'e-1', name: 'Push-Ups (Weighted / Deficit)', exerciseKey: 'push-ups-weighted-deficit', sets: [{ id: 's-1', reps: 12 }, { id: 's-2', reps: 12 }, { id: 's-3', reps: 10 }] },
        { id: 'e-2', name: 'Dumbbell Rows', exerciseKey: 'dumbbell-rows', sets: [{ id: 's-4', reps: 10 }, { id: 's-5', reps: 10 }, { id: 's-6', reps: 10 }] }
      ]
    },
    {
      id: 'w-2',
      name: 'Lower & Core',
      description: 'Lower body and core session',
      exercises: [
        { id: 'e-3', name: 'Bulgarian Split Squats', exerciseKey: 'bulgarian-split-squats', sets: [{ id: 's-7', reps: 10 }, { id: 's-8', reps: 10 }, { id: 's-9', reps: 10 }] }
      ]
    }
  ],
  exerciseProfiles: {},
  routines: [{
    id: 'r-1',
    name: 'Upper / Lower Split',
    // The browser fills this in using the user's local calendar date.
    days: [
      { id: 'day-1', name: 'Day 1', workouts: ['w-1'] },
      { id: 'day-2', name: 'Day 2', workouts: ['w-2'] }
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

// Avoid a Drive file-list request on every save. The file ID is stable for the
// lifetime of the server process and is cached per signed-in Google account.
const driveFileIdCache = new Map();
const driveFileIdPending = new Map();
function getDriveOwnerKey(req) {
  return String((req.session && req.session.user && req.session.user.email) || 'default').trim().toLowerCase();
}
async function findOrCreateDataFile(drive, ownerKey) {
  const key = ownerKey || 'default';
  if (driveFileIdCache.has(key)) return driveFileIdCache.get(key);
  if (driveFileIdPending.has(key)) return driveFileIdPending.get(key);

  const pending = (async () => {
    const listResponse = await drive.files.list({
      q: "name = '" + DRIVE_FILE_NAME.replace(/'/g, "\\'") + "' and trashed = false",
      fields: 'files(id, name, modifiedTime)',
      spaces: 'drive',
      pageSize: 10,
      orderBy: 'modifiedTime desc'
    });
    if (listResponse.data.files && listResponse.data.files.length) {
      const foundId = listResponse.data.files[0].id;
      driveFileIdCache.set(key, foundId);
      return foundId;
    }

    const createResponse = await drive.files.create({
      requestBody: { name: DRIVE_FILE_NAME, mimeType: 'application/json' },
      media: { mimeType: 'application/json', body: JSON.stringify(DEFAULT_DATA, null, 2) },
      fields: 'id'
    });
    driveFileIdCache.set(key, createResponse.data.id);
    return createResponse.data.id;
  })();

  driveFileIdPending.set(key, pending);
  try {
    return await pending;
  } finally {
    driveFileIdPending.delete(key);
  }
}

app.get('/api/data', async (req, res) => {
  if (!req.session || !req.session.tokens) return res.status(401).json({ error: 'Not authenticated' });
  try {
    const drive = await getDriveClient(req);
    const fileId = await findOrCreateDataFile(drive, getDriveOwnerKey(req));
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
    const ownerKey = getDriveOwnerKey(req);
    let fileId = await findOrCreateDataFile(drive, ownerKey);
    const media = { mimeType: 'application/json', body: JSON.stringify(req.body.data) };
    try {
      await drive.files.update({ fileId: fileId, media: media });
    } catch (updateError) {
      const status = updateError && (updateError.code || (updateError.response && updateError.response.status));
      // Recover if the cached file was deleted from Drive outside Cadence.
      if (status !== 404 && status !== 410) throw updateError;
      driveFileIdCache.delete(ownerKey);
      fileId = await findOrCreateDataFile(drive, ownerKey);
      await drive.files.update({ fileId: fileId, media: media });
    }
    res.json({ ok: true, syncedAt: new Date().toISOString() });
  } catch (error) {
    console.error('Drive write error:', error);
    res.status(500).json({ error: 'Failed to sync data to Google Drive' });
  }
});

app.listen(PORT, () => {
  console.log('Cadence is running at http://localhost:' + PORT);
});
