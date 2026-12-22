// One place that turns a failed call into words for the screen.
import { t, hasText } from './i18n.js';

const GUARD = { cannot_grant_unheld: 'adminguard.error.cannotGrant', cannot_manage_unheld: 'acctguard.error.cannotManage', settings_need_all_rights: 'setguard.error.needAllRights', cannot_change_role_unheld: 'setguard.error.cannotChangeRole', own_request: 'adminguard.error.ownRecord', term_closed: 'guardplus.error.termClosed', sections_have_records: 'guardplus.error.sectionsHaveRecords' };

/** How long to wait, in plain words ("30 วินาที", "5 นาที"). */
function waitText(seconds) {
  if (!seconds) return '';
  if (seconds >= 7200) return t('common.hours', { n: Math.ceil(seconds / 3600) });
  return seconds < 90 ? t('common.seconds', { n: seconds }) : t('common.minutes', { n: Math.ceil(seconds / 60) });
}

/** Codes from the app are paused for this account after many wrong ones; a backup code still works. */
export function lockedText(err) {
  return t('twofactor.error.locked', { wait: waitText(err && err.retryAfter) || t('common.minutes', { n: 15 }) });
}

/** Too many wrong passwords or codes: how long to wait when the server says, otherwise "a few minutes". */
export function attemptsText(err) {
  const wait = waitText(err && err.retryAfter);
  return wait ? t('login.error.lockedWait', { wait }) : t('login.error.locked');
}

/**
 * Message for an error: offline, a refusal with words of its own (error.code.*), too many requests
 * (with how long to wait), or a general problem.
 */
export function errorText(err) {
  if (err && err.status === 0 && err.code === 'cancelled') return '';
  if (err && err.code === 'offline') return t('common.offline');
  if (err && err.code === 'bot_check') return t('common.botCheck');
  if (err && err.code === 'app_disabled') return t('features.appOff.text');
  if (err && err.code === 'two_factor_locked') return lockedText(err);
  if (err && GUARD[err.code]) return t(GUARD[err.code]);
  if (err && (err.code === 'demo_locked' || err.code === 'demo_quota_full' || err.code === 'site_mode_switching')) return t(`sitemode.error.${err.code}`);
  if (err && err.code && hasText(`error.code.${err.code}`)) return t(`error.code.${err.code}`);
  if (err && (err.code === 'too_many_requests' || err.status === 429)) {
    const wait = waitText(err.retryAfter);
    return wait ? t('common.tooManyWait', { wait }) : t('common.tooMany');
  }
  return t('common.error');
}
