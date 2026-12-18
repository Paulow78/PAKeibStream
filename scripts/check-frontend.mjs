#!/usr/bin/env node
/* Vérifie l'application web sans navigateur :
 *  1. syntaxe de chaque module js/*.js
 *  2. chaque import pointe vers un fichier existant qui exporte bien les noms demandés,
 *     et chaque méthode appelée par this.x() existe
 *  3. chaque élément cherché par identifiant (getElementById / $('…')) existe dans
 *     index.html ou dans un gabarit HTML du code
 *  4. chaque fichier listé dans le service worker existe
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const jsDir = join(root, 'js');
const files = readdirSync(jsDir).filter((f) => f.endsWith('.js')).sort();
const errors = [];

// 1. Syntaxe
for (const f of files) {
  try {
    execFileSync(process.execPath, ['--check', join(jsDir, f)], { stdio: 'pipe' });
  } catch (err) {
    errors.push(`${f} : erreur de syntaxe\n${String(err.stderr || err.message)}`);
  }
}

// 2. Imports et exports
const sources = Object.fromEntries(files.map((f) => [f, readFileSync(join(jsDir, f), 'utf8')]));
function exportsOf(code) {
  const names = new Set();
  for (const m of code.matchAll(/export\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of code.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop().trim();
      if (name) names.add(name);
    }
  }
  return names;
}
for (const [f, code] of Object.entries(sources)) {
  for (const m of code.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"](\.\/[^'"]+)['"]/g)) {
    const target = m[2].replace(/^\.\//, '');
    if (!sources[target]) {
      errors.push(`${f} : import de ${m[2]} introuvable`);
      continue;
    }
    const available = exportsOf(sources[target]);
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (name && !available.has(name)) errors.push(`${f} : « ${name} » n'est pas exporté par ${target}`);
    }
  }
}

// 2 bis. Méthodes appelées par « this.x() » mais jamais définies
for (const [f, code] of Object.entries(sources)) {
  const defined = new Set();
  for (const m of code.matchAll(/^\s+(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm)) defined.add(m[1]);
  for (const m of code.matchAll(/this\.([A-Za-z_$][\w$]*)\s*=/g)) defined.add(m[1]);
  for (const m of code.matchAll(/this\.([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (!defined.has(m[1])) errors.push(`${f} : méthode this.${m[1]}() appelée mais jamais définie`);
  }
}

// 3. Identifiants d'éléments
const html = readFileSync(join(root, 'index.html'), 'utf8');
const knownIds = new Set();
for (const text of [html, ...Object.values(sources)]) {
  for (const m of text.matchAll(/\bid="([\w-]+)"/g)) knownIds.add(m[1]);
  // Identifiants passés aux petites fonctions de gabarit des réglages : sw('set-…'), select('set-…')
  for (const m of text.matchAll(/\b(?:sw|select)\('([\w-]+)'/g)) knownIds.add(m[1]);
}
for (const [f, code] of Object.entries(sources)) {
  const wanted = new Set();
  for (const m of code.matchAll(/(?:getElementById|\$)\(\s*'([\w-]+)'\s*\)/g)) wanted.add(m[1]);
  // Sélecteurs « '#identifiant' » (querySelector, onSelect…) ; les couleurs #rgb sont ignorées
  for (const m of code.matchAll(/['"`]#([A-Za-z][\w-]*)['"`]/g)) {
    if (!/^[0-9a-f]{3,8}$/i.test(m[1]) && !/^EXT/.test(m[1])) wanted.add(m[1]);
  }
  for (const id of wanted) {
    if (!knownIds.has(id)) errors.push(`${f} : élément #${id} absent de index.html et des gabarits`);
  }
}

// 4. Fichiers du service worker
const sw = readFileSync(join(root, 'sw.js'), 'utf8');
const shell = sw.match(/SHELL_ASSETS\s*=\s*\[([\s\S]*?)\]/);
if (!shell) errors.push('sw.js : liste SHELL_ASSETS introuvable');
else {
  for (const m of shell[1].matchAll(/'\.\/([^']*)'/g)) {
    const p = m[1] || 'index.html';
    if (!existsSync(join(root, p))) errors.push(`sw.js : ${p} n'existe pas`);
  }
  for (const f of files) {
    if (f !== 'package.json' && !shell[1].includes(`./js/${f}`)) errors.push(`sw.js : js/${f} manque dans SHELL_ASSETS (pas de mode hors ligne)`);
  }
}

if (errors.length) {
  console.error(`✖ ${errors.length} problème(s) :\n- ` + errors.join('\n- '));
  process.exit(1);
}
console.log(`✔ Application web vérifiée : ${files.length} modules, imports, ${knownIds.size} identifiants, service worker`);
