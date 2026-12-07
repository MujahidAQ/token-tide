'use strict';
// Lists folders for the in-app folder picker. Browsers can't hand a web page a real folder
// path, so the local server lists them instead. Only folder names are returned, never files.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const { expandHome } = require('./projects');

const MAX_FOLDERS = 1000;
// A folder holding any of these is probably a single project, not a folder of projects.
const PROJECT_MARKERS = [
  '.git', '.hg', '.svn', 'CLAUDE.md', 'package.json', 'pyproject.toml', 'requirements.txt',
  'setup.py', 'Pipfile', 'Cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'build.gradle.kts',
  'composer.json', 'Gemfile', 'mix.exs', 'pubspec.yaml', 'Package.swift', 'CMakeLists.txt',
  'Makefile', 'deno.json', 'project.godot', 'DESCRIPTION', 'renv.lock', 'Dockerfile',
];
// Common places people keep projects, checked inside the home folder.
const COMMON = ['Documents', 'Desktop', 'Projects', 'projects', 'Developer', 'dev', 'Code', 'code',
  'src', 'repos', 'Repos', 'workspace', 'Workspace', 'work', 'git', 'GitHub', 'source/repos'];

const httpError = (status, message) => Object.assign(new Error(message), { status });

async function isDirectory(p) {
  try { return (await fsp.stat(p)).isDirectory(); } catch { return false; }
}

/** Shortcut folders that exist: home, common project folders, and drives on Windows. */
function shortcuts({ home = os.homedir(), platform = process.platform, exists = fs.existsSync } = {}) {
  // Real paths de-duplicate names that differ only in case on case-insensitive disks.
  const real = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };
  const out = [{ label: 'Home', path: home }];
  const seen = new Set([real(home)]);
  for (const name of COMMON) {
    const p = path.join(home, name);
    if (!exists(p)) continue;
    const key = real(p);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label: name, path: p });
  }
  if (platform === 'win32') {
    for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      const drive = `${letter}:\\`;
      if (exists(drive)) out.push({ label: `${letter}:`, path: drive });
    }
  }
  return out;
}

/**
 * List the sub-folders of `target` (default: home).
 * Returns { path, parent, sep, folders: [{name, path}], truncated, looksLikeProject, shortcuts }.
 */
async function browse(target, { home = os.homedir(), platform = process.platform, showHidden = false } = {}) {
  const p = path.resolve(target ? expandHome(String(target).trim(), home) : home);
  if (!(await isDirectory(p))) throw httpError(404, 'Folder not found');
  let entries;
  try { entries = await fsp.readdir(p, { withFileTypes: true }); } catch (err) {
    // On macOS this usually means the terminal lacks Files and Folders access (see README).
    const denied = err.code === 'EPERM' || err.code === 'EACCES';
    throw httpError(403, denied ? 'No permission to open this folder' : "Can't open this folder");
  }
  const names = new Set(entries.map((e) => e.name));
  const folders = [];
  for (const e of entries) {
    if (!showHidden && e.name.startsWith('.')) continue;
    let dir = e.isDirectory();
    if (!dir && e.isSymbolicLink()) dir = await isDirectory(path.join(p, e.name));
    if (dir) folders.push(e.name);
  }
  folders.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
  const parent = path.dirname(p);
  return {
    path: p,
    parent: parent !== p ? parent : null,
    sep: path.sep,
    folders: folders.slice(0, MAX_FOLDERS).map((name) => ({ name, path: path.join(p, name) })),
    truncated: folders.length > MAX_FOLDERS,
    // The home folder often holds dotfiles like these, but it is never a single project.
    looksLikeProject: p !== path.resolve(home) && (PROJECT_MARKERS.some((m) => names.has(m)) || [...names].some((n) => n.endsWith('.sln') || n.endsWith('.xcodeproj'))),
    shortcuts: shortcuts({ home, platform }),
  };
}

module.exports = { browse, shortcuts, PROJECT_MARKERS };
