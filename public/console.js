// Ops console. All data is already masked by the server; text is only ever set with
// textContent, so nothing a customer types can run here.
const $ = (id) => document.getElementById(id);
let page = 1;
let selected = null; // { awb, conversationId }
let actionsFor = ''; // which conversation and state the action buttons were built for
let brandNames = '';

// ---------------------------------------------------------------- small helpers

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

// A button stays disabled until its work is done, so a double click acts once.
function button(label, work, className = '') {
  const node = el('button', { type: 'button', textContent: label, className });
  node.onclick = async () => {
    node.disabled = true;
    await work().catch(() => {});
    node.disabled = false;
  };
  return node;
}

let noticeTimer;
function notice(text) {
  $('notice').textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ($('notice').textContent = ''), 8000);
}

async function api(path, method = 'GET', body = {}) {
  const options =
    method === 'GET'
      ? {}
      : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  // An absolute URL also works when the page was opened as https://user:password@host.
  const res = await fetch(new URL(`/api/ops${path}`, location.origin), options).catch(() => null);
  const data = await res?.json().catch(() => ({}));
  if (res?.ok) return data;
  notice(res ? data.error || `Request failed (${res.status})` : 'Cannot reach the server. Trying again.');
  throw new Error('request failed');
}

const REASONS = {
  CUSTOMER_NOT_REACHABLE: 'Not reachable',
  ADDRESS_ISSUE: 'Address issue',
  FUTURE_DELIVERY_REQUESTED: 'Wants a later date',
  CUSTOMER_REFUSED: 'Refused',
  COD_NOT_READY: 'Cash not ready',
};
const LANGUAGES = { en: 'English', hinglish: 'Hinglish', hi: 'Hindi', ta: 'Tamil' };
const ACTIONS = {
  reattempt: 'Re-attempt',
  address_update: 'Address change',
  prepaid: 'Online payment',
  rto: 'Return to origin',
  opt_out: 'Opt-out',
};
const EVENTS = {
  ndr_received: 'Delivery failed',
  conversation_started: 'First message sent',
  not_contacted: 'Not contacted',
  customer_message: 'Customer wrote',
  agent_reply: 'AI replied',
  human_message: 'Desk replied',
  reminder_sent: 'Reminder sent',
  handoff: 'Handed to the desk',
  taken_over: 'Desk took over',
  returned_to_ai: 'Returned to the AI',
  write_attempted: 'Sent to the TMS',
  write_confirmed: 'TMS confirmed',
  write_unknown: 'TMS did not confirm, will retry',
  write_failed: 'TMS rejected it',
  resolved_by_desk: 'Outcome recorded by the desk',
  desk_action_unknown: 'Desk outcome not confirmed yet',
  desk_action_failed: 'Desk outcome rejected by the TMS',
  opted_out: 'Customer opted out',
  closed: 'Chat closed',
};
// "COD_NOT_READY, attempt 2" as "Cash not ready, attempt 2".
const withReason = (detail) => detail.replace(/^[A-Z_]{5,}/, (code) => REASONS[code] ?? code);
const readable = (value) => {
  const text = String(value).replaceAll('_', ' ');
  return text[0].toUpperCase() + text.slice(1);
};

const GOOD = ['reattempt_booked', 'address_updated', 'prepaid', 'resolved', 'confirmed'];
const WARN = ['needs_ops', 'write_pending', 'handoff', 'failed', 'unknown', 'human'];
const tag = (value) => {
  if (!value) return '–';
  const tone = GOOD.includes(value) ? 'good' : WARN.includes(value) ? 'warn' : '';
  return el('span', { className: `tag ${tone}`, textContent: value === 'ai' ? 'AI' : readable(value) });
};

const duration = (seconds) => {
  if (seconds === null || seconds === undefined) return '–';
  if (seconds < 90) return `${Math.round(seconds)}s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)}m`;
  if (seconds < 172800) return `${(seconds / 3600).toFixed(1)}h`;
  return `${Math.round(seconds / 86400)}d`;
};
const ago = (time) => (time ? duration((Date.now() - new Date(time)) / 1000) : '–');
const clockTime = (time) =>
  new Date(time).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
// YYYY-MM-DD in IST, a number of days from today.
const istDate = (days) =>
  new Date(Date.now() + days * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

// ---------------------------------------------------------------- metrics and list

async function loadMetrics() {
  const m = await api('/metrics');
  const cost = m.cost_per_rescue_inr === null ? '–' : `₹${m.cost_per_rescue_inr}`;
  const cards = [
    ['Rescued, of those contacted', `${m.rescued_pct}%`],
    ['Rescued', m.rescued],
    ['Contacted within 30 min', `${m.sla_30min.met}/${m.sla_30min.total}`],
    ['Median chat to resolve', duration(m.median_seconds_to_resolve)],
    ['Needs the desk', m.needs_ops],
    ['Failed deliveries', m.ndrs],
    ['Awaiting contact', m.awaiting_contact],
    ['Contacted', m.contacted],
    ['Resolved', m.resolved],
    ['Returns confirmed', m.rto],
    ['Median failure to resolve', duration(m.median_seconds_from_attempt)],
    ['TMS writes pending / failed', `${m.writes.unconfirmed} / ${m.writes.failed}`],
    ['Estimated cost per rescue', m.cost_rates_set ? cost : 'rates not set'],
  ];
  $('cards').replaceChildren(
    ...cards.map(([label, value]) =>
      el('div', { className: 'card' }, el('b', { textContent: value }), el('span', { textContent: label })),
    ),
  );
}

function select(row) {
  selected = { awb: row.awb, conversationId: row.conversation_id };
  refresh();
  $('detail').parentElement.scrollIntoView({ block: 'nearest' });
}

function tableRow(r) {
  const cells = [
    // A real button, so the list can also be used from the keyboard.
    el('button', { type: 'button', className: 'link', textContent: r.awb }),
    r.brand,
    REASONS[r.reason_code] ?? r.reason_code,
    tag(r.recovery_status),
    tag(r.conversation_status),
    LANGUAGES[r.language] ?? '–',
    tag(r.owner),
    ago(r.attempted_at),
    r.first_contact_at ? clockTime(r.first_contact_at) : '–',
    ago(r.last_message_at),
  ];
  return el(
    'tr',
    { className: selected?.awb === r.awb ? 'selected' : '', onclick: () => select(r) },
    ...cells.map((cell) => el('td', {}, cell)),
  );
}

async function loadRows() {
  const params = new URLSearchParams([...new FormData($('filters'))].filter(([, value]) => value));
  params.set('page', page);
  const data = await api(`/shipments?${params}`);
  page = data.page;
  $('pageInfo').textContent = `Page ${data.page} of ${data.pages} · ${data.total} shipments`;
  $('prev').disabled = data.page <= 1;
  $('next').disabled = data.page >= data.pages;

  // A chat may have started since the row was clicked.
  const current = data.rows.find((row) => row.awb === selected?.awb);
  if (current) selected.conversationId = current.conversation_id;

  // Rebuilding the rows would drop keyboard focus, so the list waits while it has it.
  if ($('rows').contains(document.activeElement) && document.activeElement.matches(':focus-visible')) return;
  const empty = el('tr', {}, el('td', { colSpan: 10, className: 'muted', textContent: 'No shipments found.' }));
  $('rows').replaceChildren(...(data.rows.length ? data.rows.map(tableRow) : [empty]));

  if (brandNames !== data.brands.join()) {
    brandNames = data.brands.join();
    const chosen = $('brandFilter').value;
    $('brandFilter').replaceChildren(
      el('option', { value: '', textContent: 'All brands' }),
      ...data.brands.map((name) => el('option', { textContent: name, selected: name === chosen })),
    );
    await loadBrands();
  }
}

// ---------------------------------------------------------------- one conversation

async function loadDetail() {
  if (!selected) return;
  const { awb, conversationId } = selected;
  if (!conversationId) return showNotContacted(awb);

  const c = await api(`/conversations/${conversationId}`);
  // Another row may have been clicked while this one was loading.
  if (selected.conversationId !== conversationId) return;
  showSummary(c);
  showMessages(c);
  // The buttons and forms are rebuilt only when they change, so a half-typed reply survives.
  const key = [c.id, c.owner, c.status].join();
  if (key !== actionsFor) {
    actionsFor = key;
    $('actions').replaceChildren(...actions(c));
  }
  showHistory(c);
}

function showNotContacted(awb) {
  actionsFor = '';
  for (const id of ['messages', 'history']) $(id).replaceChildren();
  $('messages').dataset.key = '';
  $('summary').replaceChildren(el('p', { textContent: `${awb} has not been contacted yet.` }));
  $('actions').replaceChildren(
    button(
      'Start conversation',
      async () => {
        const started = await api(`/shipments/${encodeURIComponent(awb)}/start`, 'POST');
        selected.conversationId = started.conversation_id;
        await refresh();
      },
      'primary',
    ),
  );
}

function showSummary(c) {
  const s = c.shipment;
  const reminder = c.reminder_sent_at ? `Reminder sent ${clockTime(c.reminder_sent_at)}` : 'No reminder sent';
  const outcome = c.outcome.action ? readable(c.outcome.action) : 'None yet';
  const waiting = c.outcome.proposed ? ` · waiting for a yes to: ${proposal(c.outcome.proposed)}` : '';
  const facts = [
    `${s.customer} · ${s.phone} · ${s.address}`,
    `₹${s.cod_amount} ${s.payment_mode} · ${LANGUAGES[c.language]} · failed attempt ${s.attempt_no}`,
    `Courier: ${s.courier_remark || '–'}`,
    `Outcome: ${outcome}${waiting}`,
    reminder,
  ];
  $('summary').replaceChildren(
    el('h2', { textContent: `${c.awb} · ${s.brand}` }),
    el('div', { className: 'row' }, tag(s.recovery_status), tag(c.status), tag(c.owner), REASONS[s.reason_code]),
    ...facts.map((textContent) => el('div', { className: 'muted', textContent })),
    el('a', { href: c.chat_path, target: '_blank', textContent: 'Open the customer chat ↗' }),
  );
}

const proposal = (p) => [ACTIONS[p.type], p.date, p.slot, p.landmark, p.city].filter(Boolean).join(', ');

function showMessages(c) {
  const box = $('messages');
  const key = `${c.id}:${c.messages.length}`;
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  const names = { customer: 'Customer', agent: 'AI', human: 'Desk' };
  box.replaceChildren(
    ...c.messages.map((m) =>
      el(
        'div',
        { className: `msg ${m.sender === 'customer' ? '' : 'me'}` },
        el('small', { textContent: `${names[m.sender]} · ${clockTime(m.created_at)}` }),
        m.text,
      ),
    ),
  );
  box.scrollTop = box.scrollHeight;
}

function showHistory(c) {
  $('history').replaceChildren(
    el('h3', { textContent: 'TMS writes' }),
    el(
      'ul',
      { className: 'timeline' },
      ...c.operations.map((o) =>
        el('li', { title: o.key }, `${ACTIONS[o.type]} `, tag(o.status), ` sent ${o.attempts}× ${o.error}`),
      ),
    ),
    el('h3', { textContent: 'Timeline' }),
    el(
      'ul',
      { className: 'timeline' },
      ...c.events.map((e) =>
        el('li', {
          textContent: [clockTime(e.created_at), EVENTS[e.type] ?? readable(e.type), withReason(e.detail)]
            .filter(Boolean)
            .join(' · '),
        }),
      ),
    ),
  );
}

const RESULTS = {
  confirmed: 'Saved in the TMS.',
  unknown: 'The TMS has not confirmed it yet. We keep trying.',
  failed: 'The TMS rejected it. See the reason under TMS writes.',
  reminded: 'Reminder sent. Press again to see the handover to the desk.',
  handoff: 'No reply after the reminder, so the case is with the desk.',
  skipped: 'Nothing to send: this chat is no longer waiting for the customer.',
};

function actions(c) {
  const post = (path, body) => async () => {
    const result = await api(`/conversations/${c.id}/${path}`, 'POST', body);
    const message = RESULTS[result.status ?? result.result];
    if (message) notice(message);
    actionsFor = '';
    await refresh();
  };
  if (c.status === 'opted_out') return [el('p', { textContent: 'Opted out. No messages can be sent.' })];
  if (c.owner !== 'human') {
    const waiting = ['active', 'confirming'].includes(c.status);
    return [
      el(
        'div',
        { className: 'row' },
        button('Take over', post('takeover'), 'primary'),
        waiting ? button('Simulate no reply', post('no-reply')) : null,
      ),
    ];
  }

  const resolve = (action) => post('resolve', { action })();
  // A form whose button and Enter key both run the work once.
  const form = (label, fields, work, className = '') => {
    const node = el('form', { className: 'row' }, ...fields);
    const submit = el('button', { textContent: label, className });
    node.append(submit);
    node.onsubmit = async (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      await work().catch(() => {});
      submit.disabled = false;
    };
    return node;
  };
  const field = (placeholder, props = {}) =>
    el('input', { placeholder, ariaLabel: placeholder, required: true, ...props });

  const reply = field('Reply to the customer', { className: 'grow', maxLength: 1000 });
  const date = field('Delivery date', { type: 'date', min: istDate(0), max: istDate(3), value: istDate(1) });
  const slots = ['morning', 'afternoon', 'evening'];
  const slot = el('select', { ariaLabel: 'Slot' }, ...slots.map((value) => el('option', { textContent: value })));
  const line1 = field('House and street', { className: 'grow' });
  const landmark = field('Landmark');
  const city = field('City');
  const pincode = field('Pincode', { pattern: '[1-9][0-9]{5}', title: '6 digits', maxLength: 6, size: 8 });

  return [
    form('Send', [reply], async () => post('send', { text: reply.value })(), 'primary'),
    el('h3', { textContent: 'Record an outcome in the TMS' }),
    form('Book re-attempt', [date, slot], () =>
      resolve({ type: 'reattempt', date: date.value, slot: slot.value }),
    ),
    form('Update address', [line1, landmark, city, pincode], () =>
      resolve({
        type: 'address_update',
        line1: line1.value,
        landmark: landmark.value,
        city: city.value,
        pincode: pincode.value,
      }),
    ),
    el(
      'div',
      { className: 'row' },
      button('Switch to online payment', () => resolve({ type: 'prepaid' })),
      button('Confirm return', async () => {
        if (confirm(`Send ${c.awb} back to the seller?`))
          await resolve({ type: 'rto', reason: 'Confirmed by NDR desk' });
      }),
      button('Close without a write', () => resolve(null)),
      button('Return to AI', post('release')),
    ),
  ];
}

// ---------------------------------------------------------------- brand settings

async function loadBrands() {
  const brands = await api('/brands');
  $('brands').replaceChildren(...brands.map(brandRow));
}

function brandRow(brand) {
  const checkboxes = (labels, on) =>
    el(
      'span',
      { className: 'row' },
      ...Object.entries(labels).map(([value, label]) =>
        el('label', {}, el('input', { type: 'checkbox', value, checked: on.includes(value) }), ` ${label}`),
      ),
    );
  const picked = (group) => [...group.querySelectorAll('input:checked')].map((input) => input.value);
  // Customers can always opt out, so that is not a setting.
  const { opt_out: _, ...choices } = ACTIONS;
  const allowed = checkboxes(choices, brand.allowedActions);
  const languages = checkboxes(LANGUAGES, brand.languages);
  const reminder = el('input', { type: 'checkbox', checked: brand.reminderEnabled });
  const tone = el(
    'select',
    { ariaLabel: `Tone for ${brand.name}` },
    ...['friendly', 'formal'].map((value) => el('option', { textContent: value, selected: brand.tone === value })),
  );
  const save = button('Save', async () => {
    await api(`/brands/${encodeURIComponent(brand.name)}`, 'PUT', {
      tone: tone.value,
      allowedActions: picked(allowed),
      languages: picked(languages),
      reminderEnabled: reminder.checked,
    });
    notice(`Saved settings for ${brand.name}. They apply from the next message.`);
  });
  const name = el('b', { textContent: brand.name });
  return el(
    'div',
    { className: 'row' },
    name,
    tone,
    allowed,
    languages,
    el('label', {}, reminder, ' Reminder'),
    save,
  );
}

// ---------------------------------------------------------------- page

// The rows come first, because they can tell the detail panel about a new chat.
const refresh = () => Promise.all([loadMetrics(), loadRows().then(loadDetail)]).catch(() => {});
const showPage = (number) => {
  page = number;
  loadRows().catch(() => {});
};

for (const id of ['reasonFilter', 'newReason'])
  $(id).append(...Object.entries(REASONS).map(([value, textContent]) => el('option', { value, textContent })));
for (const id of ['languageFilter', 'newLanguage'])
  $(id).append(...Object.entries(LANGUAGES).map(([value, textContent]) => el('option', { value, textContent })));

$('filters').oninput = () => showPage(1);
$('filters').onsubmit = (event) => event.preventDefault();
$('filters').onreset = () => setTimeout(() => showPage(1));
$('prev').onclick = () => showPage(page - 1);
$('next').onclick = () => showPage(page + 1);

$('toolbar').append(
  button(
    'Create test NDR',
    async () => {
      const body = { reason_code: $('newReason').value, language: $('newLanguage').value };
      const created = await api('/test-ndr', 'POST', body);
      selected = { awb: created.awb, conversationId: created.conversation_id };
      notice(`Created ${created.awb}. Open the customer chat to reply as the customer.`);
      await refresh();
    },
    'primary',
  ),
  button('Sync from TMS', async () => {
    await api('/sync', 'POST');
    notice('Sync started. 2,000 events take a few minutes at 30 requests per minute.');
  }),
);

refresh();
setInterval(refresh, 5000);
