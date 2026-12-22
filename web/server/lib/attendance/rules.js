'use strict';

const MARKS = ['present', 'late', 'absent', 'excused'];
const MODES = ['qr', 'manual'];
const COUNTED = ['enrolled', 'audit'];
const SESSION_ID = /^ats_[0-9a-f-]{36}$/;
const MAX_MINUTES = 180;
const CANCEL_MINUTES = 60;

const absencesOf = (t, latesPerAbsence) => (Number(t.absent) || 0) + (latesPerAbsence > 0 ? Math.floor((Number(t.late) || 0) / latesPerAbsence) : 0);
const percentOf = (absences, planned) => (planned > 0 ? Math.trunc((absences * 1000) / planned) / 10 : 0);
const levelOf = (percent, cfg) => (percent > cfg.limitPercent ? 'limit' : percent >= cfg.warnPercent ? 'warn' : 'ok');
const defaultPlanned = (section, cfg) => cfg.weeksPerTerm * Math.max(1, Array.isArray(section && section.schedule) ? section.schedule.length : 0);
const plannedOf = (plan, section, cfg) => (plan && Number(plan.plannedSessions) > 0 ? Number(plan.plannedSessions) : defaultPlanned(section, cfg));
const statusAt = (now, lateAfter) => (now <= Date.parse(lateAfter) ? 'present' : 'late');

function share(t, planned, cfg) {
  const counts = { present: Number(t && t.present) || 0, late: Number(t && t.late) || 0, absent: Number(t && t.absent) || 0, excused: Number(t && t.excused) || 0 };
  const absences = absencesOf(counts, cfg.latesPerAbsence);
  const percent = percentOf(absences, planned);
  return { ...counts, absences, percent, level: levelOf(percent, cfg) };
}

function dayOf(ms, timezone) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

module.exports = { MARKS, MODES, COUNTED, SESSION_ID, MAX_MINUTES, CANCEL_MINUTES, absencesOf, percentOf, levelOf, defaultPlanned, plannedOf, statusAt, share, dayOf };
