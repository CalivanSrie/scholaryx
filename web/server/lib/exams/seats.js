'use strict';

function assignSeats(students, rooms, adjust = new Map()) {
  const ordered = [...students].sort((a, b) => String(a.studentId || '').localeCompare(String(b.studentId || '')) || a.id.localeCompare(b.id));
  const left = rooms.map((r) => ({ room: r, free: Number(r.capacity) || 0, next: 1 }));
  const assistRooms = left.filter((r) => r.room.assist === true);
  const plainRooms = left.filter((r) => r.room.assist !== true);
  const out = [];
  const place = (s, order) => {
    const a = adjust.get(s.id) || {};
    const spot = order.find((r) => r.free > 0);
    const seat = { userId: s.id, room: spot ? spot.room.room : null, seat: spot ? spot.next : null, extraMinutes: Number(a.extraMinutes) || 0, separateRoom: a.separateRoom === true };
    if (spot) {
      spot.free -= 1;
      spot.next += 1;
    }
    out.push(seat);
  };
  const separate = ordered.filter((s) => (adjust.get(s.id) || {}).separateRoom === true);
  const others = ordered.filter((s) => (adjust.get(s.id) || {}).separateRoom !== true);
  for (const s of separate) place(s, [...assistRooms, ...plainRooms]);
  for (const s of others) place(s, [...plainRooms, ...assistRooms]);
  return out;
}

module.exports = { assignSeats };
