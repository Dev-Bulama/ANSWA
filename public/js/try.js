// "Try it on your website": poll the trial until the assistant is ready, then show the preview.
(function () {
  const main = document.querySelector('[data-trial]');
  if (!main) return;
  const id = main.dataset.trial;
  const $ = (s) => document.getElementById(s);
  let tries = 0;
  async function poll() {
    tries += 1;
    try {
      const res = await fetch(`/try/${id}/status`, { headers: { accept: 'application/json' } });
      const t = await res.json();
      if (!res.ok) return fail(t.error?.message || 'This trial has expired.');
      if (t.status === 'failed') return fail(t.error || 'We couldn’t read that website.');
      if (t.progress?.pages)
        $('trial-progress').textContent =
          `Read ${t.progress.pages} page${t.progress.pages === 1 ? '' : 's'} so far…`;
      if (t.status === 'ready') return ready(t);
    } catch {
      /* network blip: keep polling */
    }
    if (tries < 90) setTimeout(poll, tries < 10 ? 1500 : 3000);
    else fail('This is taking longer than usual. Please try again in a few minutes.');
  }
  function fail(msg) {
    $('trial-loading').classList.add('hidden');
    $('trial-error').textContent = msg;
    $('trial-failed').classList.remove('hidden');
  }
  function ready(t) {
    $('trial-loading').classList.add('hidden');
    $('trial-name').textContent = t.name || t.host;
    $('trial-url').textContent = t.url;
    $('trial-signup').href = `/app/register?website=${encodeURIComponent(t.url)}`;
    $('trial-frame').src = `/demo-site?trial=${encodeURIComponent(t.id)}`;
    $('trial-ready').classList.remove('hidden');
  }
  poll();
})();
