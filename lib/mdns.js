// Announces a friendly name (e.g. telegramvod.local) on the home Wi-Fi via Bonjour, pointing at this Mac,
// without renaming the Mac. Uses macOS's built-in `dns-sd`; re-announces if the Mac's IP changes.
const { spawn, execFileSync } = require("child_process");
const fs = require("fs");

const DNS_SD = "/usr/bin/dns-sd";

function currentIp() {
  try {
    const iface = execFileSync("/sbin/route", ["-n", "get", "default"], { encoding: "utf8" }).match(/interface:\s*(\S+)/)?.[1];
    if (iface) {
      const ip = execFileSync("/usr/sbin/ipconfig", ["getifaddr", iface], { encoding: "utf8" }).trim();
      if (ip) return ip;
    }
  } catch {}
  return null;
}

function announce(name, port, label = "Telegram VOD") {
  if (process.platform !== "darwin" || !fs.existsSync(DNS_SD) || !name) return { stop() {} };
  const host = name.endsWith(".local") ? name : `${name}.local`;
  let child = null;
  let ip = null;

  const start = () => {
    ip = currentIp();
    if (!ip) return;
    // -P registers a service plus an address record for `host` → ip.
    child = spawn(DNS_SD, ["-P", label, "_http._tcp", "local", String(port), host, ip], { stdio: "ignore" });
    child.on("exit", () => (child = null));
  };
  const stop = () => {
    if (child) child.kill();
    child = null;
  };

  start();
  const timer = setInterval(() => {
    const now = currentIp();
    if (now !== ip || (!child && now)) {
      stop();
      start();
      if (now) console.log(`Wi-Fi address changed: ${host} → ${now}`);
    }
  }, 60 * 1000);
  timer.unref();

  return { host, stop: () => (clearInterval(timer), stop()) };
}

module.exports = { announce };
