// Shared Telegram client (GramJS), logged in with the session saved by `npm run login`.
const fs = require("fs");
const path = require("path");
const { TelegramClient } = require("telegram");
const { StringSession } = require("telegram/sessions");

const SESSION_FILE = path.join(__dirname, "..", ".session");

function readConfig() {
  const apiId = Number(process.env.TG_API_ID);
  const apiHash = process.env.TG_API_HASH;
  if (!apiId || !apiHash) {
    throw new Error(
      "Missing TG_API_ID / TG_API_HASH. Copy .env.example to .env and fill them in (get them at https://my.telegram.org → API development tools)."
    );
  }
  return { apiId, apiHash };
}

function loadSession() {
  return fs.existsSync(SESSION_FILE) ? fs.readFileSync(SESSION_FILE, "utf8").trim() : "";
}

function saveSession(str) {
  fs.writeFileSync(SESSION_FILE, str, { mode: 0o600 });
}

function createClient() {
  const { apiId, apiHash } = readConfig();
  const client = new TelegramClient(new StringSession(loadSession()), apiId, apiHash, {
    connectionRetries: 10,
    autoReconnect: true,
  });
  client.setLogLevel("error");
  return client;
}

module.exports = { createClient, saveSession, loadSession, SESSION_FILE };
