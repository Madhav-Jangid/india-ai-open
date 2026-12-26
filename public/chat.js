// Customer side of the chat. The signed token in the link is the only credential.
const query = new URLSearchParams(location.search);
const url = `/api/chat/${encodeURIComponent(query.get('id'))}`;
const token = `?t=${encodeURIComponent(query.get('t'))}`;
const box = document.getElementById('msgs');
let shown = 0;

// Resolves to null when the server cannot be reached. The next refresh tries again.
const send = (path, options) => fetch(path, options).catch(() => null);

async function refresh() {
  const res = await send(url + token);
  if (res?.status === 403 || res?.status === 404) {
    box.textContent = 'This chat link is not valid.';
    shown = -1;
  }
  if (!res?.ok) return;
  const data = await res.json();
  document.getElementById('title').textContent = `Dellivery · ${data.brand}`;
  if (data.messages.length === shown) return;
  shown = data.messages.length;
  box.replaceChildren(
    ...data.messages.map((m) => {
      const el = document.createElement('div');
      el.className = m.sender === 'customer' ? 'msg me' : 'msg';
      el.textContent = m.text;
      return el;
    }),
  );
  box.scrollTop = box.scrollHeight;
}

document.getElementById('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = document.getElementById('text');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  const sending = send(`${url}/messages${token}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  setTimeout(refresh, 250);
  const res = await sending;
  // Nothing is lost if it could not be sent.
  if (!res?.ok) input.value ||= text;
  refresh();
});

refresh();
setInterval(refresh, 3000);
