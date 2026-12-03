#!/usr/bin/env node

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const WIDTH = 1180;
const HEIGHT = 264;
const BOARD_X = 56;
const BOARD_Y = 80;
const CELL = 18;
const GAP = 2;
const PITCH = CELL + GAP;
const ROWS = 7;
const LANE_Y = 242;

const PRE = 1.2;
const STEP = 1.9;
const CLEAR_HOLD = 0.75;
const REBUILD = 4.2;
const TAIL = 2.2;

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const COLORS = {
  bg0: '#060a15',
  bg1: '#0b1730',
  panel: '#0a1428',
  panelStroke: '#1b3157',
  muted: '#5e7aa5',
  faint: '#3b557d',
  text: '#dcf6ff',
  cyan: '#6fe7ff',
  ice: '#b9f7ff',
  pink: '#ff6fb3',
  violet: '#a78bfa',
  empty: '#0d1830',
  emptyStroke: '#152744',
  tile1: '#1f5c8a',
  tile2: '#2b91b8',
  tile3: '#42cfe8',
  tile4: '#a8f6ff',
};

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    args[key] = value;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const username =
  args.username || process.env.GITHUB_REPOSITORY_OWNER || process.env.GITHUB_USERNAME || 'snowbitx';
const year = args.year && args.year !== 'true' ? Number(args.year) : null;
const outputPath =
  args.out || path.join('images', 'contribution-bomber', 'arena.svg');

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function dayMs(dateString) {
  const [y, m, d] = dateString.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function isoFromMs(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function addDays(dateString, amount) {
  return isoFromMs(dayMs(dateString) + amount * 86400000);
}

function weekday(dateString) {
  return new Date(dayMs(dateString)).getUTCDay();
}

function shortDate(dateString) {
  const [, month, day] = dateString.split('-').map(Number);
  return `${MONTHS[month - 1]} ${day}`;
}

function normalize(value, digits = 5) {
  return Number(value.toFixed(digits)).toString();
}

function keyTimes(times, duration) {
  return times.map((time) => normalize(Math.max(0, Math.min(duration, time)) / duration)).join(';');
}

function parseContributions(html) {
  const tooltips = new Map();
  for (const match of html.matchAll(/<tool-tip\b[^>]*\bfor="([^"]+)"[^>]*>([\s\S]*?)<\/tool-tip>/g)) {
    tooltips.set(match[1], match[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  }

  const cells = [];
  for (const match of html.matchAll(/<td\b([^>]*)>/g)) {
    const attrs = match[1];
    const dateMatch = attrs.match(/\bdata-date="(\d{4}-\d{2}-\d{2})"/);
    if (!dateMatch) continue;

    const idMatch = attrs.match(/\bid="([^"]+)"/);
    const levelMatch = attrs.match(/\bdata-level="([0-4])"/);
    const tooltip = idMatch ? tooltips.get(idMatch[1]) || '' : '';
    const countMatch = tooltip.match(/(\d[\d,]*)\s+contributions?/i);
    const count = countMatch ? Number(countMatch[1].replaceAll(',', '')) : 0;

    cells.push({
      date: dateMatch[1],
      count,
      level: levelMatch ? Number(levelMatch[1]) : count > 0 ? 1 : 0,
    });
  }

  if (!cells.length) {
    throw new Error('Could not find any contribution cells. GitHub may have changed the page markup.');
  }

  cells.sort((a, b) => a.date.localeCompare(b.date));
  return cells;
}

async function loadHtml() {
  if (args.input && args.input !== 'true') {
    return readFile(args.input, 'utf8');
  }

  let url = `https://github.com/users/${encodeURIComponent(username)}/contributions`;
  if (year) {
    url += `?from=${year}-01-01&to=${year}-12-31`;
  }

  const response = await fetch(url, {
    headers: {
      'Accept': 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
    },
  });

  if (!response.ok) {
    throw new Error(`GitHub returned ${response.status} while loading contributions for ${username}.`);
  }

  return response.text();
}

function buildModel(cells) {
  const byDate = new Map(cells.map((cell) => [cell.date, cell]));
  const firstDate = cells[0].date;
  const lastDate = cells[cells.length - 1].date;
  const paddedStart = addDays(firstDate, -weekday(firstDate));
  const paddedEnd = addDays(lastDate, 6 - weekday(lastDate));
  const totalDays = Math.round((dayMs(paddedEnd) - dayMs(paddedStart)) / 86400000) + 1;
  const cols = totalDays / 7;
  const grid = Array.from({ length: ROWS }, () => Array(cols).fill(null));

  let total = 0;
  let activeDays = 0;
  let best = { date: lastDate, count: 0, level: 0 };

  for (let index = 0; index < totalDays; index += 1) {
    const date = addDays(paddedStart, index);
    const known = byDate.get(date);
    const inRange = date >= firstDate && date <= lastDate;
    const count = known ? known.count : 0;
    const level = known ? known.level : 0;
    const row = index % 7;
    const col = Math.floor(index / 7);

    grid[row][col] = {
      date,
      count,
      level,
      row,
      col,
      inRange,
      future: date > lastDate,
      active: count > 0,
    };

    if (inRange) {
      total += count;
      if (count > 0) activeDays += 1;
      if (count > best.count) best = { date, count, level };
    }
  }

  const allCells = grid.flat().filter(Boolean);
  const activeCells = allCells.filter((cell) => cell.active);
  const chunks = new Map();

  for (const cell of activeCells) {
    const chunk = Math.floor(cell.col / 3);
    if (!chunks.has(chunk)) chunks.set(chunk, []);
    chunks.get(chunk).push(cell);
  }

  const bombs = [...chunks.entries()]
    .sort(([a], [b]) => a - b)
    .map(([chunk, chunkCells], index) => {
      const target = chunkCells.reduce((winner, cell) => {
        if (cell.count !== winner.count) return cell.count > winner.count ? cell : winner;
        if (cell.level !== winner.level) return cell.level > winner.level ? cell : winner;
        return cell.date > winner.date ? cell : winner;
      }, chunkCells[0]);

      const startCol = chunk * 3;
      const endCol = Math.min(cols - 1, startCol + 2);
      const targetX = BOARD_X + target.col * PITCH + CELL / 2;
      const targetY = BOARD_Y + target.row * PITCH + CELL / 2;
      const blastX = BOARD_X + ((startCol + endCol + 1) / 2) * PITCH;

      return {
        index,
        number: index + 1,
        chunk,
        startCol,
        endCol,
        cells: chunkCells,
        target,
        targetX,
        targetY,
        blastX,
        charX: targetX,
        count: target.count,
        date: target.date,
        mega: target.count >= 10,
      };
    });

  const bombsByChunk = new Map(bombs.map((bomb) => [bomb.chunk, bomb]));
  const bombCount = bombs.length;
  const rebuildStart = PRE + bombCount * STEP + CLEAR_HOLD;
  const rebuildEnd = rebuildStart + REBUILD;
  const duration = rebuildEnd + TAIL;

  for (const bomb of bombs) {
    bomb.start = PRE + bomb.index * STEP;
    bomb.arrive = bomb.start + STEP * 0.28;
    bomb.drop = bomb.start + STEP * 0.34;
    bomb.plant = bomb.start + STEP * 0.78;
    bomb.boom = bomb.start + STEP * 0.92;
    bomb.leave = bomb.start + STEP * 0.99;
  }

  for (const cell of activeCells) {
    const bomb = bombsByChunk.get(Math.floor(cell.col / 3));
    cell.clearAt = bomb.boom;
    cell.rebuildAt =
      rebuildStart +
      (cell.col / Math.max(1, cols - 1)) * (REBUILD * 0.82) +
      (cell.row / 6) * 0.18;
  }

  const monthLabels = [];
  let lastMonth = null;
  const chronologicalCells = allCells
    .filter((cell) => cell.inRange)
    .sort((a, b) => a.date.localeCompare(b.date));
  for (const cell of chronologicalCells) {
    const key = cell.date.slice(0, 7);
    if (key === lastMonth) continue;
    lastMonth = key;
    const month = Number(cell.date.slice(5, 7)) - 1;
    const label = {
      month,
      col: cell.col,
      x: BOARD_X + cell.col * PITCH,
      label: MONTHS[month],
    };
    const previous = monthLabels[monthLabels.length - 1];
    if (previous && previous.col >= label.col) {
      monthLabels[monthLabels.length - 1] = label;
    } else {
      monthLabels.push(label);
    }
  }

  return {
    cells: allCells,
    activeCells,
    grid,
    cols,
    bombs,
    monthLabels,
    total,
    activeDays,
    best,
    firstDate,
    lastDate,
    rebuildStart,
    rebuildEnd,
    duration,
  };
}

function renderStyles(model) {
  const boardW = model.cols * PITCH - GAP;
  const boardH = ROWS * PITCH - GAP;
  return `<defs>
  <clipPath id="arenaClip"><rect x="${BOARD_X}" y="${BOARD_Y}" width="${boardW}" height="${boardH}" rx="3"/></clipPath>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${COLORS.bg0}"/>
    <stop offset=".55" stop-color="#081122"/>
    <stop offset="1" stop-color="${COLORS.bg1}"/>
  </linearGradient>
  <linearGradient id="panel" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#0b172d"/>
    <stop offset="1" stop-color="#081225"/>
  </linearGradient>
  <linearGradient id="icePillar" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="${COLORS.cyan}" stop-opacity="0"/>
    <stop offset=".22" stop-color="${COLORS.cyan}" stop-opacity=".56"/>
    <stop offset=".5" stop-color="#ffffff" stop-opacity=".9"/>
    <stop offset=".78" stop-color="${COLORS.cyan}" stop-opacity=".56"/>
    <stop offset="1" stop-color="${COLORS.cyan}" stop-opacity="0"/>
  </linearGradient>
  <linearGradient id="sweep" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="${COLORS.cyan}" stop-opacity="0"/>
    <stop offset=".72" stop-color="${COLORS.cyan}" stop-opacity=".35"/>
    <stop offset=".92" stop-color="#ffffff" stop-opacity=".9"/>
    <stop offset="1" stop-color="${COLORS.cyan}" stop-opacity="0"/>
  </linearGradient>
  <radialGradient id="targetGlow">
    <stop offset="0" stop-color="#ffffff" stop-opacity=".9"/>
    <stop offset=".25" stop-color="${COLORS.ice}" stop-opacity=".6"/>
    <stop offset="1" stop-color="${COLORS.cyan}" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="megaGlow">
    <stop offset="0" stop-color="#ffffff" stop-opacity=".95"/>
    <stop offset=".2" stop-color="${COLORS.pink}" stop-opacity=".7"/>
    <stop offset=".55" stop-color="${COLORS.cyan}" stop-opacity=".4"/>
    <stop offset="1" stop-color="${COLORS.violet}" stop-opacity="0"/>
  </radialGradient>
  <g id="snowfox">
    <ellipse cx="0" cy="2" rx="14" ry="3.4" fill="#000" opacity=".34"/>
    <path d="M-9 -9C-17 -12-21 -5-15 -1c-4 -6 1 -8 7 -5Z" fill="#dff7ff" stroke="#10203b" stroke-width="1.1" stroke-linejoin="round"/>
    <path d="M-10 -4Q-11 -16 0 -18Q11 -16 10 -4Q10 2 0 2Q-10 2-10 -4Z" fill="#eefcff" stroke="#10203b" stroke-width="1.3"/>
    <path d="M-8 -14L-9 -24L-2 -18Z" fill="#eefcff" stroke="#10203b" stroke-width="1.2" stroke-linejoin="round"/>
    <path d="M5 -16L10 -24L12 -14Z" fill="#eefcff" stroke="#10203b" stroke-width="1.2" stroke-linejoin="round"/>
    <path d="M-7.5 -15.5L-8 -20.5L-4 -17.3Z" fill="${COLORS.pink}" opacity=".72"/>
    <path d="M6.4 -17L9.2 -21.2L10.2 -15.7Z" fill="${COLORS.pink}" opacity=".72"/>
    <path d="M-7 -9Q0 -13.5 7 -9Q8 -1 0 0Q-8 -1-7 -9Z" fill="#ffffff" opacity=".9"/>
    <circle cx="-3" cy="-7" r="1.15" fill="#10203b"/>
    <circle cx="3" cy="-7" r="1.15" fill="#10203b"/>
    <circle cx="-2.6" cy="-7.4" r=".35" fill="#ffffff"/>
    <circle cx="3.4" cy="-7.4" r=".35" fill="#ffffff"/>
    <path d="M-1.2 -3.1Q0 -1.8 1.2 -3.1" fill="none" stroke="${COLORS.pink}" stroke-width=".9" stroke-linecap="round"/>
    <path d="M-9 -2Q0 2.2 9 -2L8.2 1.2Q0 5-9.2 1.2Z" fill="${COLORS.pink}"/>
    <path d="M5 .3Q12 1.8 13.4 8.2Q10.2 8.4 8.1 2.3Z" fill="#ff8fc2"/>
    <rect x="-7.2" y=".4" width="4.2" height="3.4" rx="1.2" fill="#d9f5ff" stroke="#10203b" stroke-width=".8"/>
    <rect x="3" y=".4" width="4.2" height="3.4" rx="1.2" fill="#d9f5ff" stroke="#10203b" stroke-width=".8"/>
    <circle cx="-10.2" cy="-8" r="3.1" fill="#102746" stroke="${COLORS.cyan}" stroke-width="1"/>
    <path d="M-10.2 -10.2v4.4M-12.4 -8h4.4" stroke="${COLORS.cyan}" stroke-width=".7" opacity=".8"/>
  </g>
  <g id="iceBomb">
    <ellipse cy="8" rx="7.5" ry="2.4" fill="#000" opacity=".32"/>
    <circle r="7.2" fill="#102846" stroke="${COLORS.ice}" stroke-width="1.2"/>
    <circle cx="-2.2" cy="-2.2" r="2.1" fill="#ffffff" opacity=".28"/>
    <path d="M-4.2 1.6Q0 -2.8 4.2 1.6" fill="none" stroke="${COLORS.cyan}" stroke-width=".9" opacity=".8"/>
    <path d="M-3.2 2.8h6.4M0 -.4v6.4" stroke="${COLORS.ice}" stroke-width=".65" opacity=".55"/>
    <path d="M2.2 -6.6Q4.6 -11 7.8 -10.2" fill="none" stroke="${COLORS.pink}" stroke-width="1.6" stroke-linecap="round"/>
    <circle cx="8.3" cy="-10.4" r="2" fill="${COLORS.pink}">
      <animate attributeName="r" values="1.3;2.3;1.3" dur=".42s" repeatCount="indefinite"/>
      <animate attributeName="opacity" values=".6;1;.6" dur=".42s" repeatCount="indefinite"/>
    </circle>
  </g>
  <g id="snowflake" fill="none" stroke="${COLORS.cyan}" stroke-width=".8" stroke-linecap="round">
    <path d="M0-4v8M-3.5-2l7 4M-3.5 2l7-4"/>
  </g>
  <pattern id="scanlines" width="4" height="4" patternUnits="userSpaceOnUse">
    <path d="M0 3.5h4" stroke="#ffffff" stroke-opacity=".018"/>
  </pattern>
</defs>`;
}

function renderBackground(model) {
  const snow = [];
  const positions = [
    [94, 20, 1.0, 13],
    [212, 58, .8, 17],
    [334, 18, 1.2, 21],
    [508, 52, .7, 15],
    [656, 24, 1.0, 19],
    [812, 60, .8, 23],
    [934, 16, 1.1, 14],
    [1074, 48, .9, 18],
    [1132, 92, .75, 20],
    [36, 146, .65, 16],
    [1150, 168, .7, 22],
    [22, 218, .8, 19],
  ];

  positions.forEach(([x, y, scale, duration], index) => {
    snow.push(
      `<g>
        <animateTransform attributeName="transform" type="translate" values="${x} ${y};${x + (index % 2 ? 8 : -8)} ${y + 7};${x} ${y}" dur="${duration + 3}s" begin="-${index}s" repeatCount="indefinite"/>
        <g transform="scale(${scale})" opacity=".2">
          <use href="#snowflake"/>
          <animate attributeName="opacity" values=".1;.55;.1" dur="${duration + index * 0.7}s" begin="-${index * 0.9}s" repeatCount="indefinite"/>
        </g>
      </g>`,
    );
  });

  return `<rect width="${WIDTH}" height="${HEIGHT}" fill="url(#bg)"/>
  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#scanlines)"/>
  ${snow.join('\n  ')}
  <path d="M28 60H1152" stroke="${COLORS.panelStroke}" stroke-width=".7" opacity=".55"/>
  <path d="M28 60H320" stroke="${COLORS.cyan}" stroke-width=".9" opacity=".85"/>
  <path d="M28 60H196" stroke="${COLORS.pink}" stroke-width=".9" opacity=".35"/>`;
}

function renderHeader(model) {
  const bestLabel = model.best.count > 0 ? shortDate(model.best.date) : 'NO COMMITS';
  return `<g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace">
  <g transform="translate(29 27)">
    <g stroke="${COLORS.cyan}" stroke-width="1.1" stroke-linecap="round">
      <path d="M0-8V8M-7-4L7 4M-7 4L7-4M-3.4-7.2L3.4 7.2M3.4-7.2L-3.4 7.2"/>
    </g>
    <circle r="2.2" fill="${COLORS.bg0}" stroke="${COLORS.cyan}" stroke-width=".8"/>
  </g>
  <text x="46" y="31" fill="${COLORS.text}" font-size="16" font-weight="700" letter-spacing="2.6">CYN BOMBER</text>
  <text x="47" y="47" fill="${COLORS.muted}" font-size="7.2" letter-spacing="1.15">@${escapeXml(username)} // CONTRIBUTION CALENDAR DEMOLITION</text>
  <text x="388" y="23" fill="${COLORS.faint}" font-size="6.6" letter-spacing="1.7">MISSION LOG</text>
  <g font-size="10.2" letter-spacing=".55" fill="#c9f7ff">
    ${renderHud(model)}
  </g>
  <g text-anchor="middle">
    <g>
      <text x="790" y="30" fill="${COLORS.text}" font-size="17" font-weight="700">${model.total}</text>
      <text x="790" y="45" fill="${COLORS.muted}" font-size="6.4" letter-spacing="1.25">CONTRIBUTIONS</text>
    </g>
    <g>
      <text x="930" y="30" fill="${COLORS.text}" font-size="17" font-weight="700">${model.activeDays}</text>
      <text x="930" y="45" fill="${COLORS.muted}" font-size="6.4" letter-spacing="1.25">ACTIVE DAYS</text>
    </g>
    <g>
      <text x="1070" y="30" fill="${model.best.count >= 10 ? COLORS.pink : COLORS.text}" font-size="17" font-weight="700">${model.best.count}</text>
      <text x="1070" y="45" fill="${COLORS.muted}" font-size="6.4" letter-spacing="1.25">BEST DAY</text>
    </g>
  </g>
  <g stroke="${COLORS.panelStroke}" stroke-width=".7" opacity=".7">
    <path d="M856 17V48M998 17V48"/>
  </g>
  <text x="1070" y="55" fill="${COLORS.faint}" font-size="5.8" text-anchor="middle" letter-spacing=".9">${bestLabel}</text>
</g>`;
}

function renderHud(model) {
  const d = model.duration;
  const groups = [];

  groups.push(`<g opacity="0">
    <animate attributeName="opacity" dur="${d}s" repeatCount="indefinite" calcMode="discrete" keyTimes="${keyTimes([0, 0.001, PRE - 0.08, PRE - 0.03, d], d)}" values="0;1;1;0;0"/>
    <text x="398" y="43">SCANNING ${escapeXml(model.firstDate)} → ${escapeXml(model.lastDate)}</text>
  </g>`);

  model.bombs.forEach((bomb) => {
    const start = bomb.start + 0.1;
    const end = bomb.boom + 0.1;
    const opacity = keyTimes([0, start, end, d], d);
    groups.push(`<g opacity="0">
      <animate attributeName="opacity" dur="${d}s" repeatCount="indefinite" calcMode="discrete" keyTimes="${opacity}" values="0;1;0;0"/>
      <text x="398" y="43">${String(bomb.number).padStart(2, '0')}/${String(model.bombs.length).padStart(2, '0')} · ${bomb.date} · ${bomb.count} ${bomb.count === 1 ? 'CONTRIBUTION' : 'CONTRIBUTIONS'}</text>
    </g>`);
  });

  const pushStart = model.rebuildStart - 0.1;
  const pushEnd = model.rebuildEnd + 0.25;
  groups.push(`<g opacity="0">
    <animate attributeName="opacity" dur="${d}s" repeatCount="indefinite" calcMode="discrete" keyTimes="${keyTimes([0, pushStart, pushEnd, d], d)}" values="0;1;0;0"/>
    <text x="398" y="43">PUSHING ${model.activeDays} CONTRIBUTION BLOCKS…</text>
  </g>`);

  const syncStart = model.rebuildEnd + 0.35;
  groups.push(`<g opacity="0">
    <animate attributeName="opacity" dur="${d}s" repeatCount="indefinite" calcMode="discrete" keyTimes="${keyTimes([0, syncStart, d - 0.25, d], d)}" values="0;1;0;0"/>
    <text x="398" y="43" fill="${COLORS.cyan}">SYNCED · ${model.activeDays} BLOCKS RESTORED</text>
  </g>`);

  return `<text x="386" y="43" fill="${COLORS.cyan}" opacity=".72">&gt;</text>
    ${groups.join('\n    ')}`;
}

function renderMonthLabels(model) {
  return model.monthLabels
    .map(
      (month) =>
        `<text x="${month.x}" y="69" fill="${COLORS.faint}" font-size="6.1" letter-spacing=".8" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${month.label}</text>`,
    )
    .join('\n');
}

function renderBoard(model) {
  const boardW = model.cols * PITCH - GAP;
  const boardH = ROWS * PITCH - GAP;
  const slots = [];
  const tiles = [];

  for (const cell of model.cells) {
    const x = BOARD_X + cell.col * PITCH;
    const y = BOARD_Y + cell.row * PITCH;
    const opacity = cell.inRange ? (cell.future ? 0.24 : 0.44) : 0.15;
    slots.push(
      `<rect x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="3" fill="${COLORS.empty}" stroke="${COLORS.emptyStroke}" stroke-width=".55" opacity="${opacity}"/>`,
    );
  }

  for (const cell of model.activeCells) {
    const x = BOARD_X + cell.col * PITCH;
    const y = BOARD_Y + cell.row * PITCH;
    const fill = COLORS[`tile${Math.min(4, Math.max(1, cell.level))}`];
    const glow = cell.level >= 4 ? 0.6 : cell.level >= 3 ? 0.28 : 0.12;
    const clearAt = cell.clearAt;
    const rebuildAt = cell.rebuildAt;
    const times = [0, clearAt, clearAt + 0.13, rebuildAt, rebuildAt + 0.32, model.duration];
    const values = ['1', '1', '0', '0', '1', '1'];

    tiles.push(`<g opacity="1">
      <title>${cell.date}: ${cell.count} ${cell.count === 1 ? 'contribution' : 'contributions'}</title>
      <animate attributeName="opacity" dur="${model.duration}s" repeatCount="indefinite" calcMode="linear" keyTimes="${keyTimes(times, model.duration)}" values="${values.join(';')}"/>
      <rect x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="3" fill="${fill}" stroke="#0a1428" stroke-width=".8"/>
      <rect x="${x + 1}" y="${y + 1}" width="${CELL - 2}" height="${CELL - 2}" rx="2.2" fill="none" stroke="#ffffff" stroke-opacity="${glow}"/>
      <path d="M${x + 4} ${y + 4.2}H${x + CELL - 4}" stroke="#ffffff" stroke-opacity=".17" stroke-width="1" stroke-linecap="round"/>
    </g>`);
  }

  return `<rect x="${BOARD_X - 10}" y="${BOARD_Y - 10}" width="${boardW + 20}" height="${boardH + 20}" rx="9" fill="url(#panel)" stroke="${COLORS.panelStroke}" stroke-width=".9"/>
  <g stroke="${COLORS.cyan}" stroke-width="1.3" stroke-linecap="round" opacity=".75">
    <path d="M${BOARD_X - 4} ${BOARD_Y - 4}v-8h8"/>
    <path d="M${BOARD_X + boardW + 4} ${BOARD_Y - 4}v-8h-8"/>
    <path d="M${BOARD_X - 4} ${BOARD_Y + boardH + 4}v8h8"/>
    <path d="M${BOARD_X + boardW + 4} ${BOARD_Y + boardH + 4}v8h-8"/>
  </g>
  <text x="${BOARD_X - 12}" y="${BOARD_Y + PITCH + 12.5}" fill="${COLORS.faint}" font-size="6" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">MON</text>
  <text x="${BOARD_X - 12}" y="${BOARD_Y + PITCH * 3 + 12.5}" fill="${COLORS.faint}" font-size="6" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">WED</text>
  <text x="${BOARD_X - 12}" y="${BOARD_Y + PITCH * 5 + 12.5}" fill="${COLORS.faint}" font-size="6" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">FRI</text>
  ${renderMonthLabels(model)}
  ${slots.join('\n  ')}
  ${tiles.join('\n  ')}`;
}

function renderRebuildSweep(model) {
  const boardW = model.cols * PITCH - GAP;
  const boardH = ROWS * PITCH - GAP;
  const startX = BOARD_X - 34;
  const endX = BOARD_X + boardW - 33;
  const sweepEnd = model.rebuildStart + REBUILD * 0.84;

  return `<g opacity="0">
    <animate attributeName="opacity" dur="${model.duration}s" repeatCount="indefinite" calcMode="linear" keyTimes="${keyTimes([0, model.rebuildStart, model.rebuildStart + 0.12, sweepEnd - 0.35, sweepEnd, model.duration], model.duration)}" values="0;0;.9;.9;0;0"/>
    <rect x="${startX}" y="${BOARD_Y}" width="34" height="${boardH}" fill="url(#sweep)">
      <animate attributeName="x" dur="${model.duration}s" repeatCount="indefinite" calcMode="linear" keyTimes="${keyTimes([0, model.rebuildStart, sweepEnd, model.duration], model.duration)}" values="${startX};${startX};${endX};${endX}"/>
    </rect>
    <rect x="${startX + 33}" y="${BOARD_Y}" width="1.2" height="${boardH}" fill="#ffffff" opacity=".85">
      <animate attributeName="x" dur="${model.duration}s" repeatCount="indefinite" calcMode="linear" keyTimes="${keyTimes([0, model.rebuildStart, sweepEnd, model.duration], model.duration)}" values="${startX + 33};${startX + 33};${endX + 33};${endX + 33}"/>
    </rect>
  </g>`;
}

function renderBomb(bomb, model) {
  const d = model.duration;
  const dropNorm = bomb.drop;
  const plantNorm = bomb.plant;
  const boomNorm = bomb.boom;
  const flightMid = dropNorm + (plantNorm - dropNorm) * 0.42;
  const flightLate = dropNorm + (plantNorm - dropNorm) * 0.78;
  const peakY = Math.min(LANE_Y - 18, bomb.targetY) - (bomb.mega ? 58 : 42);
  const midX = (bomb.charX + bomb.targetX) / 2;
  const startY = LANE_Y - 20;
  const pathTimes = [0, dropNorm, flightMid, flightLate, plantNorm, d];
  const pathValues = [
    `${bomb.charX} ${startY}`,
    `${bomb.charX} ${startY}`,
    `${midX} ${peakY}`,
    `${bomb.targetX - 8} ${bomb.targetY - 18}`,
    `${bomb.targetX} ${bomb.targetY}`,
    `${bomb.targetX} ${bomb.targetY}`,
  ];
  const opacityTimes = keyTimes([0, dropNorm, boomNorm, d], d);

  return `<g opacity="0">
    <animate attributeName="opacity" dur="${d}s" repeatCount="indefinite" calcMode="discrete" keyTimes="${opacityTimes}" values="0;1;0;0"/>
    <g>
      <animateTransform attributeName="transform" type="translate" dur="${d}s" repeatCount="indefinite" calcMode="linear" keyTimes="${keyTimes(pathTimes, d)}" values="${pathValues.join(';')}"/>
      <g>
        <animateTransform attributeName="transform" type="rotate" values="0;180;360" dur="1.6s" repeatCount="indefinite"/>
        <use href="#iceBomb"/>
      </g>
    </g>
  </g>`;
}

function renderBlast(bomb, model) {
  const d = model.duration;
  const t = bomb.boom;
  const width = bomb.mega ? 84 : 58;
  const boardH = ROWS * PITCH - GAP;
  const core = bomb.mega ? COLORS.pink : '#ffffff';
  const spikePaths = [];
  const shardCount = bomb.mega ? 10 : 6;

  for (let i = 0; i < shardCount; i += 1) {
    const angle = (Math.PI * 2 * i) / shardCount + (bomb.index % 3) * 0.18;
    const distance = (bomb.mega ? 30 : 21) + (i % 2) * 8;
    const x = Math.cos(angle) * distance;
    const y = Math.sin(angle) * distance * 0.62;
    const size = 3 + (i % 3) * 1.6;
    spikePaths.push(
      `<path d="M${x} ${y - size}L${x + size * .55} ${y}L${x} ${y + size}L${x - size * .55} ${y}Z" fill="${i % 2 ? core : COLORS.cyan}" opacity=".85"/>`,
    );
  }

  return `<g clip-path="url(#arenaClip)">
  <g opacity="0" transform="translate(${bomb.blastX} ${BOARD_Y})">
    <animate attributeName="opacity" dur="${d}s" repeatCount="indefinite" calcMode="linear" keyTimes="${keyTimes([0, t - 0.001, t, t + 0.09, t + 0.42, d], d)}" values="0;0;.96;.66;0;0"/>
    <g>
      <animateTransform attributeName="transform" type="scale" dur="${d}s" repeatCount="indefinite" calcMode="linear" keyTimes="${keyTimes([0, t, t + 0.16, d], d)}" values=".16 .05;.3 .1;1.06 1;.92 1"/>
      <rect x="${-width / 2}" y="0" width="${width}" height="${boardH}" fill="url(#icePillar)"/>
      <rect x="-2" y="0" width="4" height="${boardH}" fill="${core}" opacity=".9"/>
      <rect x="-4" y="${bomb.targetY - BOARD_Y - 1.5}" width="8" height="3" fill="#ffffff"/>
      <path d="M${-width / 2 - 7} 14l10 18-7 24 11 22-8 28 9 20" fill="none" stroke="${COLORS.cyan}" stroke-width="1.4" opacity=".7"/>
      <path d="M${width / 2 + 7} 8l-11 20 8 22-10 24 8 30-7 18" fill="none" stroke="${COLORS.pink}" stroke-width="1" opacity=".55"/>
    </g>
  </g>
  <g opacity="0" transform="translate(${bomb.blastX} ${bomb.targetY})">
    <animate attributeName="opacity" dur="${d}s" repeatCount="indefinite" calcMode="linear" keyTimes="${keyTimes([0, t - 0.001, t, t + 0.08, t + 0.5, d], d)}" values="0;0;.82;.3;0;0"/>
    <g>
      <animateTransform attributeName="transform" type="scale" dur="${d}s" repeatCount="indefinite" calcMode="linear" keyTimes="${keyTimes([0, t, t + 0.44, d], d)}" values=".2;2.5;2.9;2.9"/>
      <ellipse rx="${bomb.mega ? 15 : 10}" ry="${bomb.mega ? 8 : 5.5}" fill="none" stroke="${bomb.mega ? COLORS.pink : COLORS.ice}" stroke-width="1.25"/>
    </g>
    <circle r="${bomb.mega ? 28 : 17}" fill="url(#${bomb.mega ? 'megaGlow' : 'targetGlow'})" opacity=".38"/>
    <rect x="${-width / 2}" y="-1" width="${width}" height="2" fill="#ffffff" opacity=".75"/>
    ${spikePaths.join('')}
  </g>
  </g>`;
}

function renderCharacter(model) {
  const d = model.duration;
  const xFrames = [[0, -48]];

  if (model.bombs.length === 0) {
    xFrames.push([PRE + 1.2, BOARD_X + 60]);
  } else {
    model.bombs.forEach((bomb) => {
      xFrames.push([bomb.arrive, bomb.charX]);
      xFrames.push([bomb.leave, bomb.charX]);
    });

    const lastBomb = model.bombs[model.bombs.length - 1];
    xFrames.push([model.rebuildStart + 1.15, lastBomb.charX]);
  }

  xFrames.push([model.rebuildStart + 3.1, WIDTH + 60]);
  xFrames.push([d, WIDTH + 60]);

  const times = xFrames.map(([time]) => time);
  const values = xFrames.map(([, x]) => `${x} ${LANE_Y}`);
  const jumpStart = model.rebuildStart + 0.4;
  const jumpTimes = [0, jumpStart, jumpStart + 0.2, jumpStart + 0.42, jumpStart + 0.62, jumpStart + 0.86, d];
  const jumpValues = ['0 0', '0 0', '0 -15', '0 0', '0 -7', '0 0', '0 0'];

  return `<g>
    <animateTransform attributeName="transform" type="translate" dur="${d}s" repeatCount="indefinite" calcMode="linear" keyTimes="${keyTimes(times, d)}" values="${values.join(';')}"/>
    <g>
      <animateTransform attributeName="transform" type="translate" values="0 0;0 -1.3;0 0" dur=".58s" repeatCount="indefinite"/>
      <g>
        <animateTransform attributeName="transform" type="translate" dur="${d}s" repeatCount="indefinite" calcMode="spline" keyTimes="${keyTimes(jumpTimes, d)}" values="${jumpValues.join(';')}" keySplines=".5 0 .5 1;.5 0 .5 1;.5 0 .5 1;.5 0 .5 1;.5 0 .5 1;.5 0 .5 1"/>
        <g transform="scale(1.04)">
          <use href="#snowfox"/>
        </g>
      </g>
    </g>
  </g>`;
}

function renderFooter(model) {
  return `<g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace">
    <path d="M${BOARD_X - 10} 230H${BOARD_X + model.cols * PITCH - GAP + 10}" stroke="${COLORS.panelStroke}" stroke-width=".65" stroke-dasharray="2 5" opacity=".65"/>
    <text x="${BOARD_X - 10}" y="256" fill="${COLORS.faint}" font-size="6.2" letter-spacing="1.1">${String(model.bombs.length).padStart(2, '0')} TARGETS // ${model.activeDays} ACTIVE DAYS</text>
    <text x="${BOARD_X + model.cols * PITCH - GAP + 10}" y="256" fill="${COLORS.faint}" font-size="6.2" text-anchor="end" letter-spacing=".9">@${escapeXml(username)} · ${escapeXml(model.firstDate)} → ${escapeXml(model.lastDate)}</text>
    <g transform="translate(${WIDTH - 30} 22)" opacity=".55">
      <rect x="-8" y="-8" width="16" height="16" rx="4" fill="none" stroke="${COLORS.cyan}" stroke-width=".7"/>
      <path d="M-3 0h6M0-3v6" stroke="${COLORS.cyan}" stroke-width=".8"/>
    </g>
  </g>`;
}

function renderSvg(model) {
  const boardW = model.cols * PITCH - GAP;
  const boardH = ROWS * PITCH - GAP;
  const description = `@${username}: ${model.total} contributions across ${model.activeDays} active days. Bombs placed on real contribution days clear the calendar, then a git push wave rebuilds it.`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-labelledby="title desc">
<title id="title">Cyn Bomber — ${escapeXml(username)} contribution calendar</title>
<desc id="desc">${escapeXml(description)}</desc>
${renderStyles(model)}
${renderBackground(model)}
${renderHeader(model)}
${renderBoard(model)}
${renderRebuildSweep(model)}
${model.bombs.map((bomb) => renderBomb(bomb, model)).join('\n')}
${model.bombs.map((bomb) => renderBlast(bomb, model)).join('\n')}
${renderCharacter(model)}
${renderFooter(model)}
<rect x="${BOARD_X - 10}" y="${BOARD_Y - 10}" width="${boardW + 20}" height="${boardH + 20}" rx="9" fill="none" stroke="${COLORS.cyan}" stroke-width=".5" opacity=".15"/>
</svg>`;
}

async function main() {
  const html = await loadHtml();
  const cells = parseContributions(html);
  const model = buildModel(cells);
  const svg = renderSvg(model);

  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, svg, 'utf8');

  console.log(`Wrote ${outputPath}`);
  console.log(
    `${username}: ${model.total} contributions · ${model.activeDays} active days · ${model.bombs.length} bomb targets · ${normalize(model.duration, 1)}s loop`,
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
