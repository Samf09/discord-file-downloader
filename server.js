const express = require('express');
const fetch = require('node-fetch');
const path = require('path');
const fs = require('fs');
const archiver = require('archiver');
const crypto = require('crypto');

const app = express();
const PORT = 3847;

// Increase payload limit for large file lists
app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Discord API base
const DISCORD_API = 'https://discord.com/api/v10';

// Temporary storage for ZIP sessions (file lists too big for query params)
const zipSessions = new Map();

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

// Step 1: POST the file list, get a session ID back
app.post('/api/prepare-zip', (req, res) => {
  const { files } = req.body;
  if (!files || files.length === 0) {
    return res.status(400).json({ error: 'No files provided' });
  }

  const sessionId = crypto.randomBytes(16).toString('hex');
  zipSessions.set(sessionId, { files, createdAt: Date.now() });

  // Auto-cleanup after 10 minutes
  setTimeout(() => { zipSessions.delete(sessionId); }, 10 * 60 * 1000);

  console.log(`ZIP session created: ${sessionId} with ${files.length} files`);
  res.json({ sessionId, fileCount: files.length });
});

// Step 2: GET the ZIP stream (browser navigates here directly)
app.get('/api/download-zip/:sessionId', async (req, res) => {
  const session = zipSessions.get(req.params.sessionId);
  if (!session) {
    return res.status(404).send('Session expired or invalid');
  }

  const { files } = session;
  zipSessions.delete(req.params.sessionId); // One-time use

  console.log(`Starting ZIP stream for ${files.length} files...`);

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="discord-files.zip"');
  res.setHeader('Transfer-Encoding', 'chunked');

  const archive = archiver('zip', {
    zlib: { level: 0 }, // No compression = much faster for media files
    store: true
  });

  archive.on('error', (err) => {
    console.error('Archive error:', err);
    if (!res.headersSent) {
      res.status(500).send('Archive error');
    }
  });

  archive.on('warning', (err) => {
    console.warn('Archive warning:', err.message);
  });

  archive.pipe(res);

  // Track filenames to avoid duplicates
  const usedNames = {};
  let completed = 0;
  let errors = 0;

  // Process files sequentially to avoid overwhelming memory
  // But use small batches for speed
  const BATCH_SIZE = 6;

  for (let i = 0; i < files.length; i += BATCH_SIZE) {
    const batch = files.slice(i, i + BATCH_SIZE);
    
    const promises = batch.map(async (file, batchIdx) => {
      const globalIdx = i + batchIdx;
      let fname = file.filename || `file_${globalIdx}`;
      
      // Handle duplicate filenames
      if (usedNames[fname]) {
        usedNames[fname]++;
        const dotIdx = fname.lastIndexOf('.');
        if (dotIdx > 0) {
          fname = fname.substring(0, dotIdx) + `_${usedNames[fname]}` + fname.substring(dotIdx);
        } else {
          fname = fname + `_${usedNames[fname]}`;
        }
      } else {
        usedNames[fname] = 1;
      }

      try {
        const response = await fetch(file.url);
        if (response.ok) {
          archive.append(response.body, { name: fname });
        } else {
          errors++;
          console.log(`[${globalIdx + 1}/${files.length}] FAIL: ${fname} (HTTP ${response.status})`);
        }
      } catch (e) {
        errors++;
        console.log(`[${globalIdx + 1}/${files.length}] ERROR: ${fname} - ${e.message}`);
      }
      completed++;
    });

    await Promise.all(promises);

    if ((i + BATCH_SIZE) % 100 < BATCH_SIZE) {
      console.log(`ZIP progress: ${Math.min(completed, files.length)}/${files.length} (${errors} errors)`);
    }
  }

  console.log(`ZIP finalized: ${completed - errors}/${files.length} files, ${errors} errors`);
  archive.finalize();
});

app.listen(PORT, () => {
  console.log(`\n  ⚡ Discord File Downloader running at http://localhost:${PORT}\n`);
});
