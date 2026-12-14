import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function splitRules(css) {
  const cleaned = stripComments(css);
  const out = [];
  const n = cleaned.length;
  function walk(idx, inPrint = false) {
    while (idx < n) {
      while (idx < n && /\s/.test(cleaned[idx])) idx++;
      if (idx >= n) return idx;
      if (cleaned[idx] === '}') return idx + 1;
      let hdr = '';
      while (idx < n && !'{};'.includes(cleaned[idx])) hdr += cleaned[idx++];
      hdr = hdr.trim();
      if (idx >= n) break;
      if (cleaned[idx] === ';') {
        idx++;
        continue;
      }
      if (cleaned[idx] === '{') {
        idx++;
        if (/^@(media|supports|layer)\b/.test(hdr)) {
          idx = walk(idx, inPrint || /\bprint\b/.test(hdr));
        } else if (/^@keyframes\b/.test(hdr)) {
          let depth = 1;
          while (idx < n && depth > 0) {
            if (cleaned[idx] === '{') depth++;
            else if (cleaned[idx] === '}') depth--;
            idx++;
          }
        } else {
          const start = idx;
          let depth = 1;
          while (idx < n && depth > 0) {
            if (cleaned[idx] === '{') depth++;
            else if (cleaned[idx] === '}') depth--;
            idx++;
          }
          const body = cleaned.slice(start, idx - 1).trim();
          if (!inPrint) out.push([hdr, body]);
        }
      }
    }
    return idx;
  }
  walk(0, false);
  return out;
}

function splitTopLevel(str, sep = ',') {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of str) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === sep && depth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function expandSelectors(selStr) {
  const expanded = [];
  for (const part of splitTopLevel(selStr)) {
    const idx = part.indexOf(':is(');
    if (idx !== -1) {
      let depth = 0;
      let end = -1;
      for (let j = idx + 3; j < part.length; j++) {
        if (part[j] === '(') depth++;
        else if (part[j] === ')') {
          depth--;
          if (depth === 0) {
            end = j;
            break;
          }
        }
      }
      if (end !== -1) {
        const prefix = part.slice(0, idx);
        const inner = part.slice(idx + 4, end);
        const suffix = part.slice(end + 1);
        for (const item of splitTopLevel(inner)) {
          expanded.push(...expandSelectors((prefix + item + suffix).trim()));
        }
        continue;
      }
    }
    expanded.push(part);
  }
  return expanded;
}

function norm(sel) {
  return sel
    .replace(/\s*([>+~])\s*/g, ' $1 ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hexLum(h) {
  let r, g, b;
  if (h.length === 3) {
    r = parseInt(h[0] + h[0], 16);
    g = parseInt(h[1] + h[1], 16);
    b = parseInt(h[2] + h[2], 16);
  } else if (h.length >= 6) {
    r = parseInt(h.slice(0, 2), 16);
    g = parseInt(h.slice(2, 4), 16);
    b = parseInt(h.slice(4, 6), 16);
  } else {
    return null;
  }
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function literalColors(val) {
  const v = val.replace(/var\([^)]*\)/g, '');
  const hits = [];
  for (const m of v.matchAll(/#([0-9a-fA-F]{3,8})\b/g)) {
    hits.push([`#${m[1]}`, hexLum(m[1])]);
  }
  for (const m of v.matchAll(/\b(white|black)\b/gi)) {
    const low = m[1].toLowerCase();
    hits.push([low, low === 'white' ? 255 : 0]);
  }
  for (const m of v.matchAll(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([0-9.]+))?\s*\)/gi)) {
    const lum = 0.2126 * +m[1] + 0.7152 * +m[2] + 0.0722 * +m[3];
    const alpha = m[4] !== undefined ? Number(m[4]) : 1;
    hits.push([m[0], alpha >= 0.2 ? lum : null]);
  }
  return hits;
}

test('workspace dark mode has zero un-overridden light backgrounds, dark text, or bright borders', () => {
  const root = process.cwd();
  const styles = splitRules(fs.readFileSync(path.join(root, 'legacy/styles.css'), 'utf8'));
  const lovable = splitRules(fs.readFileSync(path.join(root, 'legacy/lovable-ui.css'), 'utf8'));
  const notif = splitRules(fs.readFileSync(path.join(root, 'legacy/notifications.css'), 'utf8'));

  const darkProps = new Map();
  const genLovableProps = new Map();
  for (const [sel, body] of lovable) {
    const decls = {};
    for (const d of body.split(';')) {
      const i = d.indexOf(':');
      if (i > 0) decls[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim();
    }
    for (const s of expandSelectors(sel)) {
      if (/data-theme=["']dark["']/.test(s)) {
        const base = norm(s.replace(/:root\[data-theme=["']dark["']\]\s*/, ''));
        darkProps.set(base, { ...(darkProps.get(base) || {}), ...decls });
      } else {
        const key = norm(s);
        genLovableProps.set(key, { ...(genLovableProps.get(key) || {}), ...decls });
      }
    }
  }

  // Only intentional small non-surface bright indicators (logo dots & toggle thumb).
  const allowedLightBg = new Set([
    '.brand-mark span',
    '.brand-mark span:last-child',
    '.theme-toggle-track::after',
  ]);

  const lightBgLeaks = [];
  const darkTextLeaks = [];
  const lightBorderLeaks = [];

  for (const [fname, rules] of [
    ['styles.css', styles],
    ['notifications.css', notif],
    ['lovable-ui.css', lovable],
  ]) {
    for (const [sel, body] of rules) {
      if (/data-theme=["']dark["']/.test(sel)) continue;
      for (const d of body.split(';')) {
        const idx = d.indexOf(':');
        if (idx <= 0) continue;
        const k = d.slice(0, idx).trim().toLowerCase();
        const v = d.slice(idx + 1).trim();
        const colors = literalColors(v);

        if (k === 'background' || k === 'background-color') {
          if (!colors.some(([, lum]) => lum !== null && lum > 135)) continue;
          for (const s of expandSelectors(sel)) {
            const sn = norm(s);
            if (allowedLightBg.has(sn)) continue;
            const dp = darkProps.get(sn);
            if (dp && ('background' in dp || 'background-color' in dp)) continue;
            const gp = fname !== 'lovable-ui.css' ? genLovableProps.get(sn) : null;
            const gv = gp && (gp.background || gp['background-color']);
            if (gv && !literalColors(gv).some(([, lum]) => lum !== null && lum > 135)) continue;
            lightBgLeaks.push(`[${fname}] ${sn} => ${k}: ${v}`);
          }
        } else if (k === 'color') {
          if (!colors.some(([, lum]) => lum !== null && lum < 125)) continue;
          for (const s of expandSelectors(sel)) {
            const sn = norm(s);
            const dp = darkProps.get(sn);
            if (dp && 'color' in dp) continue;
            const gp = fname !== 'lovable-ui.css' ? genLovableProps.get(sn) : null;
            if (gp && gp.color && !literalColors(gp.color).some(([, lum]) => lum !== null && lum < 125)) continue;
            darkTextLeaks.push(`[${fname}] ${sn} => color: ${v}`);
          }
        } else if (k.startsWith('border')) {
          if (!colors.some(([, lum]) => lum !== null && lum > 155)) continue;
          for (const s of expandSelectors(sel)) {
            const sn = norm(s);
            const dp = darkProps.get(sn);
            if (dp && Object.keys(dp).some((dk) => dk.startsWith('border'))) continue;
            const gp = fname !== 'lovable-ui.css' ? genLovableProps.get(sn) : null;
            if (
              gp &&
              Object.entries(gp).some(
                ([dk, dv]) =>
                  dk.startsWith('border') &&
                  !literalColors(dv).some(([, lum]) => lum !== null && lum > 155),
              )
            ) {
              continue;
            }
            lightBorderLeaks.push(`[${fname}] ${sn} => ${k}: ${v}`);
          }
        }
      }
    }
  }

  assert.deepEqual(lightBgLeaks, [], 'Un-overridden light backgrounds in dark mode');
  assert.deepEqual(darkTextLeaks, [], 'Un-overridden low-contrast dark text in dark mode');
  assert.deepEqual(lightBorderLeaks, [], 'Un-overridden bright light borders in dark mode');
});

test('workspace CSS uses defined theme variables for date inputs and dark-mode surfaces', () => {
  const lovable = fs.readFileSync(path.join(process.cwd(), 'legacy/lovable-ui.css'), 'utf8');
  assert.doesNotMatch(lovable, /var\(--surface\b|var\(--border\b|var\(--accent\b/, 'legacy/lovable-ui.css must only use defined workspace CSS variables');
  assert.match(lovable, /:root\[data-theme="dark"\][^}]*\.task-report/, 'task-report has an explicit dark-mode surface');
});
