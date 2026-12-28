// Run clock from an external timing system.
//
// The timing system connects to this server as a Socket.io client (default namespace "/",
// same address and port as the web UI) and sends, once per second:
//
//   event:   "clock:time"
//   payload: { "seconds": 34 }                                   minimal
//            { "seconds": 34, "total": 45, "running": true,       full
//              "source": "timing-1" }
//            34  or  "34"                                         shorthand, same as { "seconds": 34 }
//
//   seconds  integer 0–3599, time left in the run (only whole seconds are used;
//            a decimal value such as 33.6 is rounded up to 34)
//   total    optional, the run time in seconds (e.g. 45); gives the length of the time bar.
//            Without it the overlay uses the highest value seen since the countdown restarted.
//   running  optional, default true; false = clock stopped (the last time stays on screen)
//   source   optional, name of the sender, shown on the Streaming page
//   { "seconds": null } clears the clock from the overlays.
//
// The server checks the message and sends it on to every browser (overlays, Streaming page) as
//
//   event:   "overlay:clock"
//   payload: { "seconds": 34, "total": 45, "running": true, "source": "timing-1",
//              "received_at": "2026-10-28T08:15:02.120Z" }      (seconds null = cleared)
//
// An acknowledgement callback, when the sender passes one, gets { ok: true } or { ok: false, error }.
function parseClock(payload) {
  let p = payload;
  if (typeof p === 'number' || typeof p === 'string') p = { seconds: p };
  if (!p || typeof p !== 'object' || Array.isArray(p)) return { error: 'payload must be an object, a number or a numeric string' };

  let seconds = p.seconds;
  if (seconds === null) {
    return { clock: { seconds: null, total: null, running: false, source: cleanSource(p.source) } };
  }
  if (typeof seconds === 'string') seconds = seconds.trim() === '' ? NaN : Number(seconds);
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0 || seconds > 3599) {
    return { error: '"seconds" must be a number from 0 to 3599' };
  }
  let total = p.total;
  if (total !== undefined && total !== null) {
    total = Number(total);
    if (!Number.isFinite(total) || total < 1 || total > 3599) return { error: '"total" must be a number from 1 to 3599' };
    total = Math.ceil(total);
  } else total = null;
  if (p.running !== undefined && typeof p.running !== 'boolean') return { error: '"running" must be true or false' };

  return {
    clock: {
      seconds: Math.ceil(seconds),
      total,
      running: p.running !== false,
      source: cleanSource(p.source)
    }
  };
}

function cleanSource(s) {
  return typeof s === 'string' && s.trim() ? s.trim().slice(0, 60) : null;
}

class RunClock {
  constructor() {
    this.last = null;
  }

  // Returns the message to broadcast, or { error }.
  receive(payload) {
    const { clock, error } = parseClock(payload);
    if (error) return { error };
    this.last = { ...clock, received_at: new Date().toISOString() };
    return { clock: this.last };
  }
}

module.exports = { RunClock, parseClock };
