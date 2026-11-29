// Plain-language activity log entries. Pure, so it can be tested. The server decides which changes are worth recording:
// money, bookings, prices, settings and blocked attempts. Routine room cleaning and chat are left out.
export const nairaText = (kobo) => '₦' + (kobo / 100).toLocaleString('en-NG', { maximumFractionDigits: 2 });

/** ctx: { roomOf(bookingId) -> room number or '?' } */
export function describeOp({ user, tbl, rec, old, denied }, ctx) {
  const room = (bid) => `room ${ctx.roomOf(bid)}`;
  if (denied) {
    if (!['entries', 'rooms', 'config', 'rules', 'bookings', 'shifts'].includes(tbl)) return null;
    return { action: 'blocked', text: `${user.name} (${user.role}) tried to change ${tbl} but was not allowed to.` };
  }
  switch (tbl) {
    case 'entries': {
      if (!old) {
        if (rec.id.startsWith('tax-')) return { action: 'charge', text: `${user.name} added ${rec.label} ${nairaText(rec.amount)} to ${room(rec.bookingId)}.` };
        return rec.kind === 'payment'
          ? { action: 'payment', text: `${user.name} recorded ${rec.method ?? ''} payment ${nairaText(rec.amount)} for ${room(rec.bookingId)}${rec.ref ? ` (ref ${rec.ref})` : ''}.`.replace('  ', ' ') }
          : { action: 'charge', text: `${user.name} charged ${nairaText(rec.amount)} (${rec.label}) to ${room(rec.bookingId)}.` };
      }
      if (old.amount === rec.amount && old.label === rec.label && old.method === rec.method && old.kind === rec.kind) return null;
      return { action: 'edit', text: `${user.name} changed a ${old.kind} on ${room(rec.bookingId)} from ${nairaText(old.amount)} (${old.label}) to ${nairaText(rec.amount)} (${rec.label}).` };
    }
    case 'bookings': {
      if (!old) return { action: 'booking', text: `${user.name} made a booking for room ${ctx.roomOfRoom(rec.roomId)}, ${rec.checkIn} to ${rec.checkOut}.` };
      const r = `room ${ctx.roomOfRoom(rec.roomId)}`;
      if (old.status !== rec.status) {
        const verb = { in: 'checked in', out: 'checked out', cancelled: 'CANCELLED', reserved: 'set back to reserved' }[rec.status] ?? rec.status;
        return { action: rec.status === 'cancelled' ? 'cancel' : 'stay', text: `${user.name} ${verb} the guest in ${r}.` };
      }
      if (old.roomId !== rec.roomId) return { action: 'booking', text: `${user.name} moved a booking from room ${ctx.roomOfRoom(old.roomId)} to ${r}.` };
      if (old.checkIn !== rec.checkIn || old.checkOut !== rec.checkOut) return { action: 'booking', text: `${user.name} changed dates for ${r} to ${rec.checkIn} – ${rec.checkOut}.` };
      if (old.rate !== rec.rate) return { action: 'booking', text: `${user.name} changed the nightly rate for ${r} from ${nairaText(old.rate)} to ${nairaText(rec.rate)}.` };
      return null;
    }
    case 'rooms': {
      if (!old) return { action: 'setup', text: `${user.name} added room ${rec.number} (${rec.type}) at ${nairaText(rec.rate)}.` };
      if (old.rate !== rec.rate) return { action: 'price', text: `${user.name} changed room ${rec.number} price from ${nairaText(old.rate)} to ${nairaText(rec.rate)}.` };
      if (!!old.retired !== !!rec.retired) return { action: 'setup', text: `${user.name} ${rec.retired ? 'removed' : 'restored'} room ${rec.number}.` };
      if (old.status !== rec.status && (rec.status === 'ooo' || old.status === 'ooo')) return { action: 'setup', text: `${user.name} ${rec.status === 'ooo' ? 'took room ' + rec.number + ' out of order' : 'put room ' + rec.number + ' back in service'}.` };
      return null;
    }
    case 'rules': return { action: 'price', text: `${user.name} ${old ? 'changed' : 'added'} season rate "${rec.name}" (${rec.pct > 0 ? '+' : ''}${rec.pct}%, ${rec.start} to ${rec.end})${rec.retired ? ' and removed it' : ''}.` };
    case 'config': return rec.id === 'tax' ? { action: 'setup', text: `${user.name} changed tax settings (${rec.mode}, VAT ${rec.vatPct}%, service ${rec.servicePct}%).` } : null;
    case 'shifts': {
      if (rec.counted == null || old?.counted === rec.counted) return null;
      return { action: 'cash', text: `${user.name} counted cash ${nairaText(rec.counted)} for ${rec.day} (opening float ${nairaText(rec.openingFloat)}).` };
    }
    case 'guests': return rec.anonymisedAt && !old?.anonymisedAt ? { action: 'privacy', text: `${user.name} removed a guest's personal details.` } : null;
    default: return null;
  }
}
