// Ops console. All data is already masked by the server; text is only ever set
// with textContent, so nothing a customer types can run here.
const $ = (id) => document.getElementById(id);
let page = 1;
let selected = null; // { awb, conversationId }

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}
const button = (label, onclick, className = '') =>
  el('button', { type: 'button', textContent: label, onclick, className });
const notice = (text) => {
  $('notice').textContent = text;
};

async function api(path, method = 'GET', body) {
  const res = await fetch('/api/ops' + path, {
    method,
    headers: method === 'GET' ? {} : { 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    notice(data.error || `Request failed (${res.status})`);
    throw new Error(data.error);
  }
  return data;
}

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
const tag = (value) => {
  if (!value) return '–';
  const good = ['reattempt_booked', 'address_updated', 'prepaid', 'resolved', 'confirmed'];
  const warn = ['needs_ops', 'write_pending', 'handoff', 'failed', 'unknown', 'human'];
  return el('span', {
    className: `tag ${good.includes(value) ? 'good' : warn.includes(value) ? 'warn' : ''}`,
    textContent: value,
  });
};

async function loadMetrics() {
  const m = await api('/metrics');
  const cards = [
    ['NDRs ingested', m.ndrs],
    ['Awaiting contact', m.awaiting_contact],
    ['Contacted', m.contacted],
    ['Resolved', m.resolved],
    ['Rescued', m.rescued],
    ['Rescued % of contacted', `${m.rescued_pct}%`],
    ['RTO confirmed', m.rto],
    ['Needs ops', m.needs_ops],
    ['Median chat to resolve', duration(m.median_seconds_to_resolve)],
    ['Average chat to resolve', duration(m.average_seconds_to_resolve)],
    ['Median failure to resolve', duration(m.median_seconds_from_attempt)],
    ['Contacted within 30 min', `${m.sla_30min.met}/${m.sla_30min.total}`],
    ['Unconfirmed / failed writes', `${m.writes.unconfirmed} / ${m.writes.failed}`],
    ['Est. cost per rescue', m.cost_per_rescue_inr === null ? '–' : `₹${m.cost_per_rescue_inr}`],
  ];
  $('cards').replaceChildren(
    ...cards.map(([label, value]) =>
      el('div', { className: 'card' }, el('b', { textContent: value }), el('span', { textContent: label })),
    ),
  );
}

async function loadRows() {
  const params = new URLSearchParams([...new FormData($('filters'))].filter(([, v]) => v));
  params.set('page', page);
  const data = await api(`/shipments?${params}`);
  $('pageInfo').textContent = `Page ${data.page} of ${data.pages} · ${data.total} shipments`;
  $('prev').disabled = data.page <= 1;
  $('next').disabled = data.page >= data.pages;
  const brand = $('brandFilter');
  if (brand.options.length === 1) brand.append(...data.brands.map((b) => el('option', { textContent: b })));
  $('rows').replaceChildren(
    ...data.rows.map((r) =>
      el(
        'tr',
        {
          className: selected?.awb === r.awb ? 'selected' : '',
          onclick: () => {
            selected = { awb: r.awb, conversationId: r.conversation_id };
            loadRows();
            loadDetail(true);
          },
        },
        ...[
          r.awb,
          r.brand,
          r.reason_code,
          tag(r.recovery_status),
          tag(r.conversation_status),
          r.language || '–',
          tag(r.owner),
          ago(r.attempted_at),
          r.first_contact_at ? clockTime(r.first_contact_at) : '–',
          ago(r.last_message_at),
        ].map((v) => el('td', {}, v)),
      ),
    ),
  );
}

async function loadDetail(force = false) {
  if (!selected) return;
  const box = $('detail');
  // Do not wipe a half-typed reply during the automatic refresh.
  if (
    !force &&
    box.contains(document.activeElement) &&
    ['INPUT', 'SELECT'].includes(document.activeElement.tagName)
  )
    return;
  box.className = '';
  if (!selected.conversationId) {
    box.replaceChildren(
      el('p', { textContent: `${selected.awb} has not been contacted yet.` }),
      button(
        'Start conversation',
        async () => {
          const r = await api(`/shipments/${encodeURIComponent(selected.awb)}/start`, 'POST');
          selected.conversationId = r.conversation_id;
          refresh(true);
        },
        'primary',
      ),
    );
    return;
  }
  const c = await api(`/conversations/${selected.conversationId}`);
  const s = c.shipment;
  const act = (path, body) => async () => {
    await api(`/conversations/${c.id}/${path}`, 'POST', body);
    refresh(true);
  };
  const human = c.owner === 'human';

  const reply = el('input', { className: 'grow', placeholder: 'Reply to the customer', maxLength: 1000 });
  const date = el('input', { type: 'date' });
  const slot = el(
    'select',
    {},
    ...['morning', 'afternoon', 'evening'].map((v) => el('option', { textContent: v })),
  );

  // replaceChildren would print "null" for the parts that do not apply.
  box.replaceChildren(
    ...[
      el('div', {}, el('b', { textContent: c.awb }), ` · ${s.brand} · ${s.reason_code} · attempt ${s.attempt_no}`),
      el('div', {
        className: 'muted',
        textContent: `${s.customer} · ${s.phone} · ${s.address} · ₹${s.cod_amount} ${s.payment_mode}`,
      }),
      el('div', { className: 'muted', textContent: `Courier: ${s.courier_remark || '–'}` }),
      el(
        'div',
        { className: 'row' },
        tag(s.recovery_status),
        tag(c.status),
        tag(c.owner),
        el('span', {
          className: 'muted',
          textContent: c.reminder_sent_at ? `reminder sent ${clockTime(c.reminder_sent_at)}` : 'no reminder sent',
        }),
      ),
      el('div', {
        className: 'muted',
        textContent: `Outcome: ${c.outcome.action || 'none yet'}${c.outcome.proposed ? ' · awaiting confirmation ' + JSON.stringify(c.outcome.proposed) : ''}`,
      }),
      el(
        'div',
        { className: 'row' },
        el('a', { href: c.chat_path, target: '_blank', textContent: 'Open customer chat ↗' }),
        human ? button('Return to AI', act('release')) : button('Take over', act('takeover'), 'primary'),
        human ? null : button('Simulate no reply', act('no-reply')),
      ),
      el(
        'div',
        { className: 'msgs' },
        ...c.messages.map((m) =>
          el(
            'div',
            { className: `msg ${m.sender === 'customer' ? '' : 'me'}` },
            el('small', { textContent: `${m.sender} · ${clockTime(m.created_at)}` }),
            m.text,
          ),
        ),
      ),
      human
        ? el(
            'div',
            {},
            el(
              'div',
              { className: 'row' },
              reply,
              button(
                'Send',
                async () => {
                  if (reply.value.trim()) await act('send', { text: reply.value })();
                },
                'primary',
              ),
            ),
            el(
              'div',
              { className: 'row' },
              date,
              slot,
              button('Book re-attempt', () =>
                act('resolve', { action: { type: 'reattempt', date: date.value, slot: slot.value } })(),
              ),
              button('Confirm RTO', () =>
                act('resolve', { action: { type: 'rto', reason: 'Confirmed by NDR desk' } })(),
              ),
              button('Close without write', act('resolve', { action: null })),
            ),
          )
        : null,
      el('h3', { textContent: 'TMS writes' }),
      el(
        'ul',
        { className: 'timeline' },
        ...c.operations.map((o) => el('li', {}, `${o.type} `, tag(o.status), ` ${o.key} · ${o.attempts} send(s)`)),
      ),
      el('h3', { textContent: 'Timeline' }),
      el(
        'ul',
        { className: 'timeline' },
        ...c.events.map((e) =>
          el('li', {
            textContent: `${clockTime(e.created_at)} · ${e.type} · ${e.actor}${e.detail ? ' · ' + e.detail : ''}`,
          }),
        ),
      ),
    ].filter(Boolean),
  );
}

async function loadBrands() {
  const brands = await api('/brands');
  $('brands').replaceChildren(
    ...brands.map((b) => {
      const tone = el(
        'select',
        {},
        ...['friendly', 'formal'].map((v) => el('option', { textContent: v, selected: b.tone === v })),
      );
      const checks = (values, on) =>
        values.map((v) =>
          el('label', {}, el('input', { type: 'checkbox', value: v, checked: on.includes(v) }), ` ${v}`),
        );
      const actions = el(
        'span',
        { className: 'row' },
        ...checks(['reattempt', 'address_update', 'prepaid', 'rto'], b.allowedActions),
      );
      const languages = el('span', { className: 'row' }, ...checks(['en', 'hinglish', 'hi', 'ta'], b.languages));
      const reminder = el('input', { type: 'checkbox', checked: b.reminderEnabled });
      const picked = (group) => [...group.querySelectorAll('input:checked')].map((i) => i.value);
      return el(
        'div',
        { className: 'row' },
        el('b', { textContent: b.name }),
        tone,
        actions,
        languages,
        el('label', {}, reminder, ' reminder'),
        button('Save', async () => {
          await api(`/brands/${encodeURIComponent(b.name)}`, 'PUT', {
            tone: tone.value,
            allowedActions: picked(actions),
            languages: picked(languages),
            reminderEnabled: reminder.checked,
          });
          notice(`Saved settings for ${b.name}`);
        }),
      );
    }),
  );
}

const refresh = (force = false) => Promise.all([loadMetrics(), loadRows(), loadDetail(force)]).catch(() => {});

$('filters').addEventListener('input', () => {
  page = 1;
  loadRows();
});
$('filters').addEventListener('submit', (e) => e.preventDefault());
$('prev').onclick = () => {
  page -= 1;
  loadRows();
};
$('next').onclick = () => {
  page += 1;
  loadRows();
};
$('sync').onclick = async () => {
  await api('/sync', 'POST');
  notice('Sync started. A full sync of 2,000 events takes a few minutes at 30 requests per minute.');
};
$('newNdr').onclick = async () => {
  notice('Creating a test NDR…');
  const r = await api('/test-ndr', 'POST', {
    reason_code: $('newReason').value,
    language: $('newLanguage').value,
  });
  selected = { awb: r.awb, conversationId: r.conversation_id };
  notice(`Created ${r.awb}. Use “Open customer chat” to reply as the customer.`);
  refresh(true);
};

refresh();
loadBrands().catch(() => {});
setInterval(refresh, 5000);
