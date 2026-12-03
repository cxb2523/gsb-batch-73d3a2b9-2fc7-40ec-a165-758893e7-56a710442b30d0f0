// Seat layout, prices, show metadata and shared booking state for the
// seat-selection page (index.html).
//
// The geometry is no longer a single hard-coded hall: `bootstrapFromUrl()`
// resolves the `show` query parameter through the SAME data source as the
// listing page (src/shows/data.js -> showsFor), builds the seat model from
// that show's hall dimensions / sold pattern / price, and `switchShowById()`
// rebuilds the shared `seats` / `rows` arrays in place when the user switches
// session (time chips) or falls back to the default show.
//
// The arrays keep their identity (they are `export const` and every consumer
// imports the same reference); their contents are replaced in place so the
// Three.js hall can rebuild its instanced geometry from the new model.

import { MOVIE, showsFor, resolveShow, defaultShow, parseSeatLabels,
         siblingShows, fmtTime } from './shows/data.js';

export const CATS = {
  classic:  { name: 'Classic',  price: 240 },
  prime:    { name: 'Prime',    price: 380 },
  recliner: { name: 'Recliner', price: 650 },
};
// Canonical row letters, matching src/shows/data.js ROWS ('I' is skipped).
export const ROW_LETTERS = 'ABCDEFGHJKLMNOP';
export const fmt = n => '₹' + n.toLocaleString('en-IN');

export const PITCH = 0.64, AISLE = 1.15;    // metres, standard seats
export const REC_PITCH = 0.8;               // recliner pitch

// Deterministic RNG used for decorative detail (audience silhouettes, QR).
// The sold pattern itself now comes from the resolved show's hall data.
let seed = 7;
export const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
export const reseed = n => { seed = n; };

export const seats = [];   // flat list of the CURRENT show's seats
export const rows = [];    // {id, cat, y, z, depth, seats[], blocks:[[seat]]}

export const state = { tickets: 2, sel: [], hover: null, hoverGroup: null, mode: 'map', timeI: 2 };

// Everything the panel header, preview bar and checkout card need about the
// active show. Updated in place by buildSeatModel().
export const booking = {
  show: null,                 // resolved show object from src/shows/data.js
  title: MOVIE.title,
  cert: MOVIE.cert,
  day: 18,
  dateShort: 'Fri 18 Dec',   // e.g. "Fri 18 Dec"
  dateLong: 'Fri, 18 Dec',   // e.g. "Fri, 18 Dec"
  timeLabel: '08:30 PM',
  format: 'IMAX 3D',
  chain: 'Aurora Cinemas',
  cinemaName: 'Palladium Square',
  area: 'Lower Parel',
  hallName: 'Audi 3',
  catKey: 'prime',
  catName: 'Prime',
  price: 380,                // per-ticket price from the listing data
  siblings: [],              // other sessions at the same cinema/date
  requested: [],             // validated labels from the `seats` query param
  fellBack: false,           // true when the URL show was missing/unknown
};

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function dateLabels(day) {
  const wd = DAY_SHORT[new Date(2026, 11, day).getDay()]; // December 2026
  return { short: `${wd} ${day} Dec`, long: `${wd}, ${day} Dec` };
}

const catKeyFor = catName => {
  const key = String(catName || '').toLowerCase();
  return CATS[key] ? key : 'classic';
};

/**
 * Rebuild the shared seat/row arrays from a listing-page show.
 * Seat ids use the exact label convention of shows/data.js bestSeats
 * (`<ROW_LETTER><globalSeatIndex+1>`, global index counts across blocks),
 * so the `seats` query value maps directly onto model seat ids.
 */
export function buildSeatModel(show) {
  if (!show || !show.hall || !Array.isArray(show.hall.taken)) {
    throw new Error('buildSeatModel: invalid show');
  }
  seats.length = 0;
  rows.length = 0;

  const hall = show.hall;
  const catKey = catKeyFor(show.cat);
  const isRec = catKey === 'recliner';
  const pitch = isRec ? REC_PITCH : PITCH;
  const depth = isRec ? 1.55 : 1.05;
  const rise = isRec ? 0.42 : 0.32;

  let z = 6.2, y = 0;
  for (let r = 0; r < hall.rows; r++) {
    if (r > 0) { z += depth; y += rise; }
    const blocks = hall.blocks;
    const total = blocks.reduce((a, b) => a + b, 0);
    const width = total * pitch + AISLE * (blocks.length - 1);
    const rowId = ROW_LETTERS[r] || `R${r + 1}`;
    const row = { id: rowId, cat: catKey, y, z, depth, seats: [], blocks: [], r };
    let x = -width / 2 + pitch / 2;
    let gx = 0; // global seat index within the row (across aisles)
    blocks.forEach((n, b) => {
      const blk = [];
      for (let i = 0; i < n; i++, gx++) {
        const zz = z + x * x * 0.018; // gentle arc away from the screen
        const id = `${rowId}${gx + 1}`;
        const s = {
          id, row, num: gx + 1, gx, block: b, bi: i,
          cat: catKey, catName: show.cat || CATS[catKey].name, price: show.price,
          rec: isRec, x, y, z: zz,
          yaw: Math.atan2(x, zz + 14),
          idx: seats.length,
          taken: !!(hall.taken[r] && hall.taken[r][gx]),
          // `best` is intentionally absent until markBest() runs.
        };
        seats.push(s);
        row.seats.push(s);
        blk.push(s);
        x += pitch;
      }
      row.blocks.push(blk);
      x += AISLE; // aisle between blocks
    });
    rows.push(row);
  }

  const dl = dateLabels(show.day);
  booking.show = show;
  booking.title = MOVIE.title;
  booking.cert = MOVIE.cert;
  booking.day = show.day;
  booking.dateShort = dl.short;
  booking.dateLong = dl.long;
  booking.timeLabel = fmtTime(show.mins);
  booking.format = show.format;
  booking.chain = show.cinema.chain;
  booking.cinemaName = show.cinema.name;
  booking.area = show.cinema.area;
  booking.hallName = show.screenName || `Screen ${show.screen}`;
  booking.catKey = catKey;
  booking.catName = show.cat || CATS[catKey].name;
  booking.price = show.price;
  booking.siblings = siblingShows(show);
  state.showId = show.id;
  state.timeI = Math.max(0, booking.siblings.findIndex(s => s.id === show.id));
  return booking;
}

/**
 * Resolve the initial show from the page URL.
 * - valid `show` id  -> that show (same data source as shows.html)
 * - missing/unknown  -> the featured default 20:30 PM show (never a white screen)
 * The validated `seats` labels are stored on booking.requested; the caller
 * (seatMap.js) decides whether they are still sellable and selects them.
 */
export function bootstrapFromUrl(search = location.search) {
  const q = new URLSearchParams(search);
  const showParam = q.get('show');
  let show = showParam ? resolveShow(showParam) : null;
  booking.fellBack = !show;
  if (!show) show = defaultShow();
  if (!show) {
    // Last-resort built-in hall (mirrors the original hard-coded layout) so
    // the page can never white-screen if the data module is somehow empty.
    show = {
      id: 'builtin-default', cinema: { id: 'aur-lp', chain: 'Aurora Cinemas', name: 'Palladium Square', area: 'Lower Parel' },
      day: 18, mins: 20 * 60 + 30, format: 'IMAX 3D', lang: 'English', screen: 3, screenName: 'Audi 3',
      cat: 'Prime', price: 380,
      hall: { rows: 9, blocks: [4, 10, 4], width: 18,
        taken: Array.from({ length: 9 }, () => Array.from({ length: 18 }, () => false)) },
    };
    booking.fellBack = true;
  }
  buildSeatModel(show);
  booking.requested = parseSeatLabels(show, q.get('seats'));
  // The listing page sends one recommendation per chosen seat count; follow
  // that count so the stepper and the group-selection logic agree.
  if (booking.requested.length >= 1 && booking.requested.length <= 8) {
    state.tickets = booking.requested.length;
  }
  return { show, requested: booking.requested, fellBack: booking.fellBack, showParam };
}

/**
 * Switch the active show in place (time chips / external orchestration).
 * Rebuilds the model; selection state is reset by the caller (seatMap)
 * together with the Three.js hall rebuild. Returns the new show or null.
 */
export function switchShowById(id) {
  const show = resolveShow(id);
  if (!show) return null;
  buildSeatModel(show);
  booking.requested = [];
  state.sel = [];
  state.hoverGroup = null;
  return show;
}

// Backwards-compatible showtime list (the original fixed chips). The UI now
// renders booking.siblings from the resolved show; this export stays for any
// external/reference use and documents the original default slot order.
export const TIMES = [['10:15 AM', 'IMAX 2D'], ['01:40 PM', 'IMAX 2D'], ['08:30 PM', 'IMAX 3D'], ['10:55 PM', '4DX', 1], ['11:50 PM', 'IMAX 2D', 1]];

export function groupLabel(arr) {
  if (!arr.length) return '';
  const nums = arr.map(s => s.num).sort((a, b) => a - b);
  return `Row ${arr[0].row.id} · ${nums.length > 1 ? `${nums[0]}–${nums[nums.length - 1]}` : nums[0]}`;
}
export function findGroup(s) {
  if (!s || s.taken) return null;
  const blk = s.row.blocks[s.block], n = state.tickets;
  if (n > blk.length) return null;
  for (let k = 0; k < n; k++) {
    const start = s.bi - k;
    if (start < 0 || start + n > blk.length) continue;
    const g = blk.slice(start, start + n);
    if (g.every(q => !q.taken)) return g;
  }
  return null;
}
export const selSeats = () => state.sel.map(id => seats.find(s => s.id === id)).filter(Boolean);

// Bootstrap immediately on module load: scene.js (imported before seatMap)
// reads the already-built model for its initial instanced hall.
export const boot = bootstrapFromUrl();
