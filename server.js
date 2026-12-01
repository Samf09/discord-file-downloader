const express = require('express');
const fetch = require('node-fetch');
const path = require('path');
const fs = require('fs');
const os = require('os');
const archiver = require('archiver');
const crypto = require('crypto');
const { finished } = require('stream/promises');
const { pipeline } = require('stream/promises');
const Busboy = require('busboy');
const yauzl = require('yauzl');

const app = express();
const PORT = 3847;

// Increase payload limit for large file lists
app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Discord API base
const DISCORD_API = 'https://discord.com/api/v10';

// Temporary storage for ZIP sessions (file lists too big for query params)
const zipSessions = new Map();
const zipStatuses = new Map();
const ZIP_METADATA_FILENAME = 'discord-file-downloader.json';
const ZIP_METADATA_MAX_BYTES = 1024 * 1024;

const ZIP_DOWNLOAD_MAX_RETRIES = 3;
const ZIP_DOWNLOAD_MIN_DELAY_MS = Math.max(0, Number(process.env.ZIP_DOWNLOAD_MIN_DELAY_MS) || 500);
const ZIP_DOWNLOAD_MAX_DELAY_MS = Math.max(ZIP_DOWNLOAD_MIN_DELAY_MS, Number(process.env.ZIP_DOWNLOAD_MAX_DELAY_MS) || 1200);

function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function randomizedDownloadDelay() {
  return ZIP_DOWNLOAD_MIN_DELAY_MS + Math.random() * (ZIP_DOWNLOAD_MAX_DELAY_MS - ZIP_DOWNLOAD_MIN_DELAY_MS);
}

async function fetchAttachment(url) {
  const retryableStatuses = new Set([429, 500, 502, 503, 504]);

  for (let attempt = 0; attempt <= ZIP_DOWNLOAD_MAX_RETRIES; attempt++) {
    let response;
    try {
      response = await fetch(url);
    } catch (error) {
      if (attempt === ZIP_DOWNLOAD_MAX_RETRIES) throw error;
      await delay(500 * (2 ** attempt) + Math.random() * 500);
      continue;
    }

    if (!retryableStatuses.has(response.status) || attempt === ZIP_DOWNLOAD_MAX_RETRIES) {
      return response;
    }

    const retryAfter = response.headers.get('retry-after');
    const retryAfterSeconds = retryAfter === null ? NaN : Number(retryAfter);
    const retryAfterDate = retryAfter === null ? NaN : Date.parse(retryAfter);
    const retryDelay = Number.isFinite(retryAfterSeconds)
      ? Math.max(0, retryAfterSeconds * 1000)
      : Number.isFinite(retryAfterDate)
        ? Math.max(0, retryAfterDate - Date.now())
        : 500 * (2 ** attempt) + Math.random() * 500;

    response.body?.destroy();
    await delay(retryDelay);
  }
}
function sanitizeFilenameComponent(value, fallback) {
  const clean = input => String(input || '')
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f\s]+/g, '_')
    .replace(/\.+$/g, '')
    .trim();
  let component = clean(value);
  if (!component || /^\.+$/.test(component)) component = clean(fallback) || 'unknown';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(component)) component = `_${component}`;

  let bounded = '';
  for (const character of component) {
    if (Buffer.byteLength(bounded + character, 'utf8') > 80) break;
    bounded += character;
  }
  return bounded || 'unknown';
}

function createZipDownloadFilename(session) {
  const serverName = sanitizeFilenameComponent(session.serverName, session.serverId || 'server');
  const channelName = sanitizeFilenameComponent(session.channelName, session.channelId);
  return `${serverName}_${channelName}.zip`;
}

function encodeFilenameForHeader(filename) {
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function safeZipEntryName(filename) {
  const normalized = String(filename || '').replace(/\\/g, '/').replace(/\0/g, '').replace(/^[a-zA-Z]:/, '').replace(/^\/+/, '');
  const parts = normalized.split('/').filter(part => part && part !== '.' && part !== '..');
  return parts.join('/') || 'file';
}

function uniqueZipEntryName(filename, usedNames) {
  const safeName = safeZipEntryName(filename);
  const directory = path.posix.dirname(safeName);
  const basename = path.posix.basename(safeName);
  const extensionIndex = basename.lastIndexOf('.');
  const stem = extensionIndex > 0 ? basename.slice(0, extensionIndex) : basename;
  const extension = extensionIndex > 0 ? basename.slice(extensionIndex) : '';
  let candidate = safeName;
  let suffix = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const renamed = `${stem}_${suffix++}${extension}`;
    candidate = directory === '.' ? renamed : `${directory}/${renamed}`;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function openZipFile(zipPath, options = {}) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, validateEntrySizes: true, strictFileNames: false, ...options }, (error, zipFile) => {
      if (error) reject(error);
      else resolve(zipFile);
    });
  });
}

async function readPreviousZipMetadata(zipPath, expectedChannelId) {
  const zipFile = await openZipFile(zipPath);
  return new Promise((resolve, reject) => {
    let metadata = null;
    let settled = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      zipFile.close();
      reject(error);
    };
    zipFile.on('error', fail);
    zipFile.on('end', () => {
      if (settled) return;
      settled = true;
      if (!metadata) return reject(new Error('The previous ZIP has no attachment-ID metadata. Choose a ZIP created by this app.'));
      if (metadata.version !== 1 || typeof metadata.channelId !== 'string' || !Array.isArray(metadata.attachmentIds) || metadata.attachmentIds.some(id => typeof id !== 'string' || !id)) {
        return reject(new Error('The previous ZIP has invalid attachment identity metadata.'));
      }
      if (metadata.channelId !== expectedChannelId) return reject(new Error('The previous ZIP belongs to a different channel. Choose a ZIP previously downloaded for this channel.'));
      resolve(metadata);
    });
    zipFile.on('entry', entry => {
      if (entry.fileName !== ZIP_METADATA_FILENAME) return zipFile.readEntry();
      if (metadata) return fail(new Error('The previous ZIP contains duplicate identity metadata entries.'));
      if (entry.uncompressedSize > ZIP_METADATA_MAX_BYTES) return fail(new Error('The previous ZIP identity metadata is too large.'));
      zipFile.openReadStream(entry, (error, stream) => {
        if (error) return fail(error);
        const chunks = [];
        let length = 0;
        stream.on('data', chunk => {
          length += chunk.length;
          if (length > ZIP_METADATA_MAX_BYTES) {
            stream.destroy(new Error('The previous ZIP identity metadata is too large.'));
            return;
          }
          chunks.push(chunk);
        });
        stream.on('error', fail);
        stream.on('end', () => {
          try {
            metadata = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            zipFile.readEntry();
          } catch (parseError) {
            fail(new Error(`The previous ZIP identity metadata is invalid: ${parseError.message}`));
          }
        });
      });
    });
    zipFile.readEntry();
  });
}

async function appendPreviousZipEntries(zipPath, archive, usedNames) {
  const zipFile = await openZipFile(zipPath);
  await new Promise((resolve, reject) => {
    let settled = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      zipFile.close();
      reject(error);
    };
    zipFile.on('error', fail);
    zipFile.on('end', () => {
      if (settled) return;
      settled = true;
      resolve();
    });
    zipFile.on('entry', entry => {
      if (entry.fileName === ZIP_METADATA_FILENAME || entry.fileName.endsWith('/')) return zipFile.readEntry();
      zipFile.openReadStream(entry, async (error, stream) => {
        if (error) return fail(error);
        const name = uniqueZipEntryName(entry.fileName, usedNames);
        archive.append(stream, { name });
        try {
          await finished(stream);
          zipFile.readEntry();
        } catch (streamError) {
          fail(streamError);
        }
      });
    });
    zipFile.readEntry();
  });
}

async function parseMultipartPrepareRequest(req) {
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'discord-file-downloader-'));
  const zipPath = path.join(tempDir, 'previous.zip');
  return new Promise((resolve, reject) => {
    let payload;
    let uploadPromise = Promise.resolve();
    let hasZip = false;
    let settled = false;
    const busboy = Busboy({ headers: req.headers, limits: { files: 1, fields: 1 } });
    const cleanup = () => fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    const fail = error => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    busboy.on('field', (name, value) => {
      if (name !== 'payload' || payload !== undefined) return fail(new Error('Invalid ZIP preparation form.'));
      try { payload = JSON.parse(value); } catch { fail(new Error('Invalid ZIP preparation payload.')); }
    });
    busboy.on('file', (name, file) => {
      if (name !== 'previousZip' || hasZip) {
        file.resume();
        return fail(new Error('Invalid previous ZIP upload.'));
      }
      hasZip = true;
      uploadPromise = pipeline(file, fs.createWriteStream(zipPath, { flags: 'wx' }));
      uploadPromise.catch(() => {});
    });
    busboy.on('filesLimit', () => fail(new Error('Only one previous ZIP can be uploaded.')));
    busboy.on('fieldsLimit', () => fail(new Error('Invalid ZIP preparation form.')));
    busboy.on('error', fail);
    busboy.on('close', async () => {
      if (settled) return;
      try {
        await uploadPromise;
        if (!payload || typeof payload !== 'object') throw new Error('Missing ZIP preparation payload.');
        settled = true;
        resolve({ payload, priorZipPath: hasZip ? zipPath : null, tempDir });
      } catch (error) { fail(error); }
    });
    req.on('error', fail);
    req.pipe(busboy);
  });
}

// Helper: handle rate limits with retry
async function discordFetch(url, headers, maxRetries = 5) {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const response = await fetch(url, { headers });
    
    if (response.status === 429) {
      const data = await response.json().catch(() => ({}));
      const retryAfter = data.retry_after || 2;
      console.log(`Rate limited, waiting ${retryAfter}s...`);
      await new Promise(r => setTimeout(r, retryAfter * 1000 + 100));
      continue;
    }
    
    return response;
  }
  throw new Error('Max retries exceeded due to rate limiting');
}

// Proxy endpoint: fetch channel info
app.post('/api/channel-info', async (req, res) => {
  const { token, channelId } = req.body;
  try {
    const response = await discordFetch(
      `${DISCORD_API}/channels/${channelId}`,
      { 'Authorization': token, 'Content-Type': 'application/json' }
    );
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      return res.status(response.status).json({ error: err.message || 'Failed to fetch channel info' });
    }
    const data = await response.json();
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Proxy endpoint: fetch guild info
app.post('/api/guild-info', async (req, res) => {
  const { token, guildId } = req.body;
  try {
    const response = await discordFetch(
      `${DISCORD_API}/guilds/${guildId}`,
      { 'Authorization': token, 'Content-Type': 'application/json' }
    );
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      return res.status(response.status).json({ error: err.message || 'Failed to fetch guild info' });
    }
    const data = await response.json();
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// SSE endpoint: stream file scanning progress
app.get('/api/fetch-files-stream', async (req, res) => {
  const { token, channelId } = req.query;
  
  if (!token || !channelId) {
    return res.status(400).json({ error: 'Missing token or channelId' });
  }

  // Set up SSE
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });

  const sendEvent = (type, data) => {
    res.write(`data: ${JSON.stringify({ type, ...data })}\n\n`);
  };

  try {
    let allFiles = [];
    let before = null;
    let totalMessages = 0;
    let hasMore = true;
    let batchCount = 0;

    const headers = { 'Authorization': token, 'Content-Type': 'application/json' };

    while (hasMore) {
      let url = `${DISCORD_API}/channels/${channelId}/messages?limit=100`;
      if (before) url += `&before=${before}`;

      const response = await discordFetch(url, headers);

      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        sendEvent('error', { error: err.message || `HTTP ${response.status}` });
        res.end();
        return;
      }

      const messages = await response.json();
      if (messages.length === 0) {
        hasMore = false;
        break;
      }

      totalMessages += messages.length;
      batchCount++;

      let batchFiles = [];

      for (const msg of messages) {
        if (msg.attachments && msg.attachments.length > 0) {
          for (const att of msg.attachments) {
            batchFiles.push({
              id: att.id,
              filename: att.filename,
              url: att.url,
              proxy_url: att.proxy_url,
              size: att.size,
              content_type: att.content_type || null,
              message_id: msg.id,
              author: msg.author ? msg.author.username : 'Unknown',
              author_avatar: msg.author?.avatar
                ? `https://cdn.discordapp.com/avatars/${msg.author.id}/${msg.author.avatar}.png?size=64`
                : null,
              timestamp: msg.timestamp
            });
          }
        }
      }

      allFiles.push(...batchFiles);

      // Send progress every batch
      sendEvent('progress', {
        messagesScanned: totalMessages,
        filesFound: allFiles.length,
        batch: batchCount,
        newFiles: batchFiles.length
      });

      before = messages[messages.length - 1].id;

      if (messages.length < 100) {
        hasMore = false;
      }

      // Small delay to avoid rate limits
      await new Promise(r => setTimeout(r, 200));
    }

    // Send final result with all files
    sendEvent('complete', {
      totalMessages,
      totalFiles: allFiles.length,
      files: allFiles
    });

    res.end();
  } catch (e) {
    sendEvent('error', { error: e.message });
    res.end();
  }
});

// Proxy download - single file
app.get('/api/download', async (req, res) => {
  const { url, filename } = req.query;
  try {
    const response = await fetch(url);
    if (!response.ok) {
      return res.status(response.status).json({ error: 'Failed to download file' });
    }
    res.setHeader('Content-Disposition', `attachment; filename="${filename || 'file'}"`);
    res.setHeader('Content-Type', response.headers.get('content-type') || 'application/octet-stream');
    response.body.pipe(res);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Step 1: POST the file list and optional prior ZIP, get a session ID back
app.post('/api/prepare-zip', async (req, res) => {
  let tempDir = null;
  let payload;
  let priorZipPath = null;
  try {
    if (req.is('multipart/form-data')) {
      const parsed = await parseMultipartPrepareRequest(req);
      ({ payload, priorZipPath, tempDir } = parsed);
    } else {
      payload = req.body;
    }
  } catch (error) {
    return res.status(400).json({ error: error.message || 'Invalid ZIP preparation request' });
  }

  const { files, channelId, serverId, serverName, channelName } = payload || {};
  if (typeof channelId !== 'string' || !channelId) {
    if (tempDir) await fs.promises.rm(tempDir, { recursive: true, force: true });
    return res.status(400).json({ error: 'A channel ID is required for ZIP identity metadata' });
  }
  if (!Array.isArray(files) || files.length === 0) {
    if (tempDir) await fs.promises.rm(tempDir, { recursive: true, force: true });
    return res.status(400).json({ error: 'No files provided' });
  }
  if (files.some(file => !file || typeof file.id !== 'string' || !file.id || typeof file.url !== 'string')) {
    if (tempDir) await fs.promises.rm(tempDir, { recursive: true, force: true });
    return res.status(400).json({ error: 'Every ZIP file must include an attachment ID and URL' });
  }
  let priorMetadata = null;
  if (priorZipPath) {
    try {
      priorMetadata = await readPreviousZipMetadata(priorZipPath, channelId);
    } catch (error) {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
      return res.status(400).json({ error: error.message || 'The previous ZIP is invalid' });
    }
  }

  const sessionId = crypto.randomBytes(16).toString('hex');
  zipSessions.set(sessionId, { files, channelId, serverId, serverName, channelName, priorZipPath, priorMetadata, tempDir, createdAt: Date.now() });
  zipStatuses.set(sessionId, {
    totalFiles: files.length,
    totalBytes: files.reduce((total, file) => total + (Number.isFinite(file.size) && file.size > 0 ? file.size : 0), 0),
    transferredBytes: 0,
    completedFiles: 0,
    startedAt: null,
    completed: false,
    failed: false
  });

  // Auto-cleanup after 10 minutes
  const cleanupTimer = setTimeout(() => {
    zipSessions.delete(sessionId);
    if (tempDir) fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }, 10 * 60 * 1000);
  cleanupTimer.unref?.();
  const statusCleanupTimer = setTimeout(() => { zipStatuses.delete(sessionId); }, 60 * 60 * 1000);
  statusCleanupTimer.unref?.();

  console.log(`ZIP session created: ${sessionId} with ${files.length} files`);
  res.json({ sessionId, fileCount: files.length });
});

app.get('/api/download-status/:sessionId', (req, res) => {
  const status = zipStatuses.get(req.params.sessionId);
  if (!status) return res.status(404).json({ error: 'Session expired or invalid' });
  res.json(status);
});

// Step 2: GET the ZIP stream (browser navigates here directly)
app.get('/api/download-zip/:sessionId', async (req, res) => {
  const session = zipSessions.get(req.params.sessionId);
  if (!session) {
    return res.status(404).send('Session expired or invalid');
  }

  const { files, channelId, priorZipPath, priorMetadata, tempDir } = session;
  const status = zipStatuses.get(req.params.sessionId);
  status.startedAt = Date.now();
  zipSessions.delete(req.params.sessionId); // One-time use

  const cleanupUpload = () => {
    if (tempDir) fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  };
  res.on('finish', () => { status.completed = true; cleanupUpload(); });
  res.on('close', () => {
    if (!res.writableFinished) status.failed = true;
    cleanupUpload();
  });

  console.log(`Starting ZIP stream for ${files.length} files...`);

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', encodeFilenameForHeader(createZipDownloadFilename(session)));
  res.setHeader('Transfer-Encoding', 'chunked');

  const archive = archiver('zip', {
    zlib: { level: 0 }, // No compression = much faster for media files
    store: true
  });

  archive.on('error', (err) => {
    console.error('Archive error:', err);
    status.failed = true;
    cleanupUpload();
    if (!res.headersSent) {
      res.status(500).send('Archive error');
    } else {
      res.destroy(err);
    }
  });

  archive.on('warning', (err) => {
    console.warn('Archive warning:', err.message);
  });

  archive.pipe(res);

  // Track filenames to avoid duplicates
  const usedNames = new Set([ZIP_METADATA_FILENAME.toLowerCase()]);
  let completed = 0;
  let errors = 0;
  const archivedAttachmentIds = new Set(priorMetadata?.attachmentIds || []);

  try {
    if (priorZipPath) await appendPreviousZipEntries(priorZipPath, archive, usedNames);
  } catch (error) {
    status.failed = true;
    cleanupUpload();
    archive.destroy(error);
    return;
  }

  for (let i = 0; i < files.length; i++) {
    if (i > 0) await delay(randomizedDownloadDelay());

    const file = files[i];
    const fname = uniqueZipEntryName(file.filename || `file_${i}`, usedNames);

    try {
      const response = await fetchAttachment(file.url);
      if (response.ok) {
        response.body.on('data', chunk => { status.transferredBytes += chunk.length; });
        archive.append(response.body, { name: fname });
        await finished(response.body);
        archivedAttachmentIds.add(file.id);
      } else {
        errors++;
        console.log(`[${i + 1}/${files.length}] FAIL: ${fname} (HTTP ${response.status})`);
      }
    } catch (e) {
      errors++;
      console.log(`[${i + 1}/${files.length}] ERROR: ${fname} - ${e.message}`);
    }
    completed++;
    status.completedFiles = completed;

    if (completed % 100 === 0 || completed === files.length) {
      console.log(`ZIP progress: ${completed}/${files.length} (${errors} errors)`);
    }
  }

  archive.append(JSON.stringify({
    version: 1,
    channelId,
    attachmentIds: [...archivedAttachmentIds]
  }), { name: ZIP_METADATA_FILENAME, store: true });
  console.log(`ZIP finalized: ${completed - errors}/${files.length} files, ${errors} errors`);
  archive.finalize();
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`\n  ⚡ Discord File Downloader running at http://localhost:${PORT}\n`);
  });
}

module.exports = app;
