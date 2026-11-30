// Demo/preview site: "Ask us anything" opens the chat widget.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-open-chat]');
  if (btn && window.ChatWidget) window.ChatWidget.open();
});
