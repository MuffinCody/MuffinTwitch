// Erzeugt latest.json für die Updates aus signierten Release-Dateien (jede mit .sig daneben).
//
//   node scripts/make-latest-json.mjs <ordner> [notes.txt]
//
// Der Ordner wird samt Unterordnern durchsucht. Gefundene Dateien und ihr Eintrag:
//   *-setup.exe   → windows-x86_64            (Tauri-Updater, NSIS-Installer)
//   *.AppImage    → linux-x86_64(-appimage)   (Tauri-Updater)
//   *.deb         → linux-x86_64-deb          (Tauri-Updater, dpkg)
//   *.rpm         → linux-x86_64-rpm          (Tauri-Updater, rpm)
//   *.pkg.tar.zst → linux-x86_64-arch         (eigener Weg der App, pacman)
// Die .sig-Dateien enthalten nur die öffentliche Signatur – keine Geheimnisse.
// Download-Adressen zeigen auf das GitHub-Release; Repository und Tag kommen aus
// GITHUB_REPOSITORY / TAG (GitHub Actions), sonst aus tauri.conf.json.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const dir = process.argv[2];
if (!dir) throw new Error("Aufruf: node scripts/make-latest-json.mjs <ordner> [notes.txt]");

const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
const version = conf.version;
const tag = process.env.TAG || `v${version}`;
if (tag.replace(/^v/, "") !== version) throw new Error(`Tag ${tag} passt nicht zur Version ${version} in tauri.conf.json`);
const endpoint = conf.plugins?.updater?.endpoints?.[0] ?? "";
const repo = process.env.GITHUB_REPOSITORY || endpoint.match(/github\.com\/([^/]+\/[^/]+)\//)?.[1];
if (!repo) throw new Error("Repository unbekannt");
const notes = process.argv[3] && existsSync(process.argv[3]) ? readFileSync(process.argv[3], "utf8").trim() : `${conf.productName} ${version}`;

function* files(d) {
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else yield p;
  }
}

const kinds = [
  { test: (n) => n.endsWith("-setup.exe"), keys: ["windows-x86_64", "windows-x86_64-nsis"] },
  { test: (n) => n.endsWith(".AppImage"), keys: ["linux-x86_64", "linux-x86_64-appimage"] },
  { test: (n) => n.endsWith(".deb"), keys: ["linux-x86_64-deb"] },
  { test: (n) => n.endsWith(".rpm"), keys: ["linux-x86_64-rpm"] },
  { test: (n) => n.endsWith(".pkg.tar.zst"), keys: ["linux-x86_64-arch"] },
];

const platforms = {};
for (const path of files(dir)) {
  const name = basename(path);
  const kind = kinds.find((k) => k.test(name));
  if (!kind) continue;
  if (!existsSync(`${path}.sig`)) throw new Error(`Signatur fehlt: ${name}.sig`);
  const entry = {
    signature: readFileSync(`${path}.sig`, "utf8").trim(),
    // So benennt GitHub hochgeladene Dateien (Leerzeichen → Punkt)
    url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(name.replace(/ /g, "."))}`,
  };
  for (const key of kind.keys) {
    if (platforms[key]) throw new Error(`Zwei Dateien für ${key}: ${name}`);
    platforms[key] = entry;
  }
}
if (!Object.keys(platforms).length) throw new Error(`Keine signierten Release-Dateien in ${dir}`);

const latest = { version, notes, pub_date: new Date().toISOString(), platforms };
writeFileSync("latest.json", JSON.stringify(latest, null, 2) + "\n");
console.log(`latest.json für ${tag}: ${Object.keys(platforms).join(", ")}`);
