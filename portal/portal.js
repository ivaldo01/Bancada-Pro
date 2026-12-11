const elements = Object.fromEntries([...document.querySelectorAll('[id]')].map(node => [node.id, node]));
const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

function statusLabel(status) {
  return status === 'Pronta' ? 'Pronta para retirada' : status;
}

function dateLabel(date) {
  return date ? date.split('-').reverse().join('/') : 'A confirmar';
}

function showOrder(order, example) {
  elements['order-code'].textContent = order.orderCode;
  elements['order-status'].textContent = statusLabel(order.status);
  elements['order-heading'].hidden = false;
  elements.example.hidden = !example;
  elements.device.textContent = order.device;
  elements.customer.textContent = order.customerLabel;
  elements['customer-field'].hidden = !order.customerLabel;
  elements['due-date'].textContent = dateLabel(order.dueDate);
  elements['received-at'].textContent = dateTime.format(new Date(order.receivedAt));

  const latest = order.timeline.at(-1);
  elements.timeline.replaceChildren(...order.timeline.map(event => {
    const item = document.createElement('li');
    if (event === latest && event.status === order.status) item.setAttribute('aria-current', 'step');
    const label = document.createElement('strong');
    label.textContent = statusLabel(event.status);
    const time = document.createElement('time');
    time.dateTime = event.at;
    time.textContent = dateTime.format(new Date(event.at));
    item.append(label, time);
    return item;
  }));
  elements['empty-timeline'].hidden = order.timeline.length !== 0;

  const update = order.publicUpdate;
  const byline = [update?.technician, update?.at && dateTime.format(new Date(update.at))].filter(Boolean).join(' · ');
  elements['update-byline'].textContent = byline;
  elements['update-byline'].hidden = !byline;
  elements['update-text'].textContent = update?.text ?? '';
  elements['technician-update'].hidden = !update;
  const photos = order.photos ?? [];
  elements['photo-section'].hidden = photos.length === 0;
  elements['public-photos'].replaceChildren(...photos.map((encoded, index) => {
    const image = document.createElement('img');
    image.src = `data:image/jpeg;base64,${encoded}`;
    image.alt = `Foto do atendimento ${index + 1}`;
    image.loading = 'lazy';
    return image;
  }));
  elements.notice.hidden = true;
  elements.order.hidden = false;
}

function showNotice(message, retry) {
  elements['order-heading'].hidden = true;
  elements.example.hidden = true;
  elements.order.hidden = true;
  elements.message.textContent = message;
  elements.retry.hidden = !retry;
  elements.notice.hidden = false;
}

async function loadOrder(refreshing = false) {
  const token = /^\/os\/([A-Za-z0-9_-]+)\/?$/.exec(location.pathname)?.[1];
  if (!token) {
    showNotice('Link de acompanhamento indisponível. Solicite o link à assistência.', false);
    return;
  }

  elements.retry.disabled = true;
  elements.refresh.disabled = true;
  elements['refresh-status'].textContent = refreshing ? 'Atualizando…' : '';
  try {
    const response = await fetch(`/api/public-order?token=${encodeURIComponent(token)}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 404) {
      showNotice('Link de acompanhamento indisponível. Solicite o link à assistência.', false);
      return;
    }
    if (!response.ok) throw new Error('Portal indisponível.');
    const data = await response.json();
    showOrder(data.order, data.example === true);
    if (refreshing) elements['refresh-status'].textContent = 'Acompanhamento atualizado.';
  } catch {
    if (refreshing) elements['refresh-status'].textContent = 'Não foi possível atualizar. Tente novamente.';
    else showNotice('Não foi possível consultar a ordem agora.', true);
  } finally {
    elements.retry.disabled = false;
    elements.refresh.disabled = false;
  }
}

elements.retry.addEventListener('click', () => { void loadOrder(); });
elements.refresh.addEventListener('click', () => { void loadOrder(true); });
void loadOrder();
