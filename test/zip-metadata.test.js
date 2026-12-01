const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
process.env.ZIP_DOWNLOAD_MIN_DELAY_MS ??= '20';
process.env.ZIP_DOWNLOAD_MAX_DELAY_MS ??= '40';
const app = require('../server');
const { readMetadata, getNewFiles } = require('../public/zip-metadata');

let appServer;
let appUrl;

test.before(async () => {
  appServer = app.listen(0, '127.0.0.1');
  await once(appServer, 'listening');
  appUrl = `http://127.0.0.1:${appServer.address().port}`;
});

test.after(async () => {
  appServer.closeAllConnections?.();
  await new Promise(resolve => appServer.close(resolve));
});

function makeZip(entries) {
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;

  for (const [filename, value] of entries) {
    const name = Buffer.from(filename);
    const data = Buffer.from(value);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    localParts.push(local, data);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(localOffset, 42);
    name.copy(central, 46);
    centralParts.push(central);
    localOffset += local.length + data.length;
  }

  const directory = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(directory.length, 12);
  eocd.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...localParts, directory, eocd]);
}

async function readZipEntries(buffer) {
  const yauzl = require('yauzl');
  const zipFile = await new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (error, file) => error ? reject(error) : resolve(file));
  });
  const entries = new Map();
  await new Promise((resolve, reject) => {
    zipFile.on('error', reject);
    zipFile.on('end', resolve);
    zipFile.on('entry', entry => {
      zipFile.openReadStream(entry, (error, stream) => {
        if (error) return reject(error);
        const chunks = [];
        stream.on('data', chunk => chunks.push(chunk));
        stream.on('error', reject);
        stream.on('end', () => {
          entries.set(entry.fileName, Buffer.concat(chunks));
          zipFile.readEntry();
        });
      });
    });
    zipFile.readEntry();
  });
  return entries;
}

async function prepareCombinedZip(payload, priorArchive) {
  const formData = new FormData();
  formData.append('payload', JSON.stringify(payload));
  if (priorArchive) formData.append('previousZip', new Blob([priorArchive]), 'previous.zip');
  return fetch(`${appUrl}/api/prepare-zip`, { method: 'POST', body: formData });
}

test('reads channel and attachment IDs from a new-format ZIP', () => {
  const metadata = { version: 1, channelId: 'channel-a', attachmentIds: ['att-1', 'att-2'] };
  const archive = makeZip([
    ['image.png', 'file contents'],
    ['discord-file-downloader.json', JSON.stringify(metadata)]
  ]);
  assert.deepEqual(readMetadata(archive), metadata);
});

test('reads prior ZIP metadata from a file without loading its attachment payloads', async () => {
  const metadata = { version: 1, channelId: 'channel-a', attachmentIds: ['att-1'] };
  const archive = makeZip([
    ['large-video.mp4', 'media payload'],
    ['discord-file-downloader.json', JSON.stringify(metadata)]
  ]);
  assert.deepEqual(await require('../public/zip-metadata').readMetadataFromFile(new Blob([archive]), 'channel-a'), metadata);
});

test('rejects a legacy ZIP without identity metadata', () => {
  assert.throws(() => readMetadata(makeZip([['same-name.png', 'contents']])), /no attachment-ID metadata/);
});

test('rejects malformed or wrong-channel identity metadata', () => {
  const malformed = makeZip([['discord-file-downloader.json', '{"version":1}']]);
  assert.throws(() => readMetadata(malformed), /no valid attachment identity metadata/);

  const wrongChannel = makeZip([['discord-file-downloader.json', JSON.stringify({ version: 1, channelId: 'other', attachmentIds: [] })]]);
  assert.throws(() => readMetadata(wrongChannel, 'requested'), /different channel/);
});

test('keeps only attachment IDs not present in the prior ZIP', () => {
  const files = [{ id: 'old', filename: 'same.png' }, { id: 'new', filename: 'same.png' }];
  assert.deepEqual(getNewFiles(files, new Set(['old'])), [files[1]]);
  assert.deepEqual(getNewFiles(files, new Set(['old', 'new'])), []);
});

test('streams channel-scoped metadata for only successful attachment downloads', async () => {
  const requestTimes = [];
  let activeRequests = 0;
  let maxConcurrentRequests = 0;
  const fixtureServer = require('node:http').createServer((req, res) => {
    requestTimes.push(Date.now());
    activeRequests++;
    maxConcurrentRequests = Math.max(maxConcurrentRequests, activeRequests);
    setTimeout(() => {
      const failed = req.url === '/failed';
      res.writeHead(failed ? 503 : 200, { 'Content-Type': 'application/octet-stream' })
        .end(failed ? 'unavailable' : 'attachment data', () => { activeRequests--; });
    }, 10);
  });
  fixtureServer.listen(0, '127.0.0.1');
  await once(fixtureServer, 'listening');
  const fixtureUrl = `http://127.0.0.1:${fixtureServer.address().port}`;

  try {
    const prepareResponse = await fetch(`${appUrl}/api/prepare-zip`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channelId: 'channel-a',
        serverId: 'server-a',
        serverName: 'Sörver / Name',
        channelName: 'general:chat',
        files: [
          { id: 'old-id', filename: 'duplicate.png', size: 16, url: `${fixtureUrl}/ok` },
          { id: 'new-id', filename: 'duplicate.png', size: 16, url: `${fixtureUrl}/ok` },
          { id: 'failed-id', filename: 'failed.png', size: 16, url: `${fixtureUrl}/failed` }
        ]
      })
    });
    assert.equal(prepareResponse.status, 200);
    const { sessionId } = await prepareResponse.json();
    const initialStatus = await fetch(`${appUrl}/api/download-status/${sessionId}`);
    assert.deepEqual(await initialStatus.json(), {
      totalFiles: 3,
      totalBytes: 48,
      transferredBytes: 0,
      completedFiles: 0,
      startedAt: null,
      completed: false,
      failed: false
    });
    const zipResponse = await fetch(`${appUrl}/api/download-zip/${sessionId}`);
    assert.equal(zipResponse.status, 200);
    assert.equal(zipResponse.headers.get('content-disposition'), "attachment; filename=\"S_rver_Name_general_chat.zip\"; filename*=UTF-8''S%C3%B6rver_Name_general_chat.zip");
    const archive = Buffer.from(await zipResponse.arrayBuffer());
    const finalStatusResponse = await fetch(`${appUrl}/api/download-status/${sessionId}`);
    const finalStatus = await finalStatusResponse.json();
    assert.equal(finalStatus.completed, true);
    assert.equal(finalStatus.completedFiles, 3);
    assert.equal(finalStatus.transferredBytes, Buffer.byteLength('attachment data') * 2);
    assert.equal(maxConcurrentRequests, 1);
    assert.ok(requestTimes[1] - requestTimes[0] >= 20);
    assert.ok(requestTimes[2] - requestTimes[1] >= 20);
    const metadata = readMetadata(archive, 'channel-a');
    assert.deepEqual(await require('../public/zip-metadata').readMetadataFromFile(new Blob([archive]), 'channel-a'), metadata);
    assert.deepEqual(new Set(metadata.attachmentIds), new Set(['old-id', 'new-id']));
    assert.throws(() => readMetadata(archive, 'channel-b'), /different channel/);

    const fallbackPrepare = await fetch(`${appUrl}/api/prepare-zip`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channelId: 'channel-a',
        serverId: 'server/a',
        files: [{ id: 'fallback-id', filename: 'fallback.png', url: `${fixtureUrl}/ok` }]
      })
    });
    const { sessionId: fallbackSessionId } = await fallbackPrepare.json();
    const fallbackZip = await fetch(`${appUrl}/api/download-zip/${fallbackSessionId}`);
    assert.equal(fallbackZip.headers.get('content-disposition'), 'attachment; filename="server_a_channel-a.zip"; filename*=UTF-8\'\'server_a_channel-a.zip');
    await fallbackZip.arrayBuffer();

    const scannedFiles = [{ id: 'old-id' }, { id: 'new-id' }, { id: 'later-id' }];
    assert.deepEqual(getNewFiles(scannedFiles, new Set(metadata.attachmentIds)), [{ id: 'later-id' }]);
    assert.deepEqual(getNewFiles(scannedFiles.slice(0, 2), new Set(metadata.attachmentIds)), []);
  } finally {
    fixtureServer.closeAllConnections?.();
    await new Promise(resolve => fixtureServer.close(resolve));
  }
});

test('combines prior entries with successful new downloads and merged identity metadata', async () => {
  const fixtureServer = require('node:http').createServer((req, res) => {
    const failed = req.url === '/failed';
    res.writeHead(failed ? 503 : 200, { 'Content-Type': 'application/octet-stream' })
      .end(failed ? 'unavailable' : `data:${req.url}`);
  });
  fixtureServer.listen(0, '127.0.0.1');
  await once(fixtureServer, 'listening');
  const fixtureUrl = `http://127.0.0.1:${fixtureServer.address().port}`;
  const previousMetadata = { version: 1, channelId: 'combined-channel', attachmentIds: ['prior-id'] };
  const previousArchive = makeZip([
    ['shared.png', 'prior media bytes'],
    ['discord-file-downloader.json', JSON.stringify(previousMetadata)]
  ]);

  try {
    const response = await prepareCombinedZip({
      channelId: 'combined-channel',
      files: [
        { id: 'new-id', filename: 'shared.png', size: 12, url: `${fixtureUrl}/new` },
        { id: 'new-id-2', filename: 'shared.png', size: 12, url: `${fixtureUrl}/newer` },
        { id: 'failed-id', filename: 'failed.png', size: 12, url: `${fixtureUrl}/failed` }
      ]
    }, previousArchive);
    assert.equal(response.status, 200);
    const { sessionId } = await response.json();
    const zipResponse = await fetch(`${appUrl}/api/download-zip/${sessionId}`);
    assert.equal(zipResponse.status, 200);
    const entries = await readZipEntries(Buffer.from(await zipResponse.arrayBuffer()));
    assert.equal(entries.get('shared.png').toString(), 'prior media bytes');
    assert.equal(entries.get('shared_2.png').toString(), 'data:/new');
    assert.equal(entries.get('shared_3.png').toString(), 'data:/newer');
    assert.equal(entries.has('failed.png'), false);
    const metadata = JSON.parse(entries.get('discord-file-downloader.json').toString());
    assert.deepEqual(new Set(metadata.attachmentIds), new Set(['prior-id', 'new-id', 'new-id-2']));
    assert.equal(metadata.channelId, 'combined-channel');
    const status = await fetch(`${appUrl}/api/download-status/${sessionId}`).then(result => result.json());
    assert.equal(status.completedFiles, 3);
    assert.equal(status.completed, true);
  } finally {
    fixtureServer.closeAllConnections?.();
    await new Promise(resolve => fixtureServer.close(resolve));
  }
});

test('rejects malformed, legacy, and wrong-channel prior ZIP uploads', async () => {
  const payload = { channelId: 'expected-channel', files: [{ id: 'new-id', filename: 'new.png', url: 'https://example.test/new' }] };
  const malformed = await prepareCombinedZip(payload, Buffer.from('not a zip'));
  assert.equal(malformed.status, 400);

  const legacy = await prepareCombinedZip(payload, makeZip([['old.png', 'old media']]));
  assert.equal(legacy.status, 400);
  assert.match((await legacy.json()).error, /no attachment-ID metadata/i);

  const wrongChannel = makeZip([['discord-file-downloader.json', JSON.stringify({
    version: 1, channelId: 'other-channel', attachmentIds: ['old-id']
  })]]);
  const wrongChannelResponse = await prepareCombinedZip(payload, wrongChannel);
  assert.equal(wrongChannelResponse.status, 400);
  assert.match((await wrongChannelResponse.json()).error, /different channel/i);

  const unsafePath = makeZip([
    ['../outside.txt', 'unsafe'],
    ['discord-file-downloader.json', JSON.stringify({ version: 1, channelId: 'expected-channel', attachmentIds: [] })]
  ]);
  const unsafePathResponse = await prepareCombinedZip(payload, unsafePath);
  assert.equal(unsafePathResponse.status, 400);
});

test('prepare-zip requires a channel and attachment IDs', async () => {
  const noChannel = await fetch(`${appUrl}/api/prepare-zip`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ files: [{ id: 'id', url: 'https://example.test/file' }] })
  });
  assert.equal(noChannel.status, 400);

  const noId = await fetch(`${appUrl}/api/prepare-zip`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channelId: 'channel-a', files: [{ url: 'https://example.test/file' }] })
  });
  assert.equal(noId.status, 400);
});