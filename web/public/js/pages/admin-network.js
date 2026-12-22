// Admin back office → Network and limits: allowed network addresses (for example the campus network),
// their own limits, the switch that keeps the back office to those addresses, and the general limits.
// Saved at once on the server (server/lib/network.js); nothing needs a restart.
import { api } from '../core/api.js';
import { $ } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { withProof } from '../components/proof-dialog.js';

const form = $('#network-form');
let you = '';
let onChange = () => {};

export async function setUpNetwork({ onChange: changed } = {}) {
  onChange = changed || (() => {});
  render(await api('/admin/network'));
  form.hidden = false;
  form.addEventListener('submit', save);
  $('#net-add-me').addEventListener('click', addMine);
}

// One entry per line: the address or range, then an optional note.
const toText = (list) => list.map((e) => (e.note ? `${e.address} ${e.note}` : e.address)).join('\n');
function fromText(text) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const [address, ...rest] = line.split(/\s+/);
    return { address, note: rest.join(' ') };
  });
}

function render(data) {
  you = data.yourAddress;
  $('#net-allowlist').value = toText(data.allowlist);
  $('#net-admin-only').checked = data.adminOnlyFromAllowlist;
  form.querySelectorAll('[data-limit]').forEach((input) => {
    const [group, , key] = input.dataset.limit.split('.');
    const value = group === 'limits' ? data.limits[input.dataset.limit.split('.')[1]] : data.listedLimits[key];
    input.value = value ?? '';
  });
  const note = $('#network-you');
  note.textContent = t(data.yourAddressListed ? 'admin.network.youListed' : 'admin.network.youNotListed', { address: you })
    + (data.behindProxy ? '' : ` ${t('admin.network.noProxy')}`);
  note.className = `network__you ${data.yourAddressListed ? 'network__you--ok' : ''}`;
  $('#net-add-me').textContent = t('admin.network.addMine', { address: you });
  $('#net-add-me').hidden = data.yourAddressListed;
}

function addMine() {
  const box = $('#net-allowlist');
  const lines = fromText(box.value);
  if (!lines.some((e) => e.address === you)) {
    box.value = toText([...lines, { address: you, note: t('admin.network.myNote') }]);
  }
  box.focus();
}

function collect() {
  const out = { allowlist: fromText($('#net-allowlist').value), adminOnlyFromAllowlist: $('#net-admin-only').checked, listedLimits: {}, limits: {} };
  form.querySelectorAll('[data-limit]').forEach((input) => {
    const parts = input.dataset.limit.split('.');
    const value = Number(input.value);
    if (parts[0] === 'limits') out.limits[parts[1]] = value;
    else out.listedLimits[parts[2]] = value;
  });
  return out;
}

function clearErrors() {
  form.querySelectorAll('[data-error-for]').forEach((p) => { p.hidden = true; p.textContent = ''; });
  form.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
  $('#network-error').hidden = true;
}

function showErrors(fields, sent) {
  let first = null;
  for (const [path, code] of Object.entries(fields)) {
    const line = /^network\.allowlist\.(\d+)$/.exec(path);
    if (line) continue; // folded into the list message below
    const box = form.querySelector(`[data-error-for="${path}"]`);
    let input = form.querySelector(`[data-limit="${path}"]`);
    if (path === 'network.allowlist') input = $('#net-allowlist');
    if (path === 'network.adminOnlyFromAllowlist') input = $('#net-admin-only');
    if (box) {
      if (path === 'network.allowlist') {
        const bad = Object.keys(fields).map((k) => /^network\.allowlist\.(\d+)$/.exec(k)).filter(Boolean)
          .map((m) => `${sent.allowlist[Number(m[1])].address}`);
        box.textContent = `${t(`admin.network.error.${code}`)}${bad.length ? ` ${bad.join(', ')}` : ''}`;
      } else if (code === 'limit_too_low') {
        box.textContent = t('adminguard.network.limitTooLow', { min: input ? input.min : '' });
      } else if (code === 'limit_too_high') {
        box.textContent = t('adminguard.network.limitTooHigh', { max: input ? input.max : '' });
      } else {
        box.textContent = t(`admin.network.error.${code}`, { address: you });
      }
      box.hidden = false;
    }
    if (input) {
      input.setAttribute('aria-invalid', 'true');
      const details = input.closest('details');
      if (details) details.open = true;
      first = first || input;
    }
  }
  $('#network-error').textContent = t('admin.saveInvalid');
  $('#network-error').hidden = false;
  if (first) first.focus();
}

async function save(event) {
  event.preventDefault();
  clearErrors();
  const button = $('#network-save');
  const sent = collect();
  button.setAttribute('aria-busy', 'true');
  try {
    render(await withProof((proof) => api('/admin/network', { method: 'POST', body: { ...sent, ...proof } })));
    toast(t('admin.network.saved'));
    onChange();
  } catch (err) {
    if (err.code === 'invalid_settings' && err.data && err.data.fields) showErrors(err.data.fields, sent);
    else if (err.code !== 'cancelled') toast(errorText(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}
