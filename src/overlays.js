// Streaming overlay catalogue.
//
// Every directory under an "overlays" directory is one overlay package:
//
//   overlays/<id>/package.json   description of the package (required)
//   overlays/<id>/theme.css      the package's look (required)
//   overlays/<id>/preview.png    thumbnail shown in the catalogue (expected)
//   overlays/<id>/<file>.html    one page per overlay listed in package.json
//
// The directory name is the package id and the first part of its address:
//   http://<address>:<port>/overlays/<id>/<file>.html
//
// package.json:
//   {
//     "format": "freestyleresults.overlay",   optional, checked when present
//     "formatVersion": 1,                     optional
//     "name": "Orange",                       required
//     "version": "1.0.0",                     required
//     "description": "…",                     required
//     "author": "…",                          optional
//     "resolution": "1920x1080",              optional, the canvas the pages are drawn for
//     "overlays": [                           required, at least one
//       { "type": "athlete", "file": "athlete.html", "title": "Athlete on water", "description": "…" }
//     ]
//   }
//
// "type" says which data the page shows (see OVERLAY_TYPES). The data itself comes from the
// common overlay script /overlay-kit/overlay.js, so a package is only HTML and CSS.
//
// The packages are read when the software starts (and again from the Streaming page's
// Reload button). There is no default or active package: any valid one can be used.
const fs = require('fs');
const path = require('path');

const FORMAT = 'freestyleresults.overlay';
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*\.html$/;

// The data feeds the common overlay script offers.
const OVERLAY_TYPES = {
  startlist: 'Start list of the current group',
  athlete: 'Athlete on the water: name, club, score and time',
  groupresults: 'Results of the current group',
  leaderboard: 'Results of the event phase'
};

const str = (v) => (typeof v === 'string' ? v.trim() : '');

function readPackage(dir, id) {
  const pkg = {
    id, dir, valid: false, errors: [], warnings: [],
    name: id, version: '', description: '', author: '', resolution: '', overlays: [], has_preview: false
  };
  if (!ID_RE.test(id)) {
    pkg.errors.push('Directory name must use only lower-case letters, digits, "-" and "_"');
    return pkg;
  }

  let json;
  const pkgFile = path.join(dir, 'package.json');
  try {
    json = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  } catch (err) {
    pkg.errors.push(fs.existsSync(pkgFile) ? `package.json is not valid JSON: ${err.message}` : 'package.json is missing');
    return pkg;
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    pkg.errors.push('package.json must be an object');
    return pkg;
  }
  if (json.format !== undefined && json.format !== FORMAT) pkg.errors.push(`"format" must be "${FORMAT}"`);
  if (json.formatVersion !== undefined && json.formatVersion !== 1) pkg.errors.push('"formatVersion" 1 is the only supported version');

  pkg.name = str(json.name) || id;
  pkg.version = str(json.version);
  pkg.description = str(json.description);
  pkg.author = str(json.author);
  pkg.resolution = str(json.resolution);
  if (!str(json.name)) pkg.errors.push('"name" is missing');
  if (!pkg.version) pkg.errors.push('"version" is missing');
  if (!pkg.description) pkg.errors.push('"description" is missing');

  if (!fs.existsSync(path.join(dir, 'theme.css'))) pkg.errors.push('theme.css is missing');
  pkg.has_preview = fs.existsSync(path.join(dir, 'preview.png'));
  if (!pkg.has_preview) pkg.warnings.push('preview.png is missing');

  const list = Array.isArray(json.overlays) ? json.overlays : [];
  if (!list.length) pkg.errors.push('"overlays" must list at least one overlay');
  const files = new Set();
  list.forEach((o, i) => {
    const where = `overlays[${i}]`;
    const file = str(o && o.file);
    const type = str(o && o.type);
    if (!FILE_RE.test(file)) { pkg.errors.push(`${where}: "file" must be an .html file in the package directory`); return; }
    if (files.has(file)) { pkg.errors.push(`${where}: ${file} is listed twice`); return; }
    files.add(file);
    if (!fs.existsSync(path.join(dir, file))) pkg.errors.push(`${where}: ${file} is missing`);
    if (!OVERLAY_TYPES[type]) pkg.warnings.push(`${where}: unknown type "${type}" (known: ${Object.keys(OVERLAY_TYPES).join(', ')})`);
    pkg.overlays.push({ type, file, title: str(o.title) || file, description: str(o.description) });
  });

  pkg.valid = pkg.errors.length === 0;
  return pkg;
}

// Reads the packages of all given directories. A package in a later directory
// replaces one with the same id in an earlier one (user packages override shipped ones).
function scanOverlays(dirs) {
  const found = new Map();
  for (const root of dirs) {
    let names = [];
    try {
      names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      continue;   // the directory doesn't exist
    }
    for (const name of names.sort()) {
      if (name.startsWith('.')) continue;
      found.set(name, { ...readPackage(path.join(root, name), name), source: root });
    }
  }
  return [...found.values()].sort((a, b) => (b.valid - a.valid) || a.name.localeCompare(b.name));
}

class OverlayCatalogue {
  constructor(dirs) {
    this.dirs = dirs;
    this.packages = [];
  }

  scan() {
    this.packages = scanOverlays(this.dirs);
    for (const p of this.packages) {
      const notes = [...p.errors, ...p.warnings];
      console.log(`[overlays] ${p.valid ? 'loaded' : 'invalid'}: ${p.id}${notes.length ? ` – ${notes.join('; ')}` : ''}`);
    }
    return this.packages;
  }

  get(id) {
    return this.packages.find((p) => p.id === id) || null;
  }
}

module.exports = { OverlayCatalogue, scanOverlays, readPackage, OVERLAY_TYPES, FORMAT };
