'use strict';

const crypto = require('node:crypto');

const ISSUE_ID = /^iss_[0-9a-f-]{36}$/;
const FILE_ID = /^ip_[a-f0-9]{32}$/;
const REF = /^IS-[0-9A-HJKMNP-TV-Z]{8}$/;
const CATEGORY_KEY = /^[a-z][a-z0-9_]{1,29}$/;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const OPEN = ['new', 'assigned', 'in_progress', 'waiting'];
const DONE = ['resolved', 'closed', 'rejected'];
const STATUSES = [...OPEN, ...DONE];
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const STAFF_STATUSES = ['in_progress', 'waiting', 'resolved', 'rejected'];
const NEEDS_NOTE = ['waiting', 'resolved', 'rejected'];
const VIEWS = ['open', 'done', 'all'];
const HOUR = 3600e3;
const DAY = 864e5;
const LIMITS = {
  title: 120, description: 3000, building: 40, room: 40, place: 200, comment: 2000, ratingNote: 500, photos: 5, eventPhotos: 3, unused: 20, reopens: 3, categories: 30, categoryName: 60,
  sla: [1, 2160], autoCloseDays: [1, 90], reopenDays: [1, 90], rateDays: [1, 180], dailyLimit: [1, 50],
};
const SLA_DEFAULT = { low: 168, normal: 72, high: 24, urgent: 4 };

const newRef = () => {
  const bytes = crypto.randomBytes(8);
  return `IS-${Array.from(bytes, (b) => CROCKFORD[b & 31]).join('')}`;
};
const dueAt = (createdAt, sla, priority) => new Date(Date.parse(createdAt) + (sla[priority] || SLA_DEFAULT[priority]) * HOUR).toISOString();
const isOpen = (status) => OPEN.includes(status);
const overdue = (issue, now) => isOpen(issue.status) && now > Date.parse(issue.dueAt);
const statusGroup = (view) => (view === 'open' ? OPEN : view === 'done' ? DONE : null);

module.exports = {
  ISSUE_ID, FILE_ID, REF, CATEGORY_KEY, OPEN, DONE, STATUSES, PRIORITIES, STAFF_STATUSES, NEEDS_NOTE, VIEWS, LIMITS, SLA_DEFAULT, HOUR, DAY, newRef, dueAt, isOpen, overdue, statusGroup,
};
