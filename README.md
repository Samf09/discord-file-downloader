# Discord File Downloader

A local web app for scanning a Discord channel, listing its attachments, filtering the results, and downloading selected files individually or as a ZIP archive.

The app runs on your own machine. It serves a browser interface, proxies Discord API requests through a small Express server, streams scan progress with Server-Sent Events, and builds ZIP downloads on demand.

## Features

- Scan a Discord channel for message attachments.
- Optional server lookup to display the server name and icon.
- Live progress while messages are scanned in batches.
- File cards with name, size, type, author, date, and image previews when available.
- Search by filename.
- Filter by broad file type: images, videos, audio, or other files.
- Advanced filters for size range, date range, extension, and author.
- Sort by date, name, size, type, or author.
- Select files and download them as a single ZIP archive.
- Compare scans against a previously completed ZIP and download a combined ZIP containing its existing media plus successfully downloaded new attachments.
- Download individual files directly.
- Lazy rendering for large result sets.
- Basic Discord rate-limit retry handling.

## Important Notes

Use this project only with accounts, bots, servers, and channels that you are allowed to access. Make sure your usage complies with Discord's Terms of Service, API rules, and the rules of the servers you access.

Do not publish or share Discord tokens. This repository intentionally does not explain how to extract user tokens. Prefer authorized bot access when possible, and only run this app locally unless you have added proper authentication, HTTPS, logging controls, and secret handling.

The token is entered in the browser UI and sent to the local server so the server can call Discord's API. Treat your local environment as sensitive while the app is running.

## Requirements

- Node.js 18 or newer
- npm
- A Discord API authorization value that has permission to read the target channel
- The target channel ID
- Optionally, the Discord server ID for nicer server metadata in the UI

## Installation

Clone the repository and install dependencies:

```bash
git clone https://github.com/mitige/discord-file-downloader.git
cd discord-file-downloader
npm install
```

## Running the App

Start the local server:

```bash
npm start
```

Then open:

```text
http://localhost:3847
```

The server listens on port `3847` by default.

## How to Use

1. Start the app with `npm start`.
2. Open `http://localhost:3847`.
3. Enter your Discord authorization value.
4. Enter the channel ID you want to scan.
5. Optionally enter the server ID to display server information.
6. For a repeat download, choose the previously completed ZIP for that same channel. Leave it blank on the first download; all scanned attachments will be selected.
7. Click the scan button and wait while the app scans messages and collects attachments.
8. On repeat scans, only attachment IDs absent from that ZIP are selected. Known attachments remain visible and can be included again with Select all.
9. Search, sort, and filter the discovered files.
10. Download the selected files as a ZIP, or download individual files.

Every generated ZIP contains `discord-file-downloader.json`, with the channel ID and attachment IDs represented by the combined archive. The selected prior ZIP is uploaded only when preparing the combined download, validated against the requested channel, and held in a temporary server-side file until the download completes, fails, or the ZIP session expires after 10 minutes. It is not retained as download history. Legacy ZIPs without identity metadata and ZIPs for another channel are rejected because filenames and URLs are not reliable attachment identities. Only newly selected attachments are fetched from Discord; prior media entries are streamed from the uploaded ZIP. A scan alone does not count as a completed download; use the resulting ZIP after its download finishes.

## Finding Discord IDs

Discord IDs are required by the API. In Discord, enable Developer Mode, then right-click a server or channel and copy its ID.

The server ID is optional. The channel ID is required.

## Project Structure

```text
discord-file-downloader/
  public/
    app.js          Browser-side UI logic
    index.html      Main HTML page
    style.css       Application styling
  server.js         Express server and Discord proxy routes
  package.json      npm scripts and dependencies
  package-lock.json Locked dependency versions
```

## How It Works

The browser UI collects the Discord authorization value and channel ID, then calls the local Express server.

The server calls Discord's REST API to:

- Fetch channel information.
- Optionally fetch server information.
- Read channel messages in pages of up to 100 messages.
- Extract attachment metadata from each message.

During scanning, the server sends progress updates to the browser with Server-Sent Events. When the scan is complete, the browser renders the discovered files and lets you filter, sort, select, and download them.

ZIP downloads are prepared in two steps:

1. The browser sends the selected file list and, when selected, the previous ZIP to `/api/prepare-zip` as multipart form data. The previous ZIP is written to a temporary file rather than buffered as JSON or base64.
2. The browser opens `/api/download-zip/:sessionId`; the server streams prior media entries and successful new downloads into a new ZIP, then writes merged identity metadata.

ZIP session details are temporary and stored in memory. Uploaded prior ZIP files are deleted after successful or failed downloads and automatically removed when the session expires after 10 minutes. Each ZIP session is also removed after it is used. The user's local prior ZIP is never modified or overwritten.

## API Routes

### `POST /api/channel-info`

Fetches metadata for a Discord channel.

Request body:

```json
{
  "token": "authorization value",
  "channelId": "discord channel id"
}
```

### `POST /api/guild-info`

Fetches metadata for a Discord server.

Request body:

```json
{
  "token": "authorization value",
  "guildId": "discord server id"
}
```

### `GET /api/fetch-files-stream`

Streams scan progress and the final attachment list.

Query parameters:

- `token`: Discord authorization value
- `channelId`: Discord channel ID

### `GET /api/download`

Downloads one file through the local server.

Query parameters:

- `url`: attachment URL
- `filename`: output filename

### `POST /api/prepare-zip`

Creates a temporary ZIP session for selected new files and an optional prior ZIP.

For initial downloads, send a JSON body as shown below. For combined downloads, send multipart form data with a `payload` field containing the same JSON object and an optional `previousZip` file field. The uploaded archive must contain valid `discord-file-downloader.json` channel and attachment-ID metadata.

Request body:

```json
{
  "files": [
    {
      "id": "discord attachment id",
      "url": "https://cdn.discordapp.com/...",
      "filename": "example.png"
    }
  ],
  "channelId": "discord channel id"
}
```

### `GET /api/download-zip/:sessionId`

Streams prior ZIP media entries plus successfully fetched selected files as a new combined ZIP. The prior ZIP itself is not changed.

## Limitations

- The app scans message history through Discord's paginated messages endpoint, so very large channels can take time.
- ZIP generation and prior-archive copying use streams; the uploaded prior ZIP is stored temporarily on disk. Very large downloads depend on available temporary disk space, your network, and Discord CDN availability.
- Attachment URLs may expire or become unavailable.
- If Discord rate-limits requests, the server waits and retries a limited number of times.
- The app is designed for local use. It is not hardened for public deployment.
- The UI text is currently mostly French.

## Troubleshooting

### The server does not start

Make sure dependencies are installed:

```bash
npm install
```

Then start again:

```bash
npm start
```

### Port 3847 is already in use

Stop the process using that port, or change the `PORT` constant in `server.js`.

### Discord returns 401 or 403

The authorization value may be invalid, expired, missing required permissions, or not allowed to access the channel.

### No files are found

Check that:

- The channel ID is correct.
- The authorization value can read that channel.
- The channel actually contains attachments.

### ZIP download fails or is incomplete

Try selecting fewer files, scanning again to refresh attachment URLs, or downloading files individually.

## Development

Run the app in development mode:

```bash
npm run dev
```

The current `dev` script starts the same Node server as `npm start`.

Syntax-check the main JavaScript files:

```bash
node --check server.js
node --check public/app.js
```

Run the tests:

```bash
npm test
```

## Dependencies

- `express`: local HTTP server and API routes
- `node-fetch`: HTTP requests to Discord and file URLs
- `archiver`: streaming ZIP archive generation
- `yauzl`: lazy streaming reads from uploaded prior ZIPs
- `busboy`: multipart upload parsing

## Security Checklist Before Deployment

This project is intended for local use. Before deploying it anywhere public or shared, add at least:

- Authentication for the web UI.
- HTTPS.
- Proper secret handling.
- Request logging that redacts tokens.
- Rate limiting.
- Access controls around download and ZIP endpoints.
- A review of Discord API compliance for your use case.

## License

No license is currently specified.
