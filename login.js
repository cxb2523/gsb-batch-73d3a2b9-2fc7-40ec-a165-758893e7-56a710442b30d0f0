// One-time login. Run in your own terminal: npm run login
// Default: scan a QR code with the Telegram app on your phone (no code needed).
// Fallback: npm run login -- --phone   (code sent to your Telegram app / SMS)
require("dotenv").config();
const input = require("input");
const qrcode = require("qrcode-terminal");
const { createClient, saveSession, SESSION_FILE } = require("./lib/telegram");

const usePhone = process.argv.includes("--phone");

(async () => {
  const client = createClient();
  await client.connect();
  const creds = { apiId: Number(process.env.TG_API_ID), apiHash: process.env.TG_API_HASH };
  const password = (hint) => input.password(`Two-step verification password${hint ? ` (hint: ${hint})` : ""}: `);

  if (usePhone) {
    await client.start({
      phoneNumber: () => input.text("Phone number with country code (e.g. +15551234567): "),
      phoneCode: (isCodeViaApp) =>
        input.text(isCodeViaApp ? "Code (look in the 'Telegram' chat in your app): " : "Code (SMS): "),
      password,
      onError: (err) => console.error("Error:", err.errorMessage || err.message || err),
    });
  } else {
    console.log("\nOn your phone: Telegram → Settings → Devices → Link Desktop Device, then scan:\n");
    await client.signInUserWithQrCode(creds, {
      qrCode: async ({ token }) => {
        const url = `tg://login?token=${token.toString("base64url")}`;
        console.clear();
        console.log("On your phone: Telegram → Settings → Devices → Link Desktop Device, then scan:\n");
        qrcode.generate(url, { small: true });
        console.log("(The code refreshes every ~30 seconds. Waiting for the scan…)");
      },
      password,
      onError: async (err) => {
        console.error("Error:", err.errorMessage || err.message || err);
        return false;
      },
    });
  }

  saveSession(client.session.save());
  const me = await client.getMe();
  console.log(`\nLogged in as ${me.firstName || me.username}. Session saved to ${SESSION_FILE}`);
  console.log("Now run: npm start");
  await client.disconnect();
  process.exit(0);
})().catch((e) => {
  console.error(e.errorMessage || e.message || e);
  process.exit(1);
});
