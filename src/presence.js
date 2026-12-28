// Which judge tablets are connected. A judge tablet says which judge it is
// (`judge:hello` { slot }) each time its Socket.io connection opens; the
// connection's ping (server.js) notices a closed page or a lost network within
// about 10 seconds. Every change is broadcast as `judges:presence`:
//   { judges: { 1: { count, since }, 2: …, 3: … } }
// count = connected tablets for that judge (2+ = more than one tablet open);
// since = when the judge's last tablet went away (null while connected, or
// if it hasn't connected since the server started).
class Presence {
  constructor() {
    this.sockets = new Map();   // socket id -> slot
    this.since = { 1: null, 2: null, 3: null };
  }

  snapshot() {
    const judges = {};
    for (const slot of [1, 2, 3]) {
      const count = [...this.sockets.values()].filter((s) => s === slot).length;
      judges[slot] = { count, since: count ? null : this.since[slot] };
    }
    return { judges };
  }

  // Wires a new connection: remembers its judge slot and reports changes.
  attach(io, socket) {
    const broadcast = () => io.emit('judges:presence', this.snapshot());
    socket.emit('judges:presence', this.snapshot());

    socket.on('judge:hello', (data) => {
      const slot = Number(data && data.slot);
      if (![1, 2, 3].includes(slot)) return;
      const old = this.sockets.get(socket.id);
      this.sockets.set(socket.id, slot);
      if (old && old !== slot && ![...this.sockets.values()].includes(old)) this.since[old] = new Date().toISOString();
      broadcast();
    });

    socket.on('disconnect', () => {
      const slot = this.sockets.get(socket.id);
      if (!slot) return;
      this.sockets.delete(socket.id);
      if (![...this.sockets.values()].includes(slot)) this.since[slot] = new Date().toISOString();
      broadcast();
    });
  }
}

module.exports = { Presence };
